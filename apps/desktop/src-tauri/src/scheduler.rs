use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::json;

use crate::chrome::launch_chrome_for_account_deduped;
use crate::models::{
    JobProgressUpdate, PlatformId, PublishDispatchMode, PublishJob, PublishJobStatus, WsEvent,
};
use crate::state::AppState;

const LAUNCH_TIMEOUT_SECS: u64 = 45;
const LAUNCH_DEDUPE_COOLDOWN_SECS: u64 = 3;

pub fn spawn_publish_scheduler(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Recover any previously in-flight jobs after restart so nothing stays wedged
        let db = state.db.clone();
        if let Ok(Ok(recovered)) =
            tokio::task::spawn_blocking(move || db.recover_inflight_jobs_on_startup()).await
        {
            for job in recovered {
                state.broadcast("job.updated", json!({ "job": job }));
            }
        }

        // Keyed by `account_id` so all concurrent launching jobs of an offline account
        // share one Chrome launch attempt and one timeout window.
        let mut account_launching_since: HashMap<String, Instant> = HashMap::new();

        loop {
            tick_scheduler(&state, &mut account_launching_since).await;

            tokio::select! {
                _ = state.scheduler_notify.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            }
        }
    })
}

pub async fn tick_scheduler(
    state: &AppState,
    account_launching_since: &mut HashMap<String, Instant>,
) {
    let db = state.db.clone();
    let jobs = match tokio::task::spawn_blocking(move || db.list_pending_scheduler_jobs()).await {
        Ok(Ok(list)) => list,
        _ => return,
    };

    // Track active in-extension execution slots:
    // - `active_platforms`: ALWAYS serialized per (account_id, platform)
    // - `active_accounts_serial`: accounts currently running a `staggered` job (strictly 1 job per account)
    // - `active_accounts_any`: accounts currently running ANY job (blocks new `staggered` jobs until idle)
    let mut active_platforms: HashSet<(String, PlatformId)> = HashSet::new();
    let mut active_accounts_serial: HashSet<String> = HashSet::new();
    let mut active_accounts_any: HashSet<String> = HashSet::new();
    let mut launching_by_account: HashMap<String, Vec<PublishJob>> = HashMap::new();
    let mut queued_jobs: Vec<PublishJob> = Vec::new();

    for job in jobs {
        match job.status {
            PublishJobStatus::Uploading
            | PublishJobStatus::WaitingParse
            | PublishJobStatus::Filling
            | PublishJobStatus::Publishing => {
                active_platforms.insert((job.account_id.clone(), job.platform));
                active_accounts_any.insert(job.account_id.clone());
                if job.dispatch_mode == PublishDispatchMode::Staggered {
                    active_accounts_serial.insert(job.account_id.clone());
                }
            }
            PublishJobStatus::Launching => {
                launching_by_account
                    .entry(job.account_id.clone())
                    .or_default()
                    .push(job);
            }
            PublishJobStatus::Queued => {
                queued_jobs.push(job);
            }
            _ => {}
        }
    }

    // Clean up launch timers for accounts that no longer have any launching jobs
    account_launching_since.retain(|acc_id, _| launching_by_account.contains_key(acc_id));

    let mut launching_accounts: HashSet<String> = launching_by_account.keys().cloned().collect();
    let mut disconnected_accounts: HashSet<String> = HashSet::new();

    // 1. Handle accounts waiting in `launching` state
    for (account_id, jobs_to_launch) in launching_by_account {
        if state.has_account_extension(&account_id) {
            account_launching_since.remove(&account_id);
            launching_accounts.remove(&account_id);

            let mut disconnected = false;
            for job in jobs_to_launch {
                if disconnected {
                    requeue_job_after_disconnect(state, &job.id).await;
                    continue;
                }

                let plat_key = (account_id.clone(), job.platform);
                let blocked = active_platforms.contains(&plat_key)
                    || match job.dispatch_mode {
                        PublishDispatchMode::Concurrent => {
                            active_accounts_serial.contains(&account_id)
                        }
                        PublishDispatchMode::Staggered => active_accounts_any.contains(&account_id),
                    };

                if blocked {
                    requeue_job_silently(state, &job.id, job.dispatch_mode).await;
                    continue;
                }

                match dispatch_job_to_extension(state, &job).await {
                    DispatchOutcome::Dispatched => {
                        active_platforms.insert(plat_key);
                        active_accounts_any.insert(account_id.clone());
                        if job.dispatch_mode == PublishDispatchMode::Staggered {
                            active_accounts_serial.insert(account_id.clone());
                        }
                    }
                    DispatchOutcome::ExtensionDisconnected => {
                        disconnected = true;
                        disconnected_accounts.insert(account_id.clone());
                    }
                    DispatchOutcome::SkippedOrFailed => {}
                }
            }
            continue;
        }

        // Still waiting for Chrome extension to connect for this account
        for job in &jobs_to_launch {
            active_platforms.insert((account_id.clone(), job.platform));
            active_accounts_any.insert(account_id.clone());
            if job.dispatch_mode == PublishDispatchMode::Staggered {
                active_accounts_serial.insert(account_id.clone());
            }
        }

        let started = *account_launching_since
            .entry(account_id.clone())
            .or_insert_with(Instant::now);
        if started.elapsed() >= Duration::from_secs(LAUNCH_TIMEOUT_SECS) {
            account_launching_since.remove(&account_id);
            for job in jobs_to_launch {
                mark_job_attention(
                    state,
                    &job.id,
                    "等待该账号 Chrome 扩展上线超时",
                    "已启动该账号 Chrome 窗口，但未检测到绑定到此账号的 CreatorFlow 扩展上线。请在该 Chrome 窗口加载扩展并打开配对页完成绑定，然后点击「继续执行」。",
                )
                .await;
            }
        }
    }

    // 2. Select runnable `queued` jobs (created_at ASC):
    //    - `Concurrent`: FIFO per (account_id, platform), parallel across different platforms
    //    - `Staggered`: strict FIFO per account_id (never leapfrog a stagger-waiting head job!)
    let now_iso = Utc::now().to_rfc3339();
    let mut seen_platform_head: HashSet<(String, PlatformId)> = HashSet::new();
    let mut seen_stagger_head: HashSet<String> = HashSet::new();
    let mut offline_to_launch: HashMap<String, Vec<PublishJob>> = HashMap::new();

    for job in queued_jobs {
        if launching_accounts.contains(&job.account_id)
            || disconnected_accounts.contains(&job.account_id)
        {
            continue;
        }

        let plat_key = (job.account_id.clone(), job.platform);

        match job.dispatch_mode {
            PublishDispatchMode::Concurrent => {
                if !seen_platform_head.insert(plat_key.clone()) {
                    continue;
                }
                if job
                    .run_after
                    .as_deref()
                    .is_some_and(|ra| ra > now_iso.as_str())
                {
                    continue;
                }
                if active_platforms.contains(&plat_key)
                    || active_accounts_serial.contains(&job.account_id)
                {
                    continue;
                }
            }
            PublishDispatchMode::Staggered => {
                if !seen_stagger_head.insert(job.account_id.clone()) {
                    continue;
                }
                // Prevent a later concurrent job on the same platform from jumping ahead of this staggered head
                seen_platform_head.insert(plat_key.clone());

                if job
                    .run_after
                    .as_deref()
                    .is_some_and(|ra| ra > now_iso.as_str())
                {
                    continue;
                }
                if active_accounts_any.contains(&job.account_id)
                    || active_platforms.contains(&plat_key)
                {
                    continue;
                }
            }
        }

        if state.has_account_extension(&job.account_id) {
            match dispatch_job_to_extension(state, &job).await {
                DispatchOutcome::Dispatched => {
                    active_platforms.insert(plat_key);
                    active_accounts_any.insert(job.account_id.clone());
                    if job.dispatch_mode == PublishDispatchMode::Staggered {
                        active_accounts_serial.insert(job.account_id.clone());
                    }
                }
                DispatchOutcome::ExtensionDisconnected => {
                    disconnected_accounts.insert(job.account_id.clone());
                }
                DispatchOutcome::SkippedOrFailed => {}
            }
        } else {
            // Coalesce all runnable jobs for this offline account into ONE Chrome launch
            active_platforms.insert(plat_key);
            active_accounts_any.insert(job.account_id.clone());
            if job.dispatch_mode == PublishDispatchMode::Staggered {
                active_accounts_serial.insert(job.account_id.clone());
            }
            offline_to_launch
                .entry(job.account_id.clone())
                .or_default()
                .push(job);
        }
    }

    // 3. Perform at most ONE coalesced Chrome launch per offline account
    for (account_id, jobs_batch) in offline_to_launch {
        let db_acc = state.db.clone();
        let acc_id_clone = account_id.clone();
        let account =
            match tokio::task::spawn_blocking(move || db_acc.get_account(&acc_id_clone)).await {
                Ok(Ok(a)) => a,
                _ => {
                    for job in jobs_batch {
                        mark_job_attention(
                            state,
                            &job.id,
                            "账号档案不存在",
                            "未找到该任务对应的账号配置，请重新选择账号并创建任务。",
                        )
                        .await;
                    }
                    continue;
                }
            };

        let port = state.port;
        let launch_res = tokio::task::spawn_blocking(move || {
            // Open only the lightweight local /pair page once (zero duplicate upload tabs,
            // zero macOS SingletonLock races, and auto-binds extension if needed).
            launch_chrome_for_account_deduped(
                &account,
                port,
                &[],
                true,
                Duration::from_secs(LAUNCH_DEDUPE_COOLDOWN_SECS),
            )
        })
        .await;

        match launch_res {
            Ok(Ok(_)) => {
                account_launching_since.insert(account_id.clone(), Instant::now());
                for job in jobs_batch {
                    let db_upd = state.db.clone();
                    let job_id = job.id.clone();
                    if let Ok(Ok(updated)) = tokio::task::spawn_blocking(move || {
                        db_upd.update_publish_job_progress(JobProgressUpdate {
                            job_id,
                            status: PublishJobStatus::Launching,
                            stage_message: Some(
                                "正在拉起该账号专属 Chrome 窗口并等待扩展上线…".to_string(),
                            ),
                            ..Default::default()
                        })
                    })
                    .await
                    {
                        state.broadcast("job.updated", json!({ "job": updated }));
                    }
                }
            }
            Ok(Err(e)) => {
                for job in jobs_batch {
                    mark_job_attention(
                        state,
                        &job.id,
                        "启动 Chrome 失败",
                        &format!("无法拉起账号专属 Chrome：{e}"),
                    )
                    .await;
                }
            }
            Err(e) => {
                for job in jobs_batch {
                    mark_job_attention(
                        state,
                        &job.id,
                        "启动 Chrome 异常",
                        &format!("后台任务异常：{e}"),
                    )
                    .await;
                }
            }
        }
    }
}

