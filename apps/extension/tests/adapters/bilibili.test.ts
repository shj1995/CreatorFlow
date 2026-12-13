import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bilibiliAdapter, prepareBilibiliChapters, prefillBilibiliMetadata, type BilibiliFillContext,
} from "../../src/content/adapters/bilibili";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";
import {
  createDummyImageAsset,
  createDummyVideoAsset,
  createFullFillOptions,
  createTestWork,
} from "../fixtures/mock-work";
import { mountBilibiliDom } from "../fixtures/platform-doms";

/**
 * Mounts a realistic 2026 live Bilibili creator studio DOM:
 * - Dual cover editor (`.cover-slot` -> `.cover-editor` with `#editor_4_3` + `#editor_16_9` + `.sync-checkbox`)
 * - `.creation-statement-container .bcc-select` (`内容无需标注` / `内容为转载` + `.auth-content`)
 * - Single-level `.video-human-type` partition dropdown
 * - `.tag-input-wrp` with stale auto-tags + topic-only tag rejection falling back to `.hot-tag-container .hot-tag-item`
 * - `.video-season .season-enter` collection dropdown
 * - Collapsible `更多设置` (`.title > .label` + `svg.pull`) hiding `.watermark.setting-content`, `允许二创`, `.fans-container`, and `.player-setting-wrp` (`编辑章节` -> same-origin iframe with `章节文本编辑器`)
 */
