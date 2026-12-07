import { describe, expect, it } from "vitest";
import { fillSmallVideoUpload } from "../src/content/adapters/shared";
import {
  executeOptInPublishClick,
  inspectPlatformPageState,
} from "../src/content/core/automation-probes";
import { setDomEngineFastMode } from "../src/content/core/dom-engine";
import { createDummyVideoAsset, createFullFillOptions, createTestWork } from "./fixtures/mock-work";

function createDoc(html: string): Document {
  const doc = document.implementation.createHTMLDocument("test");
  doc.body.innerHTML = html;
  return doc;
}

describe("automation-probes: inspectPlatformPageState", () => {
  it("detects login wall by URL and modal", () => {
    const doc = createDoc(`<div>加载中...</div>`);
    const urlState = inspectPlatformPageState(
      "douyin",
      doc,
      "https://creator.douyin.com/login?next=/creator-micro/content/upload",
    );
    expect(urlState.needsLogin).toBe(true);
    expect(urlState.videoReady).toBe(false);
    expect(urlState.uploadPhase).toBe("idle");

    const modalDoc = createDoc(`<div class="bili-mini-login-wrapper">扫码登录</div>`);
    const modalState = inspectPlatformPageState(
      "bilibili",
      modalDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(modalState.needsLogin).toBe(true);
    expect(modalState.uploadPhase).toBe("idle");
  });

  it("detects CAPTCHA and security verification modals without bypassing", () => {
    const doc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="geetest_panel">请完成安全验证</div>
    `);
    const state = inspectPlatformPageState(
      "bilibili",
      doc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(state.hasCaptcha).toBe(true);
    expect(state.needsLogin).toBe(false);
    expect(state.videoReady).toBe(false);
    expect(state.uploadPhase).toBe("idle");
  });

  it("reports uploading=true, numeric uploadProgress, and videoReady=false while upload progress is 0%..99%", () => {
    const doc = createDoc(`
      <div class="upload-progress" role="progressbar" aria-valuenow="42" aria-valuemax="100">正在上传 42%</div>
      <input placeholder="填写作品标题" />
      <div class="cover-box">封面</div>
    `);
    const state = inspectPlatformPageState(
      "douyin",
      doc,
      "https://creator.douyin.com/creator-micro/content/post/video",
    );
    expect(state.uploading).toBe(true);
    expect(state.uploadPhase).toBe("uploading");
    expect(state.uploadProgress).toBe(42);
    expect(state.videoReady).toBe(false);
    expect(state.coverReady).toBe(false);

    // Bug #2 regression: 0% aria-valuenow and 0% text (XHS .d-progress) MUST be uploading=true!
    const zeroAriaDoc = createDoc(`
      <div role="progressbar" aria-valuenow="0" aria-valuemax="100">0%</div>
      <input placeholder="填写作品标题" />
    `);
    const zeroAria = inspectPlatformPageState(
      "douyin",
      zeroAriaDoc,
      "https://creator.douyin.com/creator-micro/content/post/video",
    );
    expect(zeroAria.uploading).toBe(true);
    expect(zeroAria.uploadPhase).toBe("uploading");
    expect(zeroAria.uploadProgress).toBe(0);
    expect(zeroAria.videoReady).toBe(false);

    const xhsZeroDoc = createDoc(`
      <div class="d-progress">0%</div>
      <input placeholder="填写标题会有更多赞" />
    `);
    const xhsZero = inspectPlatformPageState(
      "xiaohongshu",
      xhsZeroDoc,
      "https://creator.xiaohongshu.com/publish/publish",
    );
    expect(xhsZero.uploading).toBe(true);
    expect(xhsZero.uploadPhase).toBe("uploading");
    expect(xhsZero.uploadProgress).toBe(0);
    expect(xhsZero.videoReady).toBe(false);

    // Inline width fill bar (Ant progress) + Kuaishou CSS-module `_progress_` + universal `取消上传`
    const antFillDoc = createDoc(`
      <div class="ant-progress"><div class="ant-progress-bg" style="width: 18%"></div></div>
    `);
    const antFill = inspectPlatformPageState(
      "kuaishou",
      antFillDoc,
      "https://cp.kuaishou.com/article/publish/video",
    );
    expect(antFill.uploadPhase).toBe("uploading");
    expect(antFill.uploadProgress).toBe(18);
    expect(antFill.videoReady).toBe(false);

    const ksModDoc = createDoc(`
      <div id="work-description-edit" contenteditable="true"></div>
      <div class="_progress_x9a2">上传中 62%</div>
    `);
    const ksMod = inspectPlatformPageState(
      "kuaishou",
      ksModDoc,
      "https://cp.kuaishou.com/article/publish/video",
    );
    expect(ksMod.uploadPhase).toBe("uploading");
    expect(ksMod.uploadProgress).toBe(62);
    expect(ksMod.videoReady).toBe(false);

    const cancelOnlyDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="video-bar"><button>取消上传</button></div>
    `);
    const cancelOnly = inspectPlatformPageState(
      "douyin",
      cancelOnlyDoc,
      "https://creator.douyin.com/creator-micro/content/post/video",
    );
    expect(cancelOnly.uploading).toBe(true);
    expect(cancelOnly.uploadPhase).toBe("uploading");
    expect(cancelOnly.videoReady).toBe(false);
  });

  it("Bug #1 regression: Bilibili .file-item with '已上传 35% ... 更换视频' is uploading (NOT done), and transitions cleanly through transcoding to ready", () => {
    const uploadingDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <span class="upload-status-intro">已上传 35% 12.4MB/s 剩余 5秒</span>
        <button>更换视频</button>
      </div>
    `);
    const uploadingState = inspectPlatformPageState(
      "bilibili",
      uploadingDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(uploadingState.uploading).toBe(true);
    expect(uploadingState.uploadPhase).toBe("uploading");
    expect(uploadingState.uploadProgress).toBe(35);
    expect(uploadingState.videoReady).toBe(false);

    // Transcoding after 100% upload -> processing (still not ready)
    const transcodingDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span class="upload-status-intro">上传完成，等待转码</span>
        <button>更换视频</button>
      </div>
    `);
    const transcodingState = inspectPlatformPageState(
      "bilibili",
      transcodingDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(transcodingState.uploading).toBe(true);
    expect(transcodingState.uploadPhase).toBe("processing");
    expect(transcodingState.videoReady).toBe(false);

    // Bare form without upload-done text on /upload/video/frame -> processing (never premature ready)
    const bareFormDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item"><span>lesson01.mp4</span></div>
    `);
    const bareState = inspectPlatformPageState(
      "bilibili",
      bareFormDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(bareState.videoReady).toBe(false);
    expect(bareState.uploadPhase).toBe("processing");

    // Upload completed -> ready!
    const doneDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <span class="upload-status-intro">已上传 100% 上传完成</span>
        <button>更换视频</button>
      </div>
    `);
    const doneState = inspectPlatformPageState(
      "bilibili",
      doneDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(doneState.uploading).toBe(false);
    expect(doneState.uploadPhase).toBe("ready");
    expect(doneState.uploadProgress).toBe(100);
    expect(doneState.videoReady).toBe(true);
    expect(doneState.coverReady).toBe(true);

    // Existing submission edit page (/upload-manager) without .file-item -> ready!
    const editManagerDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
    `);
    expect(
      inspectPlatformPageState(
        "bilibili",
        editManagerDoc,
        "https://member.bilibili.com/platform/upload-manager/article",
      ).videoReady,
    ).toBe(true);
  });

  it("enforces strict WeChat Channels Wujie ShadowRoot readiness (idle -> empty cover wrap -> disabled edit -> loaded cover img)", () => {
    const url = "https://channels.weixin.qq.com/platform/post/create";

    // 1. Clean post/create: form inputs ALREADY mounted, video dropzone present, NO cover preview -> idle!
    const idleDoc = createDoc(`<wujie-app id="wx"></wujie-app>`);
    const idleSr = idleDoc.getElementById("wx")!.attachShadow({ mode: "open" });
    idleSr.innerHTML = `
      <div class="ant-upload-drag"><input type="file" accept="video/mp4,video/*" /></div>
      <div class="input-editor" contenteditable="true"></div>
      <div class="post-short-title-wrap"><input placeholder="概括视频主要内容" /></div>
    `;
    const idleState = inspectPlatformPageState("channels", idleDoc, url);
    expect(idleState.uploadPhase).toBe("idle");
    expect(idleState.hasVideoInput).toBe(true);
    expect(idleState.uploading).toBe(false);
    expect(idleState.videoReady).toBe(false);
    expect(idleState.coverReady).toBe(false);

    // 2. Empty .vertical-cover-wrap skeleton without loaded img[src] -> processing (NOT ready!)
    const emptyCoverDoc = createDoc(`<wujie-app id="wx"></wujie-app>`);
    const emptySr = emptyCoverDoc.getElementById("wx")!.attachShadow({ mode: "open" });
    emptySr.innerHTML = `
      <div class="cover-preview-wrap">
        <div class="vertical-cover-wrap"><img src="" /><div class="edit-btn">编辑</div></div>
      </div>
    `;
    const emptyState = inspectPlatformPageState("channels", emptyCoverDoc, url);
    expect(emptyState.uploadPhase).toBe("processing");
    expect(emptyState.uploading).toBe(true);
    expect(emptyState.videoReady).toBe(false);
    expect(emptyState.coverReady).toBe(false);

    // 3. Loaded img[src] but .edit-btn is disabled -> still processing!
    const disabledEditDoc = createDoc(`<wujie-app id="wx"></wujie-app>`);
    const disabledSr = disabledEditDoc.getElementById("wx")!.attachShadow({ mode: "open" });
    disabledSr.innerHTML = `
      <div class="cover-preview-wrap">
        <div class="vertical-cover-wrap">
          <img class="vertical-img-size" src="https://finder.video.qq.com/frame.jpg" />
          <div class="edit-btn weui-desktop-btn_disabled">编辑</div>
        </div>
      </div>
    `;
    const disabledState = inspectPlatformPageState("channels", disabledEditDoc, url);
    expect(disabledState.videoReady).toBe(false);
    expect(disabledState.coverReady).toBe(false);

    // 4. Loaded cover preview img[src] + enabled .edit-btn -> ready!
    const readyDoc = createDoc(`<wujie-app id="wx"></wujie-app>`);
    const readySr = readyDoc.getElementById("wx")!.attachShadow({ mode: "open" });
    readySr.innerHTML = `
      <div class="cover-preview-wrap">
        <div class="vertical-cover-wrap">
          <img class="vertical-img-size" src="https://finder.video.qq.com/default-frame.jpg" />
          <div class="edit-btn">编辑</div>
        </div>
      </div>
    `;
    const readyState = inspectPlatformPageState("channels", readyDoc, url);
    expect(readyState.uploadPhase).toBe("ready");
    expect(readyState.uploading).toBe(false);
    expect(readyState.videoReady).toBe(true);
    expect(readyState.coverReady).toBe(true);
  });

  it("enforces strict Douyin readiness (blocks premature /post/video form mount, requires cover + done signal, tracks chaptersReady)", () => {
    const uploadUrl = "https://creator.douyin.com/creator-micro/content/upload";
    const postUrl = "https://creator.douyin.com/creator-micro/content/post/video";

    // 1. Dropzone -> idle
    const idleDoc = createDoc(`<div class="upload-area"><input type="file" accept="video/mp4" /></div>`);
    const idleState = inspectPlatformPageState("douyin", idleDoc, uploadUrl);
    expect(idleState.uploadPhase).toBe("idle");
    expect(idleState.hasVideoInput).toBe(true);
    expect(idleState.videoReady).toBe(false);

    // 2. Premature form mount right after file drop (title + Slate editor only, NO cover / NO done signal) -> NOT ready!
    const prematureDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="zone-container" contenteditable="true"></div>
    `);
    const prematureState = inspectPlatformPageState("douyin", prematureDoc, postUrl);
    expect(prematureState.uploadPhase).toBe("processing");
    expect(prematureState.uploading).toBe(true);
    expect(prematureState.videoReady).toBe(false);
    expect(prematureState.coverReady).toBe(false);

    // 3. Cover card still generating -> NOT ready!
    const coverLoadingDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="content-upload-new">
        <div class="coverControl-abc">封面生成中</div>
      </div>
      <div class="video-status">上传成功</div>
    `);
    expect(inspectPlatformPageState("douyin", coverLoadingDoc, postUrl).videoReady).toBe(false);

    // 4. Upload finished + coverControl ready, chapters NOT yet unlocked
    const readyNoChaptersDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="video-header"><span>上传成功</span><button>重新上传</button></div>
      <div class="content-upload-new">
        <div class="coverControl-CjlzqC">
          <div class="cover-Jg3T4p">选择封面</div>
          <div class="cover-tip-YkBvmu">横封面4:3</div>
        </div>
      </div>
    `);
    const readyNoChapters = inspectPlatformPageState("douyin", readyNoChaptersDoc, postUrl);
    expect(readyNoChapters.uploadPhase).toBe("ready");
    expect(readyNoChapters.videoReady).toBe(true);
    expect(readyNoChapters.coverReady).toBe(true);
    expect(readyNoChapters.chaptersReady).toBe(false);

    // 5. Mount live `视频章节` row -> chaptersReady becomes true!
    const chapterEl = readyNoChaptersDoc.createElement("div");
    chapterEl.className = "content-obt4oA";
    chapterEl.innerHTML = `
      <div><span class="title-content-oaqcSp">视频章节</span></div>
      <div class="content-pfjQLZ">为进度条增加章节信息</div>
    `;
    readyNoChaptersDoc.body.appendChild(chapterEl);
    const readyWithChapters = inspectPlatformPageState("douyin", readyNoChaptersDoc, postUrl);
    expect(readyWithChapters.videoReady).toBe(true);
    expect(readyWithChapters.chaptersReady).toBe(true);
  });

  it("enforces strict Xiaohongshu readiness (handles hover-hidden .cover-edit-entry, never deadlocks on submit-disabled, tracks chaptersReady)", () => {
    const url = "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video";

    // 1. Premature title input only -> processing (NOT ready!)
    const prematureDoc = createDoc(`<input placeholder="填写标题会有更多赞" />`);
    const premature = inspectPlatformPageState("xiaohongshu", prematureDoc, url);
    expect(premature.uploadPhase).toBe("processing");
    expect(premature.videoReady).toBe(false);
    expect(premature.coverReady).toBe(false);

    // 2. Live ready with hover-hidden .operator .cover-edit-entry + loaded preview img + submit-disabled="true"
    const readyDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="cover-plugin-preview">
        <img src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="operator" style="display: none;">
          <div class="cover-edit-entry">编辑封面</div>
        </div>
      </div>
      <xhs-publish-btn is-publish="true" submit-text="发布" submit-disabled="true" submit-loading="false"></xhs-publish-btn>
    `);
    const ready = inspectPlatformPageState("xiaohongshu", readyDoc, url);
    expect(ready.uploadPhase).toBe("ready");
    expect(ready.videoReady).toBe(true);
    expect(ready.coverReady).toBe(true);
    expect(ready.chaptersReady).toBe(false);

    // 3. Chapters entry unlocks -> chaptersReady=true
    const ch = readyDoc.createElement("div");
    ch.className = "chapter-container";
    ch.innerHTML = `<div class="add-box">添加章节</div>`;
    readyDoc.body.appendChild(ch);
    expect(inspectPlatformPageState("xiaohongshu", readyDoc, url).chaptersReady).toBe(true);
  });

  it("enforces strict Kuaishou readiness (rejects bare empty _high-cover-editor_, requires _default-cover_ img or done signal, tracks #chapter-guide)", () => {
    const url = "https://cp.kuaishou.com/article/publish/video";

    // 1. Premature: #work-description-edit + empty _high-cover-editor_ (NO cover img, NO done text) -> NOT ready!
    const prematureDoc = createDoc(`
      <div id="work-description-edit" contenteditable="true"></div>
      <div class="_high-cover-editor_abc"></div>
    `);
    const premature = inspectPlatformPageState("kuaishou", prematureDoc, url);
    expect(premature.uploadPhase).toBe("processing");
    expect(premature.videoReady).toBe(false);
    expect(premature.coverReady).toBe(false);

    // 2. Ready: loaded _default-cover_ img + disabled #chapter-guide -> videoReady=true, chaptersReady=false
    const readyDoc = createDoc(`
      <div id="work-description-edit" contenteditable="true"></div>
      <div class="_default-cover_abc"><img src="https://cdn.example.com/frame.jpg" /></div>
      <div id="chapter-guide">
        <span class="_chapter-btn_1"><div class="_button_1 _disabled_1">添加章节</div></span>
      </div>
    `);
    const readyLocked = inspectPlatformPageState("kuaishou", readyDoc, url);
    expect(readyLocked.uploadPhase).toBe("ready");
    expect(readyLocked.videoReady).toBe(true);
    expect(readyLocked.coverReady).toBe(true);
    expect(readyLocked.chaptersReady).toBe(false);

    // 3. Chapter button unlocks -> chaptersReady=true
    readyDoc.querySelector("._button_1")!.className = "_button_1";
    expect(inspectPlatformPageState("kuaishou", readyDoc, url).chaptersReady).toBe(true);
  });

  it("detects explicit platform upload failures immediately (even alongside frozen progress) without false-triggering on help text", () => {
    const biliFailDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="file-item">
        <span>demo.mp4</span>
        <span class="upload-status-intro">42% 视频上传失败，点击重试</span>
      </div>
    `);
    const biliFail = inspectPlatformPageState(
      "bilibili",
      biliFailDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliFail.uploadPhase).toBe("failed");
    expect(biliFail.uploading).toBe(false);
    expect(biliFail.videoReady).toBe(false);
    expect(biliFail.uploadError).toContain("视频上传失败");

    const xhsFormatDoc = createDoc(`<div class="d-toast">视频格式不支持，请上传 MP4/MOV</div>`);
    const xhsFail = inspectPlatformPageState(
      "xiaohongshu",
      xhsFormatDoc,
      "https://creator.xiaohongshu.com/publish/publish",
    );
    expect(xhsFail.uploadPhase).toBe("failed");
    expect(xhsFail.uploadError).toContain("格式不支持");

    // Advisory help text ("如遇上传失败请检查网络") MUST NOT trigger failed phase
    const advisoryDoc = createDoc(`
      <div class="upload-area">
        <input type="file" accept="video/mp4" />
        <div class="error-tip">如遇上传失败请检查网络连接</div>
      </div>
    `);
    const advisory = inspectPlatformPageState(
      "douyin",
      advisoryDoc,
      "https://creator.douyin.com/creator-micro/content/upload",
    );
    expect(advisory.uploadPhase).toBe("idle");
    expect(advisory.uploadError).toBeUndefined();

    // Channels Wujie shadowRoot upload failure
    const wxFailDoc = createDoc(`<wujie-app id="wx-fail"></wujie-app>`);
    const wxFailSr = wxFailDoc.getElementById("wx-fail")!.attachShadow({ mode: "open" });
    wxFailSr.innerHTML = `<div class="ant-message-error">视频上传失败，网络异常</div>`;
    const wxFail = inspectPlatformPageState(
      "channels",
      wxFailDoc,
      "https://channels.weixin.qq.com/platform/post/create",
    );
    expect(wxFail.uploadPhase).toBe("failed");
    expect(wxFail.uploadError).toContain("视频上传失败");
  });

  it("does not deadlock on '已上传 100%' + checkmark icon or completed byte text, while still detecting partial byte ratios and active transfer", () => {
    const biliUrl = "https://member.bilibili.com/platform/upload/video/frame";
    const douyinUrl = "https://creator.douyin.com/creator-micro/content/post/video";

    // 1. Bilibili .file-item with "已上传 100%" + .icon-sprite-duihao (NO literal "上传完成"/"上传成功", NO replace button) -> ready!
    const biliPct100IconDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <i class="icon-sprite-duihao"></i>
        <span class="upload-status-intro">已上传 100%</span>
      </div>
    `);
    const biliPct100Icon = inspectPlatformPageState("bilibili", biliPct100IconDoc, biliUrl);
    expect(biliPct100Icon.uploading).toBe(false);
    expect(biliPct100Icon.uploadPhase).toBe("ready");
    expect(biliPct100Icon.uploadProgress).toBe(100);
    expect(biliPct100Icon.videoReady).toBe(true);
    expect(biliPct100Icon.coverReady).toBe(true);

    // 1b. Bilibili .file-item with "已上传 100%" but HIDDEN checkmark icon (display:none) and no done text -> NOT ready!
    const biliHiddenIconDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <i class="icon-sprite-duihao" style="display: none"></i>
        <span class="upload-status-intro">已上传 100%</span>
      </div>
    `);
    const biliHiddenIcon = inspectPlatformPageState("bilibili", biliHiddenIconDoc, biliUrl);
    expect(biliHiddenIcon.videoReady).toBe(false);
    expect(biliHiddenIcon.uploadPhase).toBe("processing");

    // 2. Completed byte text ("已上传 45.2MB") alongside "上传成功" -> ready (NOT trapped in uploading!)
    const completedBytesDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="upload-info">已上传 45.2MB · 上传成功</div>
      <div class="content-upload-new">
        <div class="coverControl-abc">选择封面</div>
      </div>
    `);
    const completedBytes = inspectPlatformPageState("douyin", completedBytesDoc, douyinUrl);
    expect(completedBytes.uploading).toBe(false);
    expect(completedBytes.uploadPhase).toBe("ready");
    expect(completedBytes.videoReady).toBe(true);

    // 3. Partial byte ratio ("已上传 12.4MB / 50MB") -> actively uploading (NOT ready)
    const partialBytesDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span class="upload-status-intro">已上传 12.4MB / 50MB</span>
        <button>更换视频</button>
      </div>
    `);
    const partialBytes = inspectPlatformPageState("bilibili", partialBytesDoc, biliUrl);
    expect(partialBytes.uploading).toBe(true);
    expect(partialBytes.uploadPhase).toBe("uploading");
    expect(partialBytes.uploadProgress).toBe(24);
    expect(partialBytes.videoReady).toBe(false);

    // 4. "已上传 100%" paired with active transfer speed or "上传中" -> still uploading (clamped to 99)
    const stillTransferringDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span class="upload-status-intro">已上传 100% 0.2MB/s</span>
      </div>
    `);
    const stillTransferring = inspectPlatformPageState("bilibili", stillTransferringDoc, biliUrl);
    expect(stillTransferring.uploading).toBe(true);
    expect(stillTransferring.uploadPhase).toBe("uploading");
    expect(stillTransferring.uploadProgress).toBe(99);
    expect(stillTransferring.videoReady).toBe(false);

    // 5. "已上传 100% 等待转码" -> processing (100%), NOT trapped in uploading
    const pct100ProcessingDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot"></div>
      <div class="file-item">
        <span class="upload-status-intro">已上传 100% 等待转码</span>
      </div>
    `);
    const pct100Processing = inspectPlatformPageState("bilibili", pct100ProcessingDoc, biliUrl);
    expect(pct100Processing.uploading).toBe(true);
    expect(pct100Processing.uploadPhase).toBe("processing");
    expect(pct100Processing.uploadProgress).toBe(100);
    expect(pct100Processing.videoReady).toBe(false);
  });

  it("ignores mounted video player seekbar/volume/timeline controls at 0% after upload completes", () => {
    // 1. Xiaohongshu with mounted xgplayer (0% seekbar + role=progressbar + volume slider)
    const xhsPlayerDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="xgplayer">
        <video src="blob:https://creator.xiaohongshu.com/demo"></video>
        <div class="xgplayer-controls">
          <div class="xgplayer-progress" role="progressbar" aria-valuenow="0" aria-valuemax="100">
            <div class="xgplayer-progress-inner" style="width: 0%"></div>
            <div class="xgplayer-progress-played" style="width: 0%"></div>
          </div>
          <div class="xgplayer-volume" role="slider" aria-valuenow="0" aria-valuemax="100"></div>
        </div>
        <xg-progress role="progressbar" aria-valuenow="0" aria-valuemax="100"></xg-progress>
      </div>
      <div class="cover-plugin-preview">
        <img src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="operator" style="display: none;">
          <div class="cover-edit-entry">编辑封面</div>
        </div>
      </div>
    `);
    const xhsState = inspectPlatformPageState(
      "xiaohongshu",
      xhsPlayerDoc,
      "https://creator.xiaohongshu.com/publish/publish?target=video",
    );
    expect(xhsState.uploading).toBe(false);
    expect(xhsState.uploadPhase).toBe("ready");
    expect(xhsState.videoReady).toBe(true);
    expect(xhsState.coverReady).toBe(true);

    // 2. Bilibili with mounted bpx-player (0% seekbar + volume progressbar)
    const biliPlayerDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot">
        <img src="https://i0.hdslb.com/bfs/archive/frame.jpg" />
      </div>
      <div class="file-item">
        <span class="upload-status-intro">上传完成</span>
        <button>更换视频</button>
      </div>
      <div class="bpx-player-container">
        <div class="bpx-player-ctrl-progress" role="progressbar" aria-valuenow="0" aria-valuemax="100">
          <div class="bpx-player-progress-schedule-current" style="width: 0%"></div>
        </div>
        <div class="bpx-player-ctrl-volume">
          <div class="progress-bar" role="progressbar" aria-valuenow="50" aria-valuemax="100" style="width: 50%"></div>
        </div>
      </div>
    `);
    const biliState = inspectPlatformPageState(
      "bilibili",
      biliPlayerDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliState.uploading).toBe(false);
    expect(biliState.uploadPhase).toBe("ready");
    expect(biliState.videoReady).toBe(true);

    // 3. Douyin with video-js / control-bar / play-progress / seek / timeline controls at 0%
    const douyinPlayerDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="video-header"><span>上传成功</span></div>
      <div class="content-upload-new">
        <div class="coverControl-abc">选择封面</div>
      </div>
      <div class="video-js">
        <div class="vjs-control-bar">
          <div class="vjs-play-progress" role="progressbar" aria-valuenow="0" aria-valuemax="100" style="width: 0%"></div>
        </div>
      </div>
      <div class="player-control">
        <div class="seek-bar" role="progressbar" aria-valuenow="0" aria-valuemax="100"></div>
        <div class="timeline-track" role="progressbar" aria-valuenow="0" aria-valuemax="100"></div>
      </div>
    `);
    const douyinState = inspectPlatformPageState(
      "douyin",
      douyinPlayerDoc,
      "https://creator.douyin.com/creator-micro/content/post/video",
    );
    expect(douyinState.uploading).toBe(false);
    expect(douyinState.uploadPhase).toBe("ready");
    expect(douyinState.videoReady).toBe(true);

    // 4. Generic [class*="player"] [role="progressbar"] & .video-card wrapping .xgplayer volume % -> ready (NOT trapped!)
    const genericPlayerDoc = createDoc(`
      <div id="work-description-edit" contenteditable="true"></div>
      <div class="_default-cover_abc"><img src="https://cdn.example.com/frame.jpg" /></div>
      <div class="video-card">
        <div class="_player_x8a">
          <div role="progressbar" aria-valuenow="0" aria-valuemax="100"></div>
          <div class="xgplayer-volume">50%</div>
        </div>
      </div>
    `);
    const genericPlayerState = inspectPlatformPageState(
      "kuaishou",
      genericPlayerDoc,
      "https://cp.kuaishou.com/article/publish/video",
    );
    expect(genericPlayerState.uploading).toBe(false);
    expect(genericPlayerState.uploadPhase).toBe("ready");
    expect(genericPlayerState.videoReady).toBe(true);

    // 5. Legitimate upload progress bar nested inside a generic player wrapper MUST still be detected!
    const uploadInsideGenericWrapDoc = createDoc(`
      <input placeholder="填写作品标题" />
      <div class="player-wrap">
        <div class="upload-progress" role="progressbar" aria-valuenow="42" aria-valuemax="100">正在上传 42%</div>
      </div>
    `);
    const uploadInsideGenericWrap = inspectPlatformPageState(
      "douyin",
      uploadInsideGenericWrapDoc,
      "https://creator.douyin.com/creator-micro/content/post/video",
    );
    expect(uploadInsideGenericWrap.uploading).toBe(true);
    expect(uploadInsideGenericWrap.uploadPhase).toBe("uploading");
    expect(uploadInsideGenericWrap.uploadProgress).toBe(42);
    expect(uploadInsideGenericWrap.videoReady).toBe(false);
  });

  it("rejects SVG placeholder <img>, hidden <img>, and Bilibili bare filename-only .file-item with cover <img>", () => {
    // 1. Channels Wujie cover card with data:image/svg+xml placeholder -> NOT ready!
    const wxSvgDataDoc = createDoc(`<wujie-app id="wx-svg"></wujie-app>`);
    const wxSvgSr = wxSvgDataDoc.getElementById("wx-svg")!.attachShadow({ mode: "open" });
    wxSvgSr.innerHTML = `
      <div class="cover-preview-wrap">
        <div class="vertical-cover-wrap">
          <img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" />
          <div class="edit-btn">编辑</div>
        </div>
      </div>
    `;
    const wxSvgData = inspectPlatformPageState(
      "channels",
      wxSvgDataDoc,
      "https://channels.weixin.qq.com/platform/post/create",
    );
    expect(wxSvgData.coverReady).toBe(false);
    expect(wxSvgData.videoReady).toBe(false);
    expect(wxSvgData.uploadPhase).toBe("processing");

    // 2. Kuaishou _default-cover_ with .svg URL (including query string) -> NOT ready!
    const ksSvgUrlDoc = createDoc(`
      <div id="work-description-edit" contenteditable="true"></div>
      <div class="_default-cover_abc">
        <img src="https://cdn.example.com/assets/empty-cover.svg?v=2" />
      </div>
    `);
    const ksSvgUrl = inspectPlatformPageState(
      "kuaishou",
      ksSvgUrlDoc,
      "https://cp.kuaishou.com/article/publish/video",
    );
    expect(ksSvgUrl.coverReady).toBe(false);
    expect(ksSvgUrl.videoReady).toBe(false);

    // 3. Xiaohongshu hidden <img> (display: none) inside .cover-plugin-preview -> NOT ready!
    const xhsHiddenImgDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="cover-plugin-preview">
        <img style="display: none" src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="operator" style="display: none;">
          <div class="cover-edit-entry">编辑封面</div>
        </div>
      </div>
    `);
    const xhsHiddenImg = inspectPlatformPageState(
      "xiaohongshu",
      xhsHiddenImgDoc,
      "https://creator.xiaohongshu.com/publish/publish",
    );
    expect(xhsHiddenImg.coverReady).toBe(false);
    expect(xhsHiddenImg.videoReady).toBe(false);

    // 4. Bilibili bare filename-only .file-item + cover <img> (no done text, no replace action) -> NOT ready!
    const biliBareWithImgDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot">
        <img src="https://i0.hdslb.com/bfs/archive/default.jpg" />
      </div>
      <div class="file-item"><span>lesson01.mp4</span></div>
    `);
    const biliBareWithImg = inspectPlatformPageState(
      "bilibili",
      biliBareWithImgDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliBareWithImg.videoReady).toBe(false);
    expect(biliBareWithImg.uploadPhase).toBe("processing");

    // 5. Bilibili .file-item with replace-video action (no uploading/processing text) + SVG placeholder cover -> NOT ready!
    const biliReplaceSvgCoverDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot">
        <img src="https://cdn.example.com/placeholder.svg" />
      </div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <button>更换视频</button>
      </div>
    `);
    const biliReplaceSvgCover = inspectPlatformPageState(
      "bilibili",
      biliReplaceSvgCoverDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliReplaceSvgCover.videoReady).toBe(false);
    expect(biliReplaceSvgCover.coverReady).toBe(false);
    expect(biliReplaceSvgCover.uploadPhase).toBe("processing");

    // 6. Bilibili .file-item with hidden replace button + real cover <img> -> NOT ready!
    const biliHiddenReplaceDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot">
        <img src="https://i0.hdslb.com/bfs/archive/frame.jpg" />
      </div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <button style="display: none">更换视频</button>
      </div>
    `);
    const biliHiddenReplace = inspectPlatformPageState(
      "bilibili",
      biliHiddenReplaceDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliHiddenReplace.videoReady).toBe(false);
    expect(biliHiddenReplace.uploadPhase).toBe("processing");

    // 7. Bilibili .file-item with visible replace-video action (no uploading/processing text) + real visible cover <img> -> ready!
    const biliReplaceWithImgDoc = createDoc(`
      <input placeholder="请输入稿件标题" />
      <div class="cover-slot">
        <img src="https://i0.hdslb.com/bfs/archive/frame.jpg" />
      </div>
      <div class="file-item">
        <span>lesson01.mp4</span>
        <button>更换视频</button>
      </div>
    `);
    const biliReplaceWithImg = inspectPlatformPageState(
      "bilibili",
      biliReplaceWithImgDoc,
      "https://member.bilibili.com/platform/upload/video/frame",
    );
    expect(biliReplaceWithImg.videoReady).toBe(true);
    expect(biliReplaceWithImg.uploadPhase).toBe("ready");
  });

  it("fillSmallVideoUpload matches .ant-upload-drag / .bcc-upload-wrapper non-image fallbacks and ignores image inputs", async () => {
    setDomEngineFastMode(true);
    try {
      const doc = createDoc(`
        <div class="ant-upload-drag"><input id="img-only" type="file" accept="image/png,image/jpeg" /></div>
        <div class="bcc-upload-wrapper"><input id="bili-vid" type="file" /></div>
      `);
      let imgChanged = false;
      let vidName = "";
      doc.getElementById("img-only")!.addEventListener("change", () => {
        imgChanged = true;
      });
      const biliVid = doc.getElementById("bili-vid") as HTMLInputElement;
      biliVid.addEventListener("change", () => {
        vidName = biliVid.files?.[0]?.name ?? "";
      });

      const res = await fillSmallVideoUpload("bilibili", {
        work: createTestWork(),
        options: createFullFillOptions({ uploadVideoSmallOnly: true }),
        videoAsset: createDummyVideoAsset("lesson03.mp4"),
        doc,
      });

      expect(typeof res).toBe("object");
      if (typeof res === "object") {
        expect(res.status).toBe("success");
      }
      expect(imgChanged).toBe(false);
      expect(vidName).toBe("lesson03.mp4");
    } finally {
      setDomEngineFastMode(false);
    }
  });

  it("Issue #2 regression: ignores hidden WeChat Channels '管理员本人验证' modals inside <wujie-app> Shadow DOM (display:none, visibility:hidden, opacity:0, aria-hidden, hidden host, real-layout zero-rect) while detecting genuinely visible ones", () => {
    const url = "https://channels.weixin.qq.com/platform/post/create";

    const makeRect = (width: number, height: number, left = 0, top = 0): DOMRect =>
      ({
        width,
        height,
        left,
        top,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const mountWujieWithVerify = (wrpAttrs: string, hostAttrs = "") => {
      const doc = createDoc(`<wujie-app id="wx" ${hostAttrs}></wujie-app>`);
      const sr = doc.getElementById("wx")!.attachShadow({ mode: "open" });
      sr.innerHTML = `
        <div class="ant-upload-drag"><input type="file" accept="video/mp4,video/*" /></div>
        <div class="finder-common-dialog admin-verify-dialog">
          <div class="weui-desktop-dialog__wrp" ${wrpAttrs}>
            <div class="weui-desktop-dialog">
              <div class="weui-desktop-dialog__hd">管理员本人验证</div>
              <div class="weui-desktop-dialog__bd">为保障账号安全，需管理员扫码验证通过后可继续发表作品 使用手机微信</div>
            </div>
          </div>
        </div>
      `;
      return { doc, sr };
    };

    // 1. Pre-mounted Vue v-show="false" (`style="display: none;"`) on `.weui-desktop-dialog__wrp`
    //    wrapped by visible outer `.finder-common-dialog` (exact live WeChat Channels bug!)
    const displayNone = mountWujieWithVerify(`style="display: none;"`);
    const s1 = inspectPlatformPageState("channels", displayNone.doc, url);
    expect(s1.hasCaptcha).toBe(false);
    expect(s1.uploadPhase).toBe("idle");
    expect(s1.hasVideoInput).toBe(true);

    // 2. `visibility: hidden` on `.weui-desktop-dialog__wrp`
    const visHidden = mountWujieWithVerify(`style="visibility: hidden;"`);
    expect(inspectPlatformPageState("channels", visHidden.doc, url).hasCaptcha).toBe(false);

    // 3. `opacity: 0; pointer-events: none` transition-hidden modal
    const opacityZero = mountWujieWithVerify(`style="opacity: 0; pointer-events: none;"`);
    expect(inspectPlatformPageState("channels", opacityZero.doc, url).hasCaptcha).toBe(false);

    // 4. `aria-hidden="true"` on modal wrapper ancestor
    const ariaHidden = mountWujieWithVerify(`aria-hidden="true"`);
    expect(inspectPlatformPageState("channels", ariaHidden.doc, url).hasCaptcha).toBe(false);

    // 5. Shadow DOM host `<wujie-app style="display: none">` hides inner modal across ShadowRoot boundary
    const hiddenHost = mountWujieWithVerify("", `style="display: none;"`);
    expect(inspectPlatformPageState("channels", hiddenHost.doc, url).hasCaptcha).toBe(false);

    // 6. Mocked real-Chrome layout: outer `.finder-common-dialog` is width=1200,height=0 while
    //    inner `.weui-desktop-dialog__wrp` & `.weui-desktop-dialog` have 0x0 rects (e.g. CSS class / scale(0))
    const realLayoutHidden = mountWujieWithVerify("");
    realLayoutHidden.doc.documentElement.getBoundingClientRect = () => makeRect(1280, 800);
    const outerHidden = realLayoutHidden.sr.querySelector<HTMLElement>(".finder-common-dialog")!;
    const wrpHidden = realLayoutHidden.sr.querySelector<HTMLElement>(".weui-desktop-dialog__wrp")!;
    const dlgHidden = realLayoutHidden.sr.querySelector<HTMLElement>(".weui-desktop-dialog")!;
    outerHidden.getBoundingClientRect = () => makeRect(1200, 0);
    wrpHidden.getBoundingClientRect = () => makeRect(0, 0);
    dlgHidden.getBoundingClientRect = () => makeRect(0, 0);
    const s6 = inspectPlatformPageState("channels", realLayoutHidden.doc, url);
    expect(s6.hasCaptcha).toBe(false);
    expect(s6.uploadPhase).toBe("idle");
    expect(s6.hasVideoInput).toBe(true);

    // 7. Genuinely visible modal in jsdom -> MUST return hasCaptcha: true
    const visibleJsdom = mountWujieWithVerify(`style="display: block;"`);
    const s7 = inspectPlatformPageState("channels", visibleJsdom.doc, url);
    expect(s7.hasCaptcha).toBe(true);
    expect(s7.reason).toContain("管理员本人验证");
    expect(s7.reason).toContain("需管理员扫码验证通过后可继续发表作品");

    // 8. Genuinely visible fixed-position modal in real-Chrome layout (even when outer wrapper has height=0!) -> MUST return hasCaptcha: true
    const realLayoutVisible = mountWujieWithVerify(`style="position: fixed; display: block;"`);
    realLayoutVisible.doc.documentElement.getBoundingClientRect = () => makeRect(1280, 800);
    const outerVis = realLayoutVisible.sr.querySelector<HTMLElement>(".finder-common-dialog")!;
    const wrpVis = realLayoutVisible.sr.querySelector<HTMLElement>(".weui-desktop-dialog__wrp")!;
    const dlgVis = realLayoutVisible.sr.querySelector<HTMLElement>(".weui-desktop-dialog")!;
    outerVis.getBoundingClientRect = () => makeRect(1200, 0);
    wrpVis.getBoundingClientRect = () => makeRect(1280, 800);
    dlgVis.getBoundingClientRect = () => makeRect(480, 360, 400, 220);
    const s8 = inspectPlatformPageState("channels", realLayoutVisible.doc, url);
    expect(s8.hasCaptcha).toBe(true);
    expect(s8.reason).toContain("管理员本人验证");

    // 9. Visible non-fixed child dialog inside a 0x0 `position: fixed` anchor inside an `overflow: hidden; height: 0` wrapper -> MUST still detect hasCaptcha: true
    const fixedAnchorDoc = createDoc(`<wujie-app id="wx-fixed-anchor"></wujie-app>`);
    const fixedAnchorSr = fixedAnchorDoc
      .getElementById("wx-fixed-anchor")!
      .attachShadow({ mode: "open" });
    fixedAnchorSr.innerHTML = `
      <div class="finder-common-dialog" style="height: 0; overflow: hidden;">
        <div class="fixed-portal-anchor" style="position: fixed; width: 0; height: 0;">
          <div class="weui-desktop-dialog">管理员本人验证为保障账号安全，需管理员扫码验证通过后可继续发表作品</div>
        </div>
      </div>
    `;
    fixedAnchorDoc.documentElement.getBoundingClientRect = () => makeRect(1280, 800);
    fixedAnchorSr.querySelector<HTMLElement>(".finder-common-dialog")!.getBoundingClientRect = () =>
      makeRect(1200, 0);
    fixedAnchorSr.querySelector<HTMLElement>(".fixed-portal-anchor")!.getBoundingClientRect = () =>
      makeRect(0, 0);
    fixedAnchorSr.querySelector<HTMLElement>(".weui-desktop-dialog")!.getBoundingClientRect = () =>
      makeRect(480, 360, 400, 220);
    const s9 = inspectPlatformPageState("channels", fixedAnchorDoc, url);
    expect(s9.hasCaptcha).toBe(true);
    expect(s9.reason).toContain("管理员本人验证");
  });

  it("Issue #5b regression: Kuaishou ignores hidden login modals/script tags, excludes #main-tours input, and detects cover-shell processing", () => {
    const url = "https://cp.kuaishou.com/article/publish/video";

    // Hidden login modal + script JSON mentioning 登录 text + real video input -> NOT needsLogin, hasVideoInput=true
    const doc = createDoc(`
      <script>window.__INIT__ = { hint: "请先登录 扫码登录 立即登录" };</script>
      <div class="login-modal-wrap">
        <div class="login-inner" style="display: none;">扫码登录</div>
      </div>
      <div id="main-tours"><input type="file" /></div>
      <div class="_uploader_x1"><input type="file" accept="video/mp4,.mov" /></div>
    `);
    const state = inspectPlatformPageState("kuaishou", doc, url);
    expect(state.needsLogin).toBe(false);
    expect(state.hasCaptcha).toBe(false);
    expect(state.hasVideoInput).toBe(true);
    expect(state.uploadPhase).toBe("idle");

    // #main-tours alone must NOT count as hasVideoInput
    const toursOnlyDoc = createDoc(`<div id="main-tours"><input type="file" /></div>`);
    expect(inspectPlatformPageState("kuaishou", toursOnlyDoc, url).hasVideoInput).toBe(false);

    // Mounted cover editor before #work-description-edit -> processing (not idle)
    const coverShellDoc = createDoc(`<div class="_high-cover-editor_abc"></div>`);
    const coverShellState = inspectPlatformPageState("kuaishou", coverShellDoc, url);
    expect(coverShellState.uploadPhase).toBe("processing");
    expect(coverShellState.uploading).toBe(true);
    expect(coverShellState.videoReady).toBe(false);
  });

  it("Xiaohongshu Dec 2026 chaptersReady detects enabled span.add-chapter-title while ignoring standalone button.smart-generate-btn or disabled triggers", () => {
    const url = "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video";

    // 1. Only smart-generate-btn without add-chapter-title -> chaptersReady: false
    const smartOnlyDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="cover-plugin-preview">
        <img src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="cover-edit-entry">编辑封面</div>
      </div>
      <div class="chapter-section">
        <button class="smart-generate-btn">智能生成章节</button>
      </div>
    `);
    const smartOnly = inspectPlatformPageState("xiaohongshu", smartOnlyDoc, url);
    expect(smartOnly.videoReady).toBe(true);
    expect(smartOnly.chaptersReady).toBe(false);

    // 2. Live Dec 2026 DOM with span.add-chapter-title + span.add-chapter-desc -> chaptersReady: true
    const liveNewDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="cover-plugin-preview">
        <img src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="cover-edit-entry">编辑封面</div>
      </div>
      <div class="chapter-section">
        <button class="smart-generate-btn">智能生成章节</button>
        <div role="button" class="add-chapter-card">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
      </div>
    `);
    const liveNew = inspectPlatformPageState("xiaohongshu", liveNewDoc, url);
    expect(liveNew.videoReady).toBe(true);
    expect(liveNew.chaptersReady).toBe(true);

    // 3. Disabled ancestor wrapping span.add-chapter-title -> chaptersReady: false
    const disabledDoc = createDoc(`
      <input placeholder="填写标题会有更多赞" />
      <div class="cover-plugin-preview">
        <img src="https://sns-webpic-qc.xhscdn.com/frame.jpg" />
        <div class="cover-edit-entry">编辑封面</div>
      </div>
      <div class="chapter-section">
        <button disabled class="add-chapter-btn">
          <span class="add-chapter-title">添加章节</span>
        </button>
      </div>
    `);
    expect(inspectPlatformPageState("xiaohongshu", disabledDoc, url).chaptersReady).toBe(false);
  });
});

describe("automation-probes: executeOptInPublishClick", () => {
  it("refuses to click publish when a CAPTCHA is already present", async () => {
    const doc = createDoc(`
      <div role="dialog">请完成安全验证：向右拖动滑块</div>
      <button class="primary">立即投稿</button>
    `);
    let clicked = false;
    doc.querySelector("button")!.addEventListener("click", () => {
      clicked = true;
    });

    const res = await executeOptInPublishClick("bilibili", doc, {
      watchMs: 60,
      pollMs: 15,
      urlGetter: () => "https://member.bilibili.com/platform/upload/video/frame",
    });

    expect(clicked).toBe(false);
    expect(res.clicked).toBe(false);
    expect(res.published).toBe(false);
    expect(res.needsVerification).toBe(true);
  });

  it("clicks exact platform publish button (never draft) and detects success toast", async () => {
    const doc = createDoc(`
      <div class="footer">
        <button>存草稿</button>
        <button class="submit-btn primary">立即投稿</button>
      </div>
    `);
    let draftClicked = false;
    let publishClicked = false;
    const buttons = doc.querySelectorAll("button");
    buttons[0].addEventListener("click", () => {
      draftClicked = true;
    });
    buttons[1].addEventListener("click", () => {
      publishClicked = true;
      const toast = doc.createElement("div");
      toast.className = "bili-toast";
      toast.textContent = "稿件投递成功";
      doc.body.appendChild(toast);
    });

    const res = await executeOptInPublishClick("bilibili", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://member.bilibili.com/platform/upload/video/frame",
    });

    expect(draftClicked).toBe(false);
    expect(publishClicked).toBe(true);
    expect(res.clicked).toBe(true);
    expect(res.published).toBe(true);
    expect(res.needsVerification).toBe(false);
  });

  it("pauses as needsVerification when security verification modal pops up after clicking publish", async () => {
    const doc = createDoc(`
      <div class="submit-bar">
        <button class="primary">发布</button>
      </div>
    `);
    doc.querySelector("button")!.addEventListener("click", () => {
      const modal = doc.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.textContent = "为了您的账号安全，请完成短信验证码校验";
      doc.body.appendChild(modal);
    });

    const res = await executeOptInPublishClick("douyin", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://creator.douyin.com/creator-micro/content/upload",
    });

    expect(res.clicked).toBe(true);
    expect(res.published).toBe(false);
    expect(res.needsVerification).toBe(true);
  });

  it("finds and clicks WeChat Channels 发表 button inside Shadow DOM and detects URL redirect", async () => {
    const doc = createDoc(`<wujie-app id="channels"></wujie-app>`);
    const shadow = doc.getElementById("channels")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<div class="footer"><button class="weui-desktop-btn_primary">发表</button></div>`;
    let currentUrl = "https://channels.weixin.qq.com/platform/post/create";
    shadow.querySelector("button")!.addEventListener("click", () => {
      currentUrl = "https://channels.weixin.qq.com/platform/post/list";
    });

    const res = await executeOptInPublishClick("channels", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => currentUrl,
    });

    expect(res.clicked).toBe(true);
    expect(res.published).toBe(true);
    expect(res.publishedUrl).toBe("https://channels.weixin.qq.com/platform/post/list");
  });

  it("triggers Xiaohongshu <xhs-publish-btn> closed Shadow DOM button via chrome.dom.openOrClosedShadowRoot", async () => {
    const doc = createDoc(
      `<xhs-publish-btn is-publish="true" submit-text="发布" save-text="暂存离开" submit-disabled="false" submit-loading="false"></xhs-publish-btn>`,
    );
    const host = doc.querySelector("xhs-publish-btn")!;
    const closedShadow = host.attachShadow({ mode: "closed" });
    closedShadow.innerHTML = `
      <button class="ce-btn white">暂存离开</button>
      <button class="ce-btn bg-red">发布</button>
    `;

    let draftClicked = false;
    let publishClicked = false;
    let currentUrl = "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video";
    closedShadow.querySelector(".white")!.addEventListener("click", () => {
      draftClicked = true;
    });
    closedShadow.querySelector(".bg-red")!.addEventListener("click", () => {
      publishClicked = true;
      currentUrl = "https://creator.xiaohongshu.com/publish/success";
    });

    const prevChrome = (globalThis as Record<string, unknown>).chrome;
    (globalThis as Record<string, unknown>).chrome = {
      dom: {
        openOrClosedShadowRoot: (el: Element) => (el === host ? closedShadow : null),
      },
    };

    try {
      const res = await executeOptInPublishClick("xiaohongshu", doc, {
        watchMs: 120,
        pollMs: 20,
        urlGetter: () => currentUrl,
      });
      expect(draftClicked).toBe(false);
      expect(publishClicked).toBe(true);
      expect(res.clicked).toBe(true);
      expect(res.published).toBe(true);
    } finally {
      (globalThis as Record<string, unknown>).chrome = prevChrome;
    }
  });

  it("falls back to CustomEvent('publish') on <xhs-publish-btn> and respects submit-disabled", async () => {
    const disabledDoc = createDoc(
      `<xhs-publish-btn is-publish="true" submit-text="发布" submit-disabled="true"></xhs-publish-btn>`,
    );
    const disabledRes = await executeOptInPublishClick("xiaohongshu", disabledDoc, {
      watchMs: 60,
      pollMs: 15,
      urlGetter: () => "https://creator.xiaohongshu.com/publish/publish",
    });
    expect(disabledRes.clicked).toBe(false);
    expect(disabledRes.published).toBe(false);

    const doc = createDoc(
      `<xhs-publish-btn is-publish="true" submit-text="发布" submit-disabled="false"></xhs-publish-btn>`,
    );
    const host = doc.querySelector("xhs-publish-btn")!;
    let dispatchedPublish = false;
    host.addEventListener("publish", () => {
      dispatchedPublish = true;
      const toast = doc.createElement("div");
      toast.className = "d-toast";
      toast.textContent = "发布成功";
      doc.body.appendChild(toast);
    });

    const res = await executeOptInPublishClick("xiaohongshu", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://creator.xiaohongshu.com/publish/publish",
    });
    expect(dispatchedPublish).toBe(true);
    expect(res.clicked).toBe(true);
    expect(res.published).toBe(true);
  });

  it("finds and clicks Kuaishou div._button-primary_ publish button", async () => {
    const doc = createDoc(`
      <div class="_footer_abc">
        <div class="_button_1 _button-default_1">暂存草稿</div>
        <div class="_button_1 _button-primary_1">发布</div>
      </div>
    `);
    let published = false;
    doc.querySelector("._button-primary_1")!.addEventListener("click", () => {
      published = true;
      const toast = doc.createElement("div");
      toast.className = "ks-toast";
      toast.textContent = "作品发布成功";
      doc.body.appendChild(toast);
    });

    const res = await executeOptInPublishClick("kuaishou", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://cp.kuaishou.com/article/publish/video",
    });
    expect(published).toBe(true);
    expect(res.clicked).toBe(true);
    expect(res.published).toBe(true);
  });

  it("ignores Bilibili sidebar #nav_upload_btn, clicks .submit-container .submit-add, and detects in-page .step-des 稿件投递成功 without URL change", async () => {
    const doc = createDoc(`
      <aside class="nav-wrap">
        <div class="nav-upload-btn newApp"><a id="nav_upload_btn">投稿</a></div>
      </aside>
      <div class="submit-container">
        <span class="submit-draft">存草稿</span>
        <span class="submit-button-anchor">
          <span class="submit-add">立即投稿</span>
        </span>
      </div>
    `);
    let sidebarClicked = false;
    let submitClicked = false;
    doc.querySelector("#nav_upload_btn")!.addEventListener("click", () => {
      sidebarClicked = true;
    });
    doc.querySelector(".submit-add")!.addEventListener("click", () => {
      submitClicked = true;
      const done = doc.createElement("div");
      done.className = "step-des";
      done.textContent = "稿件投递成功";
      doc.body.appendChild(done);
    });

    const res = await executeOptInPublishClick("bilibili", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://member.bilibili.com/platform/upload/video/frame",
    });

    expect(sidebarClicked).toBe(false);
    expect(submitClicked).toBe(true);
    expect(res.clicked).toBe(true);
    expect(res.published).toBe(true);
  });

  it("surfaces Bilibili .bcc-message validation toast verbatim instead of timing out", async () => {
    const doc = createDoc(`
      <div class="submit-container">
        <span class="submit-add">立即投稿</span>
      </div>
    `);
    doc.querySelector(".submit-add")!.addEventListener("click", () => {
      const msg = doc.createElement("div");
      msg.className = "bcc-message";
      msg.textContent = "至少选择一个分区吧";
      doc.body.appendChild(msg);
    });

    const res = await executeOptInPublishClick("bilibili", doc, {
      watchMs: 120,
      pollMs: 20,
      urlGetter: () => "https://member.bilibili.com/platform/upload/video/frame",
    });

    expect(res.clicked).toBe(true);
    expect(res.published).toBe(false);
    expect(res.message).toContain("至少选择一个分区吧");
  });
});