enum DispatchOutcome {
    Dispatched,
    ExtensionDisconnected,
    SkippedOrFailed,
}

async fn dispatch_job_to_extension(state: &AppState, job: &PublishJob) -> DispatchOutcome {
    let db = state.db.clone();
    let work_id = job.work_id.clone();
    let account_id = job.account_id.clone();
    let job_id = job.id.clone();

    let loaded = tokio::task::spawn_blocking(move || {
        let work = db.get_work(&work_id)?;
        let account = db.get_account(&account_id)?;
        let updated = db.update_publish_job_progress(JobProgressUpdate {
            job_id,
            status: PublishJobStatus::Uploading,
            stage_message: Some("已下发至账号专属扩展，正在打开创作页面…".to_string()),
            ..Default::default()
        })?;
        Ok::<_, crate::error::AppError>((updated, work, account))
    })
    .await;

    let Ok(Ok((updated_job, work, account))) = loaded else {
        mark_job_attention(
            state,
            &job.id,
            "加载作品或账号数据失败",
            "无法读取任务关联的作品或账号信息，请确认作品未被删除。",
        )
        .await;
        return DispatchOutcome::SkippedOrFailed;
    };

    // Guard against dispatching a job that was cancelled concurrently right before dispatch
    if updated_job.status == PublishJobStatus::Cancelled {
        return DispatchOutcome::SkippedOrFailed;
    }

    state.broadcast("job.updated", json!({ "job": updated_job }));

    let dispatched = state.send_to_account_extension(
        &updated_job.account_id,
        WsEvent::new(
            "job.dispatch",
            json!({
                "job": updated_job,
                "work": work,
                "account": account,
            }),
        ),
    );

    if !dispatched {
        // Extension disconnected right at dispatch moment: roll back cleanly to queued
        requeue_job_after_disconnect(state, &updated_job.id).await;
        return DispatchOutcome::ExtensionDisconnected;
    }

    DispatchOutcome::Dispatched
}

