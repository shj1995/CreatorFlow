import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillBilibiliTopic } from "../../src/content/adapters/bilibili-topic";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";

const topic = "自然观察";
const near = topic + "日记";
const fill = (name = topic) => fillBilibiliTopic(document, name);
const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const forbidden = vi.fn();

function chip(name: string, isTopic = true) {
  find(".tag-pre-wrp").insertAdjacentHTML("beforeend", `
    <div class="label-item-v2-container">${isTopic ? '<i class="topic-icon"></i>' : ""}
      <span class="label-item-v2-content">${name}</span><button class="close">删除</button>
    </div>`);
}

function recommend(name: string, attrs = "") {
  find(".tag-topic-list").insertAdjacentHTML("beforeend",
    `<div class="hot-tag-item" ${attrs}><span>${name}</span></div>`);
  const clicked = vi.fn();
  find(".tag-topic-list .hot-tag-item:last-child").onclick = clicked;
  return clicked;
}

function search(rows: readonly string[] = [near, topic]) {
  const dialog = document.createElement("div");
  dialog.className = "bcc-dialog";
  dialog.innerHTML = `
    <div class="topic-dialog-head"><div class="topic-dialog-search"><input></div>
      <div class="bcc-popover">提示：最多可选1个话题；如果稿件与所选活动话题要求不符合，可能会无法参加活动哦~</div>
    </div>
    <div class="results"></div><button class="submit-cancel">取消</button>
    <button class="ok" disabled>确定</button><button class="publish">立即投稿</button>`;
  const box = dialog.querySelector("input")!;
  const ok = dialog.querySelector<HTMLButtonElement>(".ok")!;
  const results = dialog.querySelector(".results")!;
  const selected = vi.fn((name: string) => { ok.disabled = false; });
  const opened = vi.fn(() => { document.body.append(dialog); });
  const cancelled = vi.fn(() => dialog.remove());
  const confirmed = vi.fn(() => { dialog.remove(); chip(topic); });
  const render = (names = rows) => {
    results.innerHTML = names.map(name => `<div class="dialog-item">
      <span class="topic-tag-name">${name}</span><span class="topic-vv">38万播放</span>
      <span class="check-radio-v2-box"></span></div>`).join("");
    results.querySelectorAll<HTMLElement>(".dialog-item").forEach((row, i) => {
      row.onclick = () => {
        row.querySelector(".check-radio-v2-box")!.classList.add("check-radio-v2-box-checked");
        selected(names[i]);
      };
    });
  };
  render([topic]); // A stale exact match must never be clicked.
  const keyword = vi.fn((_value: string) => { setTimeout(render, 6); });
  box.oninput = () => { if (box.value) keyword(box.value); };
  find(".tag-more").onclick = opened;
  dialog.querySelector<HTMLButtonElement>(".submit-cancel")!.onclick = cancelled;
  ok.onclick = confirmed;
  return { dialog, box, ok, render, keyword, opened, selected, cancelled, confirmed };
}