function mountBilibili2026LiveDom(doc: Document) {
  const state = {
    syncChecked: true,
    activeRatio: "4:3" as "4:3" | "16:9",
    cover4x3File: "" as string,
    cover16x9File: "" as string,
    coverSaved: false,
    statementOption: "内容无需标注",
    selfMadeNoReprint: false,
    reprintSource: "",
    partition: "影视",
    tags: ["数学", "初中"],
    topicOnlyTags: new Set(["七年级数学"]),
    collection: "",
    moreExpanded: false,
    watermarkEnabled: true,
    remixEnabled: true,
    savedChaptersText: "",
    savedChaptersCount: 0,
    publishClicks: 0,
  };

  doc.body.innerHTML = `
    <div id="bili-2026-app">
      <!-- Dual Cover -->
      <div class="cover-main">
        <div class="cover-slot">
          <div class="cover-empty-pill">添加封面</div>
        </div>
      </div>

      <!-- Title -->
      <div class="video-title">
        <input class="input-val" maxlength="80" placeholder="请输入稿件标题" />
      </div>

      <!-- 创作声明 -->
      <div class="creation-statement-container">
        <div class="statement-content">
          <div class="bcc-select">
            <div class="bcc-select-input-wrap">
              <input type="text" readonly class="bcc-select-input-inner" value="内容无需标注" />
            </div>
            <div class="bcc-select-list-wrap" style="display: none;">
              <ul class="bcc-select-option-list">
                <li class="bcc-option selected"><span>内容无需标注</span></li>
                <li class="bcc-option"><span>含AI生成内容</span></li>
                <li class="bcc-option"><span>内容为转载</span></li>
                <div class="auth-content">
                  <span class="option-text">内容为自制：未经作者允许，禁止转载</span>
                </div>
              </ul>
            </div>
          </div>
          <div class="reprint-source-slot"></div>
        </div>
      </div>

      <!-- Single-level Partition -->
      <div class="video-human-type">
        <div class="select-controller">影视</div>
        <div class="drop-list-v2-container human-type-list" style="display: none;">
          <div class="drop-list-v2-item"><span class="item-cont-main">影视</span></div>
          <div class="drop-list-v2-item"><span class="item-cont-main">知识</span></div>
          <div class="drop-list-v2-item"><span class="item-cont-main">科技</span></div>
        </div>
      </div>

      <!-- Tags + Hot Recommended Tags -->
      <div class="tag-input-wrp">
        <div class="tag-pre-wrp"></div>
        <div class="input-instance">
          <input type="text" class="input-val" placeholder="按回车键Enter创建标签" />
        </div>
      </div>
      <div class="hot-tag-container">
        <div class="hot-tag-item"><span>七年级数学</span></div>
        <div class="hot-tag-item"><span>初中数学</span></div>
      </div>

      <!-- Description -->
      <div class="desc-text">
        <div editor_id="desc_at_editor">
          <div class="ql-editor" contenteditable="true" data-placeholder="填写更全面的相关信息"></div>
        </div>
      </div>

      <!-- Collection -->
      <div class="video-season">
        <div class="season-enter">请选择合集</div>
        <div class="season-list season-dropdown" style="display: none;">
          <div class="season-item"><span class="season-item-title">七年级地理</span></div>
          <div class="season-item"><span class="season-item-title">七年级历史</span></div>
        </div>
      </div>

      <!-- Collapsible 更多设置 -->
      <div class="more-setting">
        <div class="title">
          <span class="label">更多设置<svg class="icon pull"></svg></span>
        </div>
        <div class="more-body" style="display: none;">
          <div class="watermark setting-content">
            <label class="bcc-checkbox bcc-checkbox-checked">
              <span class="bcc-checkbox-label">开启</span>
            </label>
          </div>
          <div class="remix-setting">
            <label class="bcc-checkbox bcc-checkbox-checked">
              <span class="bcc-checkbox-label">允许二创</span>
            </label>
          </div>
          <div class="player-setting-wrp">
            <span class="setting-label-title">章节管理</span>
            <button type="button" class="bcc-button">编辑章节</button>
            <div class="desc-text"><span class="desc-text-text"></span></div>
          </div>
          <div class="fans-container">
            <div editor_id="dynamic_at_editor">
              <div class="ql-editor" contenteditable="true"></div>
            </div>
          </div>
        </div>
      </div>

      <button type="button" id="bili-submit-2026">立即投稿</button>
    </div>
  `;

  doc.getElementById("bili-submit-2026")!.addEventListener("click", () => {
    state.publishClicks++;
  });

  // 1. Cover modal wiring
  const coverSlot = doc.querySelector<HTMLElement>(".cover-slot")!;
  const openCoverModal = () => {
    if (doc.querySelector(".cover-editor")) return;
    const modal = doc.createElement("div");
    modal.className = "cover-editor bcc-dialog__wrap";
    modal.innerHTML = `
      <div class="cover-editor-panel-canvas">
        <div class="active">
          <div class="cover-editor-panel-canvas-title">首页推荐封面（4:3）</div>
          <label class="sync-checkbox bcc-checkbox ${state.syncChecked ? "bcc-checkbox-checked" : ""}">双比例同步改动</label>
          <div id="editor_4_3" class="cover-editor-panel-canvas-image editor_4_3"></div>
        </div>
        <div class="inactive">
          <div class="cover-editor-panel-canvas-title">个人空间封面（16:9）</div>
          <div id="editor_16_9" class="cover-editor-panel-canvas-image editor_16_9"></div>
        </div>
      </div>
      <div class="cover-upload">
        <input type="file" accept="image/png, image/jpeg" />
      </div>
      <div class="cover-editor-button">
        <div class="button">取消</div>
        <div class="button submit">完成</div>
      </div>
    `;
    doc.body.appendChild(modal);

    const syncCb = modal.querySelector<HTMLElement>(".sync-checkbox")!;
    syncCb.addEventListener("click", () => {
      state.syncChecked = !state.syncChecked;
      syncCb.classList.toggle("bcc-checkbox-checked", state.syncChecked);
    });

    const box43 = modal.querySelector<HTMLElement>("#editor_4_3")!;
    const box169 = modal.querySelector<HTMLElement>("#editor_16_9")!;
    box43.addEventListener("click", () => {
      state.activeRatio = "4:3";
      box43.parentElement!.className = "active";
      box169.parentElement!.className = "inactive";
    });
    box169.addEventListener("click", () => {
      state.activeRatio = "16:9";
      box43.parentElement!.className = "inactive";
      box169.parentElement!.className = "active";
    });

    const fi = modal.querySelector<HTMLInputElement>('input[type="file"]')!;
    fi.addEventListener("change", () => {
      const name = fi.files?.[0]?.name ?? "";
      if (state.syncChecked) {
        state.cover4x3File = name;
        state.cover16x9File = name;
      } else if (state.activeRatio === "4:3") {
        state.cover4x3File = name;
      } else {
        state.cover16x9File = name;
      }
    });

    modal.querySelector<HTMLElement>(".button.submit")!.addEventListener("click", () => {
      state.coverSaved = true;
      modal.remove();
      coverSlot.innerHTML = `<div class="cover-img"><span class="edit-text">封面设置</span></div>`;
      coverSlot.querySelector<HTMLElement>(".edit-text")!.addEventListener("click", openCoverModal);
    });
  };
  coverSlot.querySelector<HTMLElement>(".cover-empty-pill")!.addEventListener("click", openCoverModal);

  // 2. 创作声明 dropdown wiring
  const cs = doc.querySelector<HTMLElement>(".creation-statement-container")!;
  const csWrap = cs.querySelector<HTMLElement>(".bcc-select-input-wrap")!;
  const csList = cs.querySelector<HTMLElement>(".bcc-select-list-wrap")!;
  const csInput = cs.querySelector<HTMLInputElement>("input.bcc-select-input-inner")!;
  const authContent = cs.querySelector<HTMLElement>(".auth-content")!;
  const reprintSlot = cs.querySelector<HTMLElement>(".reprint-source-slot")!;

  const syncStatementUi = () => {
    csInput.value = state.selfMadeNoReprint
      ? "内容为自制：未经作者允许，禁止转载"
      : state.statementOption;
    cs.querySelectorAll<HTMLElement>(".bcc-option").forEach((li) => {
      li.classList.toggle("selected", (li.textContent || "").trim() === state.statementOption);
    });
    const span = authContent.querySelector<HTMLElement>(".option-text")!;
    span.classList.toggle("option-text-selected", state.selfMadeNoReprint);
    if (state.statementOption === "内容为转载") {
      if (!reprintSlot.querySelector("input")) {
        reprintSlot.innerHTML = `<input class="input-val" placeholder="转载视频请注明来源、时间、地点" />`;
        reprintSlot.querySelector<HTMLInputElement>("input")!.addEventListener("input", (e) => {
          state.reprintSource = (e.target as HTMLInputElement).value;
        });
      }
    } else {
      reprintSlot.innerHTML = "";
      state.reprintSource = "";
    }
  };

  csWrap.addEventListener("click", () => {
    csList.style.display = csList.style.display === "none" ? "block" : "none";
  });
  authContent.addEventListener("click", () => {
    state.selfMadeNoReprint = !state.selfMadeNoReprint;
    syncStatementUi();
  });
  cs.querySelectorAll<HTMLElement>(".bcc-option").forEach((li) => {
    li.addEventListener("click", () => {
      const text = (li.textContent || "").trim();
      // Mirror live Bilibili rule: 内容为转载 is ignored while 内容为自制 is checked
      if (text === "内容为转载" && state.selfMadeNoReprint) return;
      state.statementOption = text;
      csList.style.display = "none";
      syncStatementUi();
    });
  });

  // 3. Single-level Partition wiring
  const partTrigger = doc.querySelector<HTMLElement>(".video-human-type .select-controller")!;
  const partList = doc.querySelector<HTMLElement>(".human-type-list")!;
  partTrigger.addEventListener("click", () => {
    partList.style.display = partList.style.display === "none" ? "block" : "none";
  });
  partList.querySelectorAll<HTMLElement>(".drop-list-v2-item").forEach((item) => {
    item.addEventListener("click", () => {
      state.partition = (item.textContent || "").trim();
      partTrigger.textContent = state.partition;
      partList.style.display = "none";
    });
  });

  // 4. Tags wiring (with stale chips + topic-only rejection + hot-tag click fallback)
  const tagPre = doc.querySelector<HTMLElement>(".tag-pre-wrp")!;
  const tagInput = doc.querySelector<HTMLInputElement>(".tag-input-wrp input.input-val")!;
  const renderTags = () => {
    tagPre.innerHTML = "";
    for (const t of state.tags) {
      const chip = doc.createElement("div");
      chip.className = "label-item-v2-container";
      chip.innerHTML = `<p class="label-item-v2-content">${t}</p><svg class="close"></svg>`;
      chip.querySelector(".close")!.addEventListener("click", () => {
        state.tags = state.tags.filter((x) => x !== t);
        renderTags();
      });
      tagPre.appendChild(chip);
    }
  };
  renderTags();

  tagInput.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    const val = tagInput.value.trim();
    tagInput.value = "";
    if (!val || state.tags.includes(val) || state.tags.length >= 10) return;
    if (state.topicOnlyTags.has(val)) return; // Rejected like live Bilibili "话题专用"
    state.tags.push(val);
    renderTags();
  });

  doc.querySelectorAll<HTMLElement>(".hot-tag-container .hot-tag-item").forEach((item) => {
    item.addEventListener("click", () => {
      const val = (item.textContent || "").trim();
      if (val && !state.tags.includes(val) && state.tags.length < 10) {
        state.tags.push(val);
        renderTags();
      }
    });
  });

  // 5. Collection wiring
  const seasonEnter = doc.querySelector<HTMLElement>(".video-season .season-enter")!;
  const seasonList = doc.querySelector<HTMLElement>(".season-list.season-dropdown")!;
  seasonEnter.addEventListener("click", () => {
    seasonList.style.display = seasonList.style.display === "none" ? "block" : "none";
  });
  seasonList.querySelectorAll<HTMLElement>(".season-item").forEach((item) => {
    item.addEventListener("click", () => {
      state.collection = (item.textContent || "").trim();
      seasonEnter.textContent = state.collection;
      seasonList.style.display = "none";
    });
  });

  // 6. Collapsible 更多设置 wiring
  const moreLabel = doc.querySelector<HTMLElement>(".more-setting .title > .label")!;
  const moreBody = doc.querySelector<HTMLElement>(".more-body")!;
  moreLabel.addEventListener("click", () => {
    state.moreExpanded = !state.moreExpanded;
    moreBody.style.display = state.moreExpanded ? "block" : "none";
    const svg = moreLabel.querySelector("svg")!;
    svg.setAttribute("class", state.moreExpanded ? "icon drop" : "icon pull");
  });

  // Watermark (INVERTED: checked = watermark ON)
  const wmLabel = doc.querySelector<HTMLElement>(".watermark.setting-content label.bcc-checkbox")!;
  wmLabel.addEventListener("click", () => {
    state.watermarkEnabled = !state.watermarkEnabled;
    wmLabel.classList.toggle("bcc-checkbox-checked", state.watermarkEnabled);
  });

  // Remix (`允许二创`)
  const remixLabel = doc.querySelector<HTMLElement>(".remix-setting label.bcc-checkbox")!;
  remixLabel.addEventListener("click", () => {
    state.remixEnabled = !state.remixEnabled;
    remixLabel.classList.toggle("bcc-checkbox-checked", state.remixEnabled);
  });

  // 7. Chapters modal with same-origin iframe (`章节文本编辑器`)
  const chapterBtn = doc.querySelector<HTMLButtonElement>(".player-setting-wrp button")!;
  const chapterBadge = doc.querySelector<HTMLElement>(".player-setting-wrp .desc-text-text")!;
  chapterBtn.addEventListener("click", () => {
    if (doc.querySelector("iframe.iframe-wrp")) return;
    const modalWrap = doc.createElement("div");
    modalWrap.className = "bcc-dialog__body";
    modalWrap.innerHTML = `
      <div class="chapter-setting-close">×</div>
      <div class="modal-content">
        <iframe class="iframe-wrp" data-src="//www.bilibili.com/web/player/index.html?source_type=editor&scene=chapter"></iframe>
      </div>
    `;
    doc.body.appendChild(modalWrap);
    modalWrap.querySelector<HTMLElement>(".chapter-setting-close")!.addEventListener("click", () => {
      modalWrap.remove();
    });

    const iframe = modalWrap.querySelector<HTMLIFrameElement>("iframe.iframe-wrp")!;
    const iDoc = iframe.contentDocument!;
    let pendingText = state.savedChaptersText;
    let pendingCount = state.savedChaptersCount;

    iDoc.body.innerHTML = `
      <div class="chapter-manager-list">
        <div class="chapter-manager-chapter-count">章节数：${pendingCount}</div>
        <div class="chapter-manager-text-editor-btn">章节文本编辑器</div>
        <div class="text-modal-slot"></div>
        <button class="chapter-manager-save-btn" disabled>保存</button>
      </div>
    `;

    const countEl = iDoc.querySelector<HTMLElement>(".chapter-manager-chapter-count")!;
    const textSlot = iDoc.querySelector<HTMLElement>(".text-modal-slot")!;
    const saveBtn = iDoc.querySelector<HTMLButtonElement>(".chapter-manager-save-btn")!;

    iDoc.querySelector<HTMLElement>(".chapter-manager-text-editor-btn")!.addEventListener("click", () => {
      textSlot.innerHTML = `
        <div class="modal-content">
          <textarea class="text-area"></textarea>
          <div class="error-message"></div>
          <button class="close-button">×</button>
          <button class="save-button">转换成章节列表</button>
        </div>
      `;
      const ta = textSlot.querySelector<HTMLTextAreaElement>("textarea.text-area")!;
      ta.value = pendingText;
      textSlot.querySelector<HTMLButtonElement>("button.save-button")!.addEventListener("click", () => {
        const lines = ta.value
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        const err = textSlot.querySelector<HTMLElement>(".error-message")!;
        if (lines.length < 2 || lines.length > 10) {
          err.textContent = "请保证章节数量在2-10个之间";
          return;
        }
        if (lines.some((l) => l.replace(/^\d{2}:\d{2}(?::\d{2})?\s+/, "").length > 16)) {
          err.textContent = "请保证章节名称字数不超过16字";
          return;
        }
        pendingText = lines.join("\n");
        pendingCount = lines.length;
        countEl.textContent = `章节数：${pendingCount}`;
        textSlot.innerHTML = "";
        saveBtn.disabled = pendingText === state.savedChaptersText;
      });
    });

    saveBtn.addEventListener("click", () => {
      if (saveBtn.disabled) return;
      state.savedChaptersText = pendingText;
      state.savedChaptersCount = pendingCount;
      chapterBadge.textContent = "已配置章节";
      modalWrap.remove();
    });
  });

  return {
    state,
    getTitle: () => doc.querySelector<HTMLInputElement>(".video-title input.input-val")!.value,
    getDesc: () => doc.querySelector<HTMLElement>(".desc-text .ql-editor")!.textContent ?? "",
    getDynamic: () =>
      doc.querySelector<HTMLElement>('.fans-container [editor_id="dynamic_at_editor"] .ql-editor')!
        .textContent ?? "",
  };
}