async fn requeue_job_after_disconnect(state: &AppState, job_id: &str) {
    let db_back = state.db.clone();
    let jid = job_id.to_string();
    if let Ok(Ok(requeued)) = tokio::task::spawn_blocking(move || {
        db_back.update_publish_job_progress(JobProgressUpdate {
            job_id: jid,
            status: PublishJobStatus::Queued,
            stage_message: Some("账号扩展连接波动，等待重新派发…".to_string()),
            ..Default::default()
        })
    })
    .await
    {
        state.broadcast("job.updated", json!({ "job": requeued }));
    }
}

async fn requeue_job_silently(
    state: &AppState,
    job_id: &str,
    dispatch_mode: PublishDispatchMode,
) {
    let db_back = state.db.clone();
    let jid = job_id.to_string();
    let msg = match dispatch_mode {
        PublishDispatchMode::Concurrent => "已加入并发队列，等待同平台空闲…".to_string(),
        PublishDispatchMode::Staggered => "已加入错峰串行队列，等待调度…".to_string(),
    };
    if let Ok(Ok(requeued)) = tokio::task::spawn_blocking(move || {
        db_back.update_publish_job_progress(JobProgressUpdate {
            job_id: jid,
            status: PublishJobStatus::Queued,
            stage_message: Some(msg),
            ..Default::default()
        })
    })
    .await
    {
        state.broadcast("job.updated", json!({ "job": requeued }));
    }
}

async fn mark_job_attention(state: &AppState, job_id: &str, stage: &str, reason: &str) {
    let db = state.db.clone();
    let jid = job_id.to_string();
    let stage_s = stage.to_string();
    let reason_s = reason.to_string();
    if let Ok(Ok(updated)) = tokio::task::spawn_blocking(move || {
        db.update_publish_job_progress(JobProgressUpdate {
            job_id: jid,
            status: PublishJobStatus::NeedsAttention,
            stage_message: Some(stage_s),
            attention_reason: Some(reason_s),
            ..Default::default()
        })
    })
    .await
    {
        state.broadcast("job.updated", json!({ "job": updated }));
    }
}