describe("Bilibili topic selection", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = `
      <div class="tag-input-wrp"><div class="tag-pre-wrp"></div><input></div>
      <div class="tag-list"><span class="hot-tag-item">${topic}</span></div>
      <div class="tag-topic-wrp"><div class="tag-topic-list"></div><span class="tag-more">搜索更多话题 &gt;</span></div>
      <button>确定</button><button>存草稿</button><button>立即投稿</button>`;
    forbidden.mockClear();
    document.body.onclick = e => {
      if ((e.target as Element).closest(".publish, body > button, .close, .tag-list")) forbidden();
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.onclick = null;
    document.body.replaceChildren();
    setDomEngineFastMode(false);
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("uses the exact recommendation once and preserves nine ordinary tags", async () => {
    for (let i = 0; i < 9; i++) chip("标签" + i, false);
    const { opened } = search();
    const other = recommend(near);
    const exact = recommend(topic);
    exact.mockImplementation(() => { setTimeout(() => chip(topic), 5); });
    expect((await fill(` #${topic}# `)).status).toBe("success");
    expect((await fill()).message).toContain("无需重复");
    expect(exact).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".label-item-v2-container")).toHaveLength(10);
  });

  it("protects pending input, same-name ordinary tags, other topics and the ten-slot cap", async () => {
    const clicked = recommend(topic);
    const input = find<HTMLInputElement>(".tag-input-wrp input");
    input.value = "正在编辑";
    expect((await fill()).message).toContain("待处理");
    expect(input.value).toBe("正在编辑");
    input.value = "";
    chip(topic, false);
    expect((await fill()).message).toContain("同名普通标签");
    chip("原话题");
    expect((await fill()).message).toContain("保留已有话题");
    find(".tag-pre-wrp").replaceChildren();
    for (let i = 0; i < 10; i++) chip("标签" + i, false);
    expect((await fill()).message).toContain("已占满 10");
    expect(clicked).not.toHaveBeenCalled();
  });

  it("requires a confirmed chip and skips unsafe recommendations", async () => {
    const clicked = recommend(topic);
    expect((await fill()).message).toContain("未能验证");
    expect(clicked).toHaveBeenCalledOnce();
    for (const name of ["禁用", "立即投稿", "观察大赛", topic]) {
      const spy = recommend(name, name === "禁用" ? "aria-disabled=true" : "");
      expect((await fill(name)).status).toBe("warning");
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it.each(["radio", "immediate", "missing", "different", "consent", "submit", "no chip"])(
    "confirms only an ordinary exact result and verifies the chip (%s)", async mode => {
      const s = search([topic, topic + "大赛"]);
      if (mode === "submit") {
        const form = document.createElement("form");
        s.dialog.append(form);
        form.append(s.ok);
      }
      if (mode === "no chip") s.confirmed.mockImplementation(() => s.dialog.remove());
      s.selected.mockImplementation(name => {
        s.ok.disabled = false;
        if (mode === "immediate") { s.dialog.remove(); chip(name); }
        if (mode === "consent") s.dialog.append("同意协议并报名");
        if (mode === "missing") find(".check-radio-v2-box-checked").classList.remove("check-radio-v2-box-checked");
        if (mode === "different") find(".dialog-item:last-child .check-radio-v2-box").classList.add("check-radio-v2-box-checked");
      });
      const result = await fill();
      expect(s.selected.mock.calls).toEqual([[topic]]);
      expect(s.confirmed).toHaveBeenCalledTimes(["radio", "no chip"].includes(mode) ? 1 : 0);
      expect(result.status).toBe(["radio", "immediate"].includes(mode) ? "success" : "warning");
      expect(s.dialog.isConnected).toBe(false);
    });

  it.each(["stale", "partial", "duplicate", "activity", "keyword", "chip", "radio", "terms", "checkbox"])(
    "cancels safely on %s", async mode => {
      const s = search(mode === "partial" ? [near] : mode === "duplicate" ? [topic, topic] : undefined);
      if (mode === "stale") s.keyword.mockImplementation(() => {});
      else s.keyword.mockImplementation(() => {
        s.render();
        if (mode === "activity") find(".dialog-item:last-child").insertAdjacentHTML("beforeend", '<i class="topic-activity-icon"></i>');
        if (mode === "keyword") s.box.value = "手动输入";
        if (mode === "chip") chip("用户选择");
        if (mode === "radio") find(".check-radio-v2-box").classList.add("check-radio-v2-box-checked");
        if (mode === "terms") find(".bcc-popover").append("授权报名");
        if (mode === "checkbox") s.dialog.insertAdjacentHTML("beforeend", '<input type="checkbox" checked>');
      });
      expect((await fill()).status).toBe("warning");
      expect(s.keyword).toHaveBeenCalledTimes(["stale", "partial"].includes(mode) ? 2 : 1);
      expect(s.selected).not.toHaveBeenCalled();
      expect(s.confirmed).not.toHaveBeenCalled();
      expect(s.cancelled).toHaveBeenCalledOnce();
    });

  it.each(["请完成安全验证", "操作过于频繁", "请先登录", "请求失败 (-352)", "HTTP 429", "暂无相关话题", "-412"])(
    "does not retry after %s", async warning => {
      const s = search();
      s.keyword.mockImplementation(() => {
        if (warning === "-412") document.body.insertAdjacentHTML("beforeend", '<p role="alert">-412</p>');
        else s.dialog.append(warning);
      });
      expect((await fill()).status).toBe("warning");
      expect(s.keyword).toHaveBeenCalledOnce();
      expect(s.selected).not.toHaveBeenCalled();
    });

  it.each(["slow", "late", "retry", "edited"])("retries only a timed-out keyword (%s)", async mode => {
    vi.useFakeTimers();
    setDomEngineFastMode(false);
    const s = search();
    s.keyword.mockImplementationOnce(() => {
      if (mode === "slow" || mode === "late") setTimeout(s.render, mode === "slow" ? 8_000 : 10_200);
      if (mode === "edited") setTimeout(() => { s.box.value = "手动输入"; }, 10_200);
    });
    const pending = fill();
    await vi.advanceTimersByTimeAsync(10_500);
    expect(s.keyword).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_500);
    const result = await pending;
    expect(result.status).toBe(mode === "edited" ? "warning" : "success");
    if (mode === "retry") expect(result.message).toContain("重试 1 次");
    expect(s.keyword).toHaveBeenCalledTimes(mode === "retry" ? 2 : 1);
    expect(s.selected).toHaveBeenCalledTimes(mode === "edited" ? 0 : 1);
    expect(s.confirmed).toHaveBeenCalledTimes(mode === "edited" ? 0 : 1);
  });

  it("never touches an existing dialog or opens two dialogs", async () => {
    const s = search();
    document.body.append(s.dialog);
    expect((await fill()).message).toContain("已有弹窗");
    expect(s.cancelled).not.toHaveBeenCalled();
    s.dialog.remove();
    const pending = fill();
    expect((await fill()).message).toContain("正在进行");
    expect((await pending).status).toBe("success");
    expect(s.opened).toHaveBeenCalledOnce();
  });

  it("warns when the legacy activity button has no observable selection", async () => {
    document.body.innerHTML = '<div class="activity-list"><button>自然观察</button></div>';
    const result = await fill("自然观察");
    expect(result.status).toBe("warning");
  });

  it("handles empty input and legacy pages without a second click", async () => {
    document.body.innerHTML = `<div class="activity-list"><button>${near}</button><button>${topic}</button></div>`;
    const clicked = vi.fn();
    find("button:last-child").onclick = clicked;
    expect((await fill(" ")).status).toBe("skipped");
    expect((await fill()).message).toContain("旧版");
    expect((await fill()).message).toContain("未重复点击");
    find("button:last-child").setAttribute("aria-pressed", "true");
    expect((await fill()).message).toContain("无需重复");
    expect((await fill(near)).message).toContain("保留已有话题");
    expect(clicked).toHaveBeenCalledOnce();
  });
});