describe("bilibiliAdapter", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  function uploadForm() {
    const live = mountBilibili2026LiveDom(document);
    const work = createTestWork();
    work.platforms.bilibili = {
      creationStatement: "ai_generated", copyright: "original", allowReprint: false, category: [],
    };
    const ctx: BilibiliFillContext = {
      work, doc: document, bilibiliEdits: new Set(),
      options: createFullFillOptions({
        uploadCover: false, fillSchedule: false, fillChapters: false, fillExtra: false,
      }),
    };
    const title = document.querySelector<HTMLInputElement>(".video-title input")!;
    const desc = document.querySelector<HTMLElement>(".desc-text .ql-editor")!;
    const tagInput = document.querySelector<HTMLInputElement>(".tag-input-wrp input")!;
    return { live, ctx, work, title, desc, tagInput };
  }

  it.each(["late", "stuck", "disabled", "publish"])(
    "waits for a stable cover action after the topic and never repeats a save (%s)", async mode => {
      vi.useFakeTimers();
      setDomEngineFastMode(false);
      try {
        const { live, ctx, work } = uploadForm();
        ctx.options.uploadCover = ctx.options.fillExtra = true;
        ctx.options.fillOriginal = false;
        work.platforms.bilibili.activityTag = "自然观察";
        ctx.fourByThreeCoverAsset = createDummyImageAsset("4x3.jpg");
        ctx.landscapeCoverAsset = createDummyImageAsset("16x9.jpg");
        document.body.insertAdjacentHTML("beforeend", '<div class="activity-list"><button>自然观察</button></div>');
        const topicButton = document.querySelector(".activity-list button")!;
        const topicClick = vi.fn(() => topicButton.setAttribute("aria-selected", "true"));
        topicButton.addEventListener("click", topicClick);
        const saves = vi.fn();
        document.querySelector(".cover-empty-pill")!.addEventListener("click", () => {
          const modal = document.querySelector<HTMLElement>(".cover-editor")!;
          const button = modal.querySelector<HTMLElement>(".button.submit")!;
          if (mode === "publish") button.textContent = "立即投稿";
          button.setAttribute("aria-disabled", "true");
          if (mode !== "disabled") setTimeout(() => button.removeAttribute("aria-disabled"), 3100);
          button.addEventListener("click", e => {
            e.stopImmediatePropagation();
            saves(button.getAttribute("aria-disabled"));
            if (mode === "late") setTimeout(() => modal.remove(), 8500);
          }, true);
        });
        const pending = bilibiliAdapter.fill(ctx);
        await vi.advanceTimersByTimeAsync(35_000);
        const report = await pending;
        expect(topicClick).toHaveBeenCalledOnce();
        expect(report.steps.find(s => s.step === "topic")?.status).toBe("success");
        expect(report.steps.at(-1)).toMatchObject({ step: "cover", status: mode === "late" ? "success" : "warning" });
        expect(saves.mock.calls).toEqual(mode === "disabled" || mode === "publish" ? [] : [[null]]);
        expect(live.state.publishClicks).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

  it("overlaps only metadata with upload, then verifies once and applies the AI statement", async () => {
    const { live, ctx, work, title, desc, tagInput } = uploadForm();
    title.value = "demo";
    const writes = vi.fn();
    title.addEventListener("input", writes);
    desc.addEventListener("input", writes);
    tagInput.addEventListener("keydown", writes);
    await prefillBilibiliMetadata(ctx, new AbortController().signal);
    expect(live.getTitle()).toBe(work.common.title);
    expect(live.getDesc()).toBe(work.common.description);
    expect(live.state.tags).toEqual(expect.arrayContaining(work.common.tags));
    expect(live.state.statementOption).toBe("内容无需标注");
    expect(live.state.coverSaved).toBe(false);
    writes.mockClear();
    const report = await bilibiliAdapter.fill(ctx);
    expect(writes).not.toHaveBeenCalled();
    expect(report.steps.find(s => s.step === "copyright")?.status).toBe("success");
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.selfMadeNoReprint).toBe(true);
    expect(live.state.tags).toEqual(work.common.tags);
    expect(live.state.publishClicks).toBe(0);
  });

  it("repairs a filename reset but keeps edited text and a manually deleted tag", async () => {
    const { live, ctx, work, title, desc } = uploadForm();
    await prefillBilibiliMetadata(ctx, new AbortController().signal);
    title.value = "demo.mp4";
    desc.textContent = "上传时改的简介";
    ctx.bilibiliEdits!.add("tags");
    const last = Array.from(document.querySelectorAll(".tag-pre-wrp .close")).pop()!;
    last.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.getTitle()).toBe(work.common.title);
    expect(live.getDesc()).toBe("上传时改的简介");
    expect(live.state.tags).not.toContain(work.common.tags.at(-1));
    expect(report.steps.find(s => s.step === "description")?.status).toBe("warning");
    expect(report.steps.find(s => s.step === "tags")?.status).toBe("warning");
  });

  it("cancels before Enter, obeys disabled fields and custom selectors, and leaves manual input intact", async () => {
    const { live, ctx, tagInput } = uploadForm();
    ctx.options.fillTitle = false;
    ctx.customSelectors = { description: ".custom-editor" };
    const ctrl = new AbortController();
    const pending = prefillBilibiliMetadata(ctx, ctrl.signal);
    expect(tagInput.value).not.toBe("");
    tagInput.value = "手写";
    ctrl.abort();
    await pending;
    expect(live.state.tags).toEqual(["数学", "初中"]);
    expect(tagInput.value).toBe("手写");
    expect(live.getDesc()).toBe("");
    expect(live.getTitle()).toBe("");
    expect(live.state.publishClicks).toBe(0);
  });

  it.each(["reset", "twice", "late", "typed", "accepted", "manual"])(
    "handles tag field changes before and after Enter in a queue fill (%s)", async mode => {
      const { ctx, work, live, tagInput } = uploadForm();
      if (mode !== "manual") delete ctx.bilibiliEdits;
      const tag = "植物";
      work.common.tags = ["数学", "初中", tag, "多模态"];
      const keys: string[] = [];
      let writes = 0;
      tagInput.addEventListener("input", () => {
        if (tagInput.value !== tag) return;
        writes++;
        if (mode === "late" || (writes > 1 && mode !== "twice")) return;
        tagInput.value = "";
        if (mode === "manual") ctx.bilibiliEdits!.add("tags");
        if (mode === "typed") setTimeout(() => { tagInput.value = "手动输入"; }, 18);
        if (mode === "accepted") setTimeout(() => {
          tagInput.value = tag;
          tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        }, 18);
      });
      tagInput.addEventListener("keydown", () => keys.push(tagInput.value), true);
      if (mode === "late") tagInput.addEventListener("keydown", () => {
        if (keys.length !== 1) return;
        tagInput.value = tag;
        setTimeout(() => { tagInput.value = ""; }, 24);
      });
      const report = await bilibiliAdapter.fill(ctx);
      const step = report.steps.find(s => s.step === "tags")!;
      const ok = ["reset", "late", "accepted"].includes(mode);
      expect(step.status).toBe(ok ? "success" : "warning");
      expect(writes).toBe(["reset", "twice"].includes(mode) ? 2 : 1);
      expect(keys).toEqual(ok ? [tag, "多模态"] : []);
      expect(live.state.tags).toEqual(ok ? work.common.tags : ["数学", "初中"]);
      if (mode === "typed") expect(tagInput.value).toBe("手动输入");
      if (mode === "twice") expect(step.message).toContain("缺少：植物、多模态");
      if (mode === "reset") expect(step.message).toContain("补写一次");
      expect(live.state.publishClicks).toBe(0);
    });

  it("reserves a topic slot, does not toggle an existing topic, and adds no-reprint beside AI once", async () => {
    const { live, ctx, work } = uploadForm();
    ctx.options.fillExtra = true;
    work.platforms.bilibili.activityTag = "自然观察";
    work.common.tags = Array.from({ length: 10 }, (_, i) => "标签" + i);
    document.body.insertAdjacentHTML("beforeend",
      '<div class="tag-topic-list"><div class="hot-tag-item"><span>自然观察</span></div></div>');
    const select = vi.fn(() => document.querySelector(".tag-pre-wrp")!.insertAdjacentHTML("beforeend",
      '<div class="label-item-v2-container"><i class="topic-icon"></i><p class="label-item-v2-content">自然观察</p><button class="close"></button></div>'));
    document.querySelector(".tag-topic-list .hot-tag-item")!.addEventListener("click", select);
    const first = await bilibiliAdapter.fill(ctx);
    expect(first.steps.find(s => s.step === "topic")?.status).toBe("success");
    expect(first.steps.find(s => s.step === "tags")?.message).toContain("标签9");
    expect(live.state.tags).toEqual(work.common.tags.slice(0, 9));
    const remove = vi.fn();
    document.querySelector(".topic-icon")!.parentElement!.querySelector(".close")!.addEventListener("click", remove);
    const again = await bilibiliAdapter.fill(ctx);
    expect(again.steps.find(s => s.step === "topic")?.status).toBe("success");
    expect(select).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.selfMadeNoReprint).toBe(true);
    expect(again.steps.find(s => s.step === "reprintRights")?.status).toBe("success");
    expect(live.state.publishClicks).toBe(0);
  });

  it("preserves a manual AI choice when unspecified, and switches only on explicit none", async () => {
    const { live, ctx, work } = uploadForm();
    await bilibiliAdapter.fill(ctx);
    work.platforms.bilibili.creationStatement = null;
    ctx.options.fillExtra = true;
    const kept = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.selfMadeNoReprint).toBe(true);
    expect(kept.steps.find(s => s.step === "reprintRights")?.status).toBe("success");
    work.platforms.bilibili.creationStatement = "none";
    await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("内容无需标注");
    expect(live.state.selfMadeNoReprint).toBe(true);
  });

  it.each(["disabled", "readOnly"] as const)("reports unconfirmed tags on a %s input", async prop => {
    const { ctx, tagInput, work } = uploadForm();
    work.common.tags = ["自然观察"];
    const locked = tagInput.cloneNode(true) as HTMLInputElement;
    locked[prop] = true;
    tagInput.replaceWith(locked);
    const report = await bilibiliAdapter.fill(ctx);
    expect(document.querySelector(".tag-pre-wrp")?.textContent).not.toContain("自然观察");
    expect(report.steps.find(s => s.step === "tags")?.status).toBe("warning");
  });

  it.each([false, true])("sets AI and the no-reprint declaration together (allowReprint=%s)", async (allowReprint) => {
    const { live, ctx, work } = uploadForm();
    ctx.options.fillExtra = true;
    work.platforms.bilibili.allowReprint = allowReprint;
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.selfMadeNoReprint).toBe(!allowReprint);
    expect(report.steps.find(s => s.step === "copyright")?.status).toBe("success");
    expect(report.steps.find(s => s.step === "reprintRights")).toMatchObject({
      status: "success", message: expect.stringContaining(allowReprint ? "允许转载" : "禁止转载"),
    });
    expect(live.state.publishClicks).toBe(0);
  });

  it("keeps an existing no-reprint declaration while selecting AI", async () => {
    const { live, ctx } = uploadForm();
    ctx.options.fillExtra = true;
    document.querySelector<HTMLElement>(".creation-statement-container .auth-content")!.click();
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.selfMadeNoReprint).toBe(true);
    expect(report.steps.find(s => s.step === "copyright")?.status).toBe("success");
    expect(report.steps.find(s => s.step === "reprintRights")?.status).toBe("success");
  });

  it("warns instead of claiming both when the no-reprint click resets the statement", async () => {
    const { live, ctx } = uploadForm();
    ctx.options.fillExtra = true;
    document.querySelector<HTMLElement>(".creation-statement-container .auth-content")!
      .addEventListener("click", () => {
        document.querySelector<HTMLElement>(".creation-statement-container .bcc-option")!.click();
      });
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("内容无需标注");
    expect(report.steps.find(s => s.step === "copyright")).toMatchObject({
      status: "warning", message: expect.stringContaining("含AI生成内容"),
    });
  });

  it("reports unconfirmed rights when the page has no no-reprint control at all", async () => {
    const { live, ctx } = uploadForm();
    ctx.options.fillExtra = true;
    document.querySelector(".creation-statement-container .auth-content")!.remove();
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(report.steps.find(s => s.step === "reprintRights")).toMatchObject({
      status: "warning", message: expect.stringContaining("禁止转载"),
    });
  });

  it("uses a separate reprint checkbox only when the dropdown has no declaration", async () => {
    const { live, ctx, work } = uploadForm();
    ctx.options.fillExtra = true;
    document.querySelector(".creation-statement-container .auth-content")!.remove();
    document.body.insertAdjacentHTML("beforeend",
      '<label><input type="checkbox" id="independent-rights">未经作者授权 禁止转载</label>');
    const rights = document.querySelector<HTMLInputElement>("#independent-rights")!;
    await bilibiliAdapter.fill(ctx);
    expect(rights.checked).toBe(true);
    work.platforms.bilibili.allowReprint = true;
    await bilibiliAdapter.fill(ctx);
    expect(rights.checked).toBe(false);
    expect(live.state.statementOption).toBe("含AI生成内容");
    expect(live.state.publishClicks).toBe(0);
  });

  it("never adds no-reprint to a reprinted work and keeps remix separate", async () => {
    const { live, ctx, work } = uploadForm();
    ctx.options.fillExtra = true;
    Object.assign(work.platforms.bilibili, {
      copyright: "reprint", creationStatement: undefined, allowReprint: false, allowRemix: true,
    });
    document.querySelector<HTMLElement>(".creation-statement-container .auth-content")!.click();
    const report = await bilibiliAdapter.fill(ctx);
    expect(live.state.statementOption).toBe("内容为转载");
    expect(live.state.selfMadeNoReprint).toBe(false);
    expect(report.steps.find(s => s.step === "reprintRights")?.status).toBe("skipped");
    expect(live.state.remixEnabled).toBe(true);
  });

  it.each([
    [{ allowReprint: false, allowRemix: true }, true, true],
    [{ allowReprint: true, allowRemix: false }, false, false],
    [{ allowReprint: false }, true, false],
    [{ allowReprint: true }, false, true],
  ])("sets no-reprint and remix independently (%o)", async (config, noReprint, remix) => {
    const { live, ctx, work } = uploadForm();
    ctx.options.fillExtra = true;
    work.platforms.bilibili = { ...work.platforms.bilibili, ...config };
    await bilibiliAdapter.fill(ctx);
    expect(live.state.selfMadeNoReprint).toBe(noReprint);
    expect(live.state.remixEnabled).toBe(remix);
  });

  it.each(["missing", "ignored", "conflict", "absent"])("reports %s declaration without false success or fallback", async (mode) => {
    const { live, ctx, work } = uploadForm();
    const ai = document.querySelectorAll(".creation-statement-container .bcc-option")[1];
    if (mode === "missing") ai.remove();
    if (mode === "ignored") ai.replaceWith(ai.cloneNode(true));
    if (mode === "conflict") work.platforms.bilibili.copyright = "reprint";
    if (mode === "absent") document.querySelector(".creation-statement-container")!.remove();
    const report = await bilibiliAdapter.fill(ctx);
    expect(report.steps.find(s => s.step === "copyright")?.status).toBe("warning");
    expect(live.state.statementOption).toBe("内容无需标注");
    // The no-reprint declaration is independent of the AI option, so it still applies when the page has it.
    expect(live.state.selfMadeNoReprint).toBe(mode === "missing" || mode === "ignored");
    expect(live.state.publishClicks).toBe(0);
  });

  it("fills all Bilibili fields end-to-end (cover crop modal, title, original, cascader category, tags, desc, chapters, dynamic, collection, interactions, schedule, small video) and NEVER clicks publish", async () => {
    const domState = mountBilibiliDom(document);
    const work = createTestWork();
    const progressSteps: string[] = [];

    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({ uploadVideoSmallOnly: true }),
      landscapeCoverAsset: createDummyImageAsset("bili-16x9.png"),
      videoAsset: createDummyVideoAsset("demo-small.mp4"),
      onStepProgress: (s) => progressSteps.push(s.step),
      doc: document,
    });

    expect(report.platform).toBe("bilibili");
    expect(report.errorCount).toBe(0);
    // The legacy activity list gives no selected state, so the topic stays a warning.
    expect(report.warningCount).toBe(1);
    expect(report.steps.find((s) => s.step === "topic")?.status).toBe("warning");
    expect(report.successCount).toBeGreaterThanOrEqual(11);
    expect(progressSteps).toEqual(report.steps.map((s) => s.step));

    // Verify DOM & React controlled state
    expect(domState.uploadedVideoName).toBe("demo-small.mp4");
    expect(domState.uploadedCoverName).toBe("bili-16x9.png");
    expect(domState.cropConfirmed).toBe(true);
    expect(domState.titleTracker.getReactState()).toBe(work.common.title);
    expect(domState.copyright).toBe("original");
    expect(domState.selectedCategory).toEqual(["科技", "软件应用"]);
    expect(domState.tags).toEqual(work.common.tags);
    expect(domState.getDescription()).toBe(work.common.description);
    expect(domState.getChapters()).toEqual(work.common.chapters);
    expect(domState.getDynamicText()).toBe(work.platforms.bilibili.dynamicText);
    expect(domState.selectedCollection).toBe("效率工具实战系列");
    expect(domState.toggles.noReprint).toBe(true);
    expect(domState.toggles.selfDeclaration).toBe(true);
    expect(domState.toggles.noWatermark).toBe(true);
    expect(domState.toggles.openSubtitle).toBe(true);
    expect(domState.selectedActivity).toBe("科技猎手计划");
    expect(domState.scheduleEnabled).toBe(true);
    expect(domState.getScheduleValue()).toBe("2026-12-05T18:30");

    // Human-in-the-loop safety invariant: NEVER click 立即投稿!
    expect(domState.publishClicks).toBe(0);
  });

  it("handles reprint copyright mode and fills 转载来源 input", async () => {
    const domState = mountBilibiliDom(document);
    const work = createTestWork({
      platforms: {
        ...createTestWork().platforms,
        bilibili: {
          ...createTestWork().platforms.bilibili,
          copyright: "reprint",
          reprintSource: "https://example.com/original-source-video",
        },
      },
    });

    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    expect(domState.copyright).toBe("reprint");
    expect(domState.getReprintSource()).toBe("https://example.com/original-source-video");
    const copyrightStep = report.steps.find((s) => s.step === "copyright");
    expect(copyrightStep?.status).toBe("success");
    expect(domState.publishClicks).toBe(0);
  });

  it("gracefully degrades on partial DOM / locked chapters without aborting remaining steps, returning copyable timeline text", async () => {
    const domState = mountBilibiliDom(document, {
      chaptersUnlocked: false,
      partialDom: true,
    });
    const work = createTestWork();

    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions(),
      landscapeCoverAsset: createDummyImageAsset("bili-cover.png"),
      doc: document,
    });

    // Core steps still succeeded despite missing partition/chapters/dynamic/collection/schedule
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBeGreaterThan(0);
    expect(domState.titleTracker.getReactState()).toBe(work.common.title);
    expect(domState.tags).toEqual(work.common.tags);
    expect(domState.getDescription()).toBe(work.common.description);
    expect(domState.uploadedCoverName).toBe("bili-cover.png");
    expect(domState.cropConfirmed).toBe(true);

    // Chapters warning must include copyable timeline text
    const chapterStep = report.steps.find((s) => s.step === "chapters");
    expect(chapterStep?.status).toBe("warning");
    expect(chapterStep?.message).toContain("00:00 痛点分析与开场");
    expect(chapterStep?.message).toContain("01:25 五大平台一键填充演示");
    expect(domState.publishClicks).toBe(0);
  });

  it("supports customSelectors override when platform updates DOM structure", async () => {
    document.body.innerHTML = `
      <input id="bili-new-title" />
      <div id="bili-new-desc" contenteditable="true"></div>
      <button type="button" id="bili-submit">立即投稿</button>
    `;
    const publishSpy = vi.fn();
    document.getElementById("bili-submit")!.addEventListener("click", publishSpy);

    const work = createTestWork();
    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillTags: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      customSelectors: {
        title: "#bili-new-title",
        description: "#bili-new-desc",
      },
      doc: document,
    });

    expect(document.querySelector<HTMLInputElement>("#bili-new-title")!.value).toBe(
      work.common.title,
    );
    expect(document.querySelector<HTMLElement>("#bili-new-desc")!.textContent).toBe(
      work.common.description,
    );
    expect(report.steps.find((s) => s.step === "title")?.selectorUsed).toBe("#bili-new-title");
    expect(report.steps.find((s) => s.step === "description")?.selectorUsed).toBe("#bili-new-desc");
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it("fills live 2026 Bilibili UI end-to-end (4:3+16:9 dual cover, 创作声明, single-level partition, hot-tag fallback, 更多设置, chapters iframe, dynamic, collection, inverted watermark/remix)", async () => {
    const live = mountBilibili2026LiveDom(document);
    const baseWork = createTestWork();
    const work = createTestWork({
      common: {
        ...baseWork.common,
        tags: ["七年级数学", "初中数学", "有理数", "数轴"],
        chapters: Array.from({ length: 12 }, (_, idx) => ({
          time: `0${Math.floor((idx * 15) / 60)}:${String((idx * 15) % 60).padStart(2, "0")}`,
          title:
            idx === 0
              ? "超长章节标题测试一二三四五六七八九十零"
              : `章节第${idx + 1}节`,
        })),
      },
      platforms: {
        ...baseWork.platforms,
        bilibili: {
          ...baseWork.platforms.bilibili,
          copyright: "original",
          allowReprint: false,
          noWatermark: true,
          category: ["知识", "校园学习"],
          collection: "七年级历史",
          dynamicText: "新课上线！一起来学有理数！",
          enableChapters: true,
          activityTag: undefined,
        },
      },
    });

    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({ fillSchedule: false }),
      fourByThreeCoverAsset: createDummyImageAsset("cover-4x3.jpg"),
      landscapeCoverAsset: createDummyImageAsset("cover-16x9.jpg"),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);

    // 1. Dual cover: sync unchecked, 4:3 and 16:9 uploaded independently & saved
    expect(live.state.syncChecked).toBe(false);
    expect(live.state.cover4x3File).toBe("cover-4x3.jpg");
    expect(live.state.cover16x9File).toBe("cover-16x9.jpg");
    expect(live.state.coverSaved).toBe(true);

    // 2. 创作声明: 自制禁止转载
    expect(live.state.statementOption).toBe("内容无需标注");
    expect(live.state.selfMadeNoReprint).toBe(true);

    // 3. Single-level partition succeeded without warning for 2nd level
    expect(live.state.partition).toBe("知识");
    expect(report.steps.find((s) => s.step === "category")?.status).toBe("success");

    // 4. Stale auto-tags cleared + topic-only `七年级数学` added via `.hot-tag-item` fallback
    expect(live.state.tags).toEqual(["七年级数学", "初中数学", "有理数", "数轴"]);
    expect(report.steps.find((s) => s.step === "tags")?.message).toContain("推荐标签");

    // 5. 更多设置 auto-expanded, chapters capped to 10 & titles truncated to <=16 chars, saved cleanly
    expect(live.state.moreExpanded).toBe(true);
    expect(live.state.savedChaptersCount).toBe(10);
    expect(live.state.savedChaptersText.split("\n")[0]).toBe("00:00 超长章节标题测试一二三四五六七八");
    expect(report.steps.find((s) => s.step === "chapters")?.status).toBe("success");

    // 6. Dynamic, collection, inverted watermark (OFF when noWatermark=true), remix (OFF when allowReprint=false)
    expect(live.getDynamic()).toBe("新课上线！一起来学有理数！");
    expect(live.state.collection).toBe("七年级历史");
    expect(live.state.watermarkEnabled).toBe(false);
    expect(live.state.remixEnabled).toBe(false);
    expect(report.steps.find((s) => s.step === "interactions")?.status).toBe("success");

    // 7. Re-run chapters idempotently (保存 disabled -> closes cleanly with success!)
    const rerun = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
        fillChapters: true,
      }),
      doc: document,
    });
    expect(rerun.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(rerun.steps.find((s) => s.step === "chapters")?.message).toContain("已是最新");
    expect(document.querySelector("iframe.iframe-wrp")).toBeNull();

    // NEVER click 立即投稿
    expect(live.state.publishClicks).toBe(0);
  });

  it("switches 创作声明 from 自制禁止转载 to 内容为转载 and fills reprint source in 2026 live DOM", async () => {
    const live = mountBilibili2026LiveDom(document);
    // Pre-select 自制禁止转载 to verify uncheck-first logic
    document.querySelector<HTMLElement>(".creation-statement-container .bcc-select-input-wrap")!.click();
    document.querySelector<HTMLElement>(".creation-statement-container .auth-content")!.click();
    document.querySelector<HTMLElement>(".creation-statement-container .bcc-select-input-wrap")!.click();
    expect(live.state.selfMadeNoReprint).toBe(true);

    const baseWork = createTestWork();
    const work = createTestWork({
      platforms: {
        ...baseWork.platforms,
        bilibili: {
          ...baseWork.platforms.bilibili,
          copyright: "reprint",
          reprintSource: "https://example.com/source-video",
        },
      },
    });

    const report = await bilibiliAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
        fillOriginal: true,
      }),
      doc: document,
    });

    expect(live.state.selfMadeNoReprint).toBe(false);
    expect(live.state.statementOption).toBe("内容为转载");
    expect(live.state.reprintSource).toBe("https://example.com/source-video");
    expect(report.steps.find((s) => s.step === "copyright")?.status).toBe("success");
    expect(live.state.publishClicks).toBe(0);
  });

  it("prepares Bilibili chapters respecting 2-10 cap, >=5s gap, <=16-char titles, and video duration", () => {
    const res = prepareBilibiliChapters(
      [
        { time: "00:00", title: "开场" },
        { time: "00:03", title: "间隔不足五秒会被跳过" },
        { time: "00:10", title: "这是一段超过十六个字符的长章节标题会被截断" },
        { time: "02:00", title: "超出视频时长的章节" },
      ],
      60,
    );

    expect(res.chapters).toHaveLength(2);
    expect(res.droppedByGapOrDuration).toBe(2);
    expect(res.titleTruncatedCount).toBe(1);
    expect(res.chapters[1].title.length).toBeLessThanOrEqual(16);
    expect(res.text).toBe("00:00 开场\n00:10 这是一段超过十六个字符的长章节标");
  });

  it("defaults noWatermark to false (keeps watermark ON and never enables 自制声明无水印 by default) on both live 2026 and legacy DOMs", async () => {
    // 1. Live 2026 Bilibili DOM (`.watermark.setting-content label.bcc-checkbox`)
    const live = mountBilibili2026LiveDom(document);
    expect(live.state.watermarkEnabled).toBe(true);

    const baseWork = createTestWork();
    const defaultWork = createTestWork({
      platforms: {
        ...baseWork.platforms,
        bilibili: {
          ...baseWork.platforms.bilibili,
          activityTag: undefined,
        },
      },
    });
    delete defaultWork.platforms.bilibili.noWatermark;

    const liveReport = await bilibiliAdapter.fill({
      work: defaultWork,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillChapters: false,
        fillSchedule: false,
        fillOriginal: true,
        fillExtra: true,
      }),
      doc: document,
    });

    const liveInteractions = liveReport.steps.find((s) => s.step === "interactions");
    expect(liveInteractions?.status).toBe("success");
    expect(liveInteractions?.message).toContain("开启水印");
    expect(liveInteractions?.message).not.toContain("关闭水印");
    expect(live.state.watermarkEnabled).toBe(true);

    // If watermark checkbox was previously unchecked, explicit noWatermark=false turns it back ON
    document.querySelector<HTMLElement>(".watermark.setting-content label.bcc-checkbox")!.click();
    expect(live.state.watermarkEnabled).toBe(false);

    const explicitFalseWork = createTestWork({
      platforms: {
        ...baseWork.platforms,
        bilibili: {
          ...baseWork.platforms.bilibili,
          noWatermark: false,
          activityTag: undefined,
        },
      },
    });

    await bilibiliAdapter.fill({
      work: explicitFalseWork,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillChapters: false,
        fillSchedule: false,
        fillOriginal: false,
        fillExtra: true,
      }),
      doc: document,
    });
    expect(live.state.watermarkEnabled).toBe(true);

    // 2. Legacy Bilibili DOM (`去水印` checkbox pre-checked should be turned OFF when noWatermark is omitted)
    document.body.innerHTML = "";
    const domState = mountBilibiliDom(document);
    const legacyCheckbox = Array.from(document.querySelectorAll<HTMLLabelElement>("label")).find((l) =>
      l.textContent?.includes("去水印"),
    )?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(legacyCheckbox).toBeTruthy();
    legacyCheckbox!.click();
    expect(domState.toggles.noWatermark).toBe(true);

    const legacyReport = await bilibiliAdapter.fill({
      work: defaultWork,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillChapters: false,
        fillSchedule: false,
        fillOriginal: false,
        fillExtra: true,
      }),
      doc: document,
    });

    const legacyInteractions = legacyReport.steps.find((s) => s.step === "interactions");
    expect(legacyInteractions?.status).toBe("success");
    expect(legacyInteractions?.message).toContain("保留水印");
    expect(domState.toggles.noWatermark).toBe(false);
    expect(domState.publishClicks).toBe(0);
  });
});
