import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countGraphemes } from "@creatorflow/shared";
import { xiaohongshuAdapter } from "../../src/content/adapters/xiaohongshu";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";
import {
  createDummyImageAsset,
  createFullFillOptions,
  createTestWork,
} from "../fixtures/mock-work";
import { mountXiaohongshuDom } from "../fixtures/platform-doms";

describe("xiaohongshuAdapter", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  it("fills all Xiaohongshu fields end-to-end (3:4 cover crop, <=20 char short title, TipTap description + #topics autocomplete, original, collection, location, visibility, schedule) and NEVER clicks publish", async () => {
    const domState = mountXiaohongshuDom(document);
    const work = createTestWork();
    const progressSteps: string[] = [];

    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("xhs-3x4.png"),
      landscapeCoverAsset: createDummyImageAsset("xhs-16x9.png"),
      onStepProgress: (s) => progressSteps.push(s.step),
      doc: document,
    });

    expect(report.platform).toBe("xiaohongshu");
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(progressSteps).toEqual(report.steps.map((s) => s.step));

    // Prefers 3:4 portrait cover
    expect(domState.uploadedCoverName).toBe("xhs-3x4.png");
    expect(domState.cropConfirmed).toBe(true);
    expect(domState.titleTracker.getReactState()).toBe("自媒体多平台一键发布效率神器");
    expect(countGraphemes(domState.getTitleValue())).toBeLessThanOrEqual(20);
    expect(domState.getEditorText()).toContain(work.common.description);
    expect(domState.getEditorText().startsWith(work.common.description)).toBe(true);
    expect(domState.getEditorText().indexOf("#效率工具")).toBeGreaterThan(
      domState.getEditorText().indexOf(work.common.description),
    );
    expect(domState.selectedTopics).toEqual(work.common.tags);
    expect(domState.originalEnabled).toBe(true);
    expect(domState.getChapters()).toEqual(work.common.chapters);
    expect(domState.selectedCollection).toBe("效率软件清单");
    expect(domState.selectedLocation).toBe("上海静安寺");
    expect(domState.visibility).toBe("public");
    expect(domState.scheduleEnabled).toBe(true);
    expect(domState.getScheduleValue()).toBe("2026-12-05 18:30");

    // NEVER click 发布笔记!
    expect(domState.publishClicks).toBe(0);
  });

  it("strictly truncates >20 grapheme titles with warning and falls back to landscape cover when portrait is absent", async () => {
    const domState = mountXiaohongshuDom(document, { partialDom: true });
    const work = createTestWork({
      platforms: {
        ...createTestWork().platforms,
        xiaohongshu: {
          ...createTestWork().platforms.xiaohongshu,
          titleOverride: "超级无敌好用🔥多平台自媒体视频一键发布效率工具完整测评攻略",
        },
      },
    });

    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions(),
      landscapeCoverAsset: createDummyImageAsset("fallback-16x9.png"),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    expect(countGraphemes(domState.getTitleValue())).toBe(20);
    const titleStep = report.steps.find((s) => s.step === "title");
    expect(titleStep?.status).toBe("warning");
    expect(titleStep?.message).toContain("截断至 20 字");

    // Falls back to landscape cover
    expect(domState.uploadedCoverName).toBe("fallback-16x9.png");
    expect(domState.cropConfirmed).toBe(true);

    // Remaining missing fields degrade cleanly to warnings
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("warning");
    expect(domState.publishClicks).toBe(0);
  });

  it("supports customSelectors override cleanly", async () => {
    document.body.innerHTML = `
      <input id="xhs-title-override" />
      <div id="xhs-body-override" contenteditable="true"></div>
      <button type="button" id="xhs-publish">发布笔记</button>
    `;
    const pubSpy = vi.fn();
    document.getElementById("xhs-publish")!.addEventListener("click", pubSpy);

    const work = createTestWork();
    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      customSelectors: {
        title: "#xhs-title-override",
        description: "#xhs-body-override",
      },
      doc: document,
    });

    expect(document.querySelector<HTMLInputElement>("#xhs-title-override")!.value).toBe(
      "自媒体多平台一键发布效率神器",
    );
    expect(document.querySelector<HTMLElement>("#xhs-body-override")!.textContent).toContain(
      work.common.description,
    );
    expect(report.steps.find((s) => s.step === "title")?.selectorUsed).toBe("#xhs-title-override");
    expect(pubSpy).not.toHaveBeenCalled();
  });

  it("ALWAYS appends #tags strictly at the END of multi-paragraph TipTap/ProseMirror editors (NEVER index 0)", async () => {
    const domState = mountXiaohongshuDom(document, { proseMirrorParagraphs: true });
    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "第一段正文介绍\n第二段详细说明",
        tags: ["效率工具", "小红书运营", "生产力"],
      },
    });

    // 1. Default append_newline mode
    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
        tagPlacement: "append_newline",
      }),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    const paragraphs = domState.getEditorParagraphs();
    expect(paragraphs.length).toBeGreaterThanOrEqual(3);
    expect(paragraphs[0]).toBe("第一段正文介绍");
    expect(paragraphs[1]).toBe("第二段详细说明");
    expect(paragraphs[2]).toContain("#效率工具");
    expect(paragraphs[2]).toContain("#小红书运营");
    expect(paragraphs[2]).toContain("#生产力");

    const full = domState.getEditorText();
    expect(full.startsWith("#")).toBe(false);
    expect(full.indexOf("#效率工具")).toBeGreaterThan(full.indexOf("第二段详细说明"));
    expect(domState.selectedTopics).toEqual(["效率工具", "小红书运营", "生产力"]);
    expect(domState.publishClicks).toBe(0);

    // 2. append_inline mode
    const domStateInline = mountXiaohongshuDom(document, { proseMirrorParagraphs: true });
    await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
        tagPlacement: "append_inline",
      }),
      doc: document,
    });

    const pInline = domStateInline.getEditorParagraphs();
    expect(pInline[0]).toBe("第一段正文介绍");
    expect(pInline[1].startsWith("第二段详细说明 #效率工具")).toBe(true);
    expect(domStateInline.publishClicks).toBe(0);
  });

  it("waits for the async topic search to return the typed tag before confirming, and reports tags that stayed plain text", async () => {
    document.body.innerHTML = `
      <div id="post-textarea" class="tiptap ProseMirror" contenteditable="true"><p><br class="ProseMirror-trailingBreak" /></p></div>
      <div id="creator-editor-topic-container" style="display:none"></div>
    `;
    const editor = document.querySelector<HTMLElement>("#post-textarea")!;
    const popup = document.querySelector<HTMLElement>("#creator-editor-topic-container")!;
    const selected: string[] = [];

    const commitTopic = (name: string) => {
      selected.push(name);
      const p = editor.querySelector("p:last-of-type") ?? editor;
      const texts = Array.from(p.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE);
      const last = texts.reverse().find((n) => (n.textContent ?? "").includes("#"));
      if (last) last.textContent = (last.textContent ?? "").slice(0, (last.textContent ?? "").lastIndexOf("#"));
      const node = document.createElement("span");
      node.setAttribute("contenteditable", "false");
      node.className = "tiptap-topic";
      node.textContent = `#${name}[话题]#`;
      p.appendChild(node);
      popup.style.display = "none";
      popup.innerHTML = "";
    };
    const renderItems = (names: Array<[string, string]>) => {
      popup.innerHTML = "";
      for (const [name, num] of names) {
        const item = document.createElement("div");
        item.className = "item";
        item.innerHTML = `<span class="name">#${name}</span><span class="num">${num}</span>`;
        item.addEventListener("click", () => commitTopic(name));
        popup.appendChild(item);
      }
      popup.style.display = "block";
    };

    // Like the live page: the generic hot list shows at once, the search RPC answers ~40ms later.
    // "冷门话题" has no search hit (only the hot list), "无候选" never opens the popup at all.
    let generation = 0;
    editor.addEventListener("input", () => {
      const m = (editor.textContent ?? "").match(/#([^\s#]*)$/);
      const gen = ++generation;
      if (!m || m[1] === "无候选") {
        popup.style.display = "none";
        return;
      }
      const query = m[1];
      renderItems([["热门话题", "9.9亿次浏览"]]);
      if (query === "冷门话题") return;
      setTimeout(() => {
        if (gen !== generation) return;
        renderItems([
          [`${query}知识点`, "3.1万次浏览"],
          [query, "1.2亿次浏览"],
        ]);
      }, 40);
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "正文",
        tags: ["高中地理", "必修一", "冷门话题", "无候选"],
      },
    });
    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillTitle: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    // Never confirmed on the stale hot list while the search for the typed tag was pending
    expect(selected).toEqual(["高中地理", "必修一", "热门话题"]);
    const tagStep = report.steps.find((s) => s.step === "tags");
    expect(tagStep?.status).toBe("warning");
    expect(tagStep?.message).toContain("已添加 3/4 个 #话题");
    expect(tagStep?.message).toContain("未转成话题");
    expect(tagStep?.message).toContain("#无候选");
    expect(tagStep?.message).toContain("#冷门话题→#热门话题");
  });

  it("handles ALL real Xiaohongshu Original Declaration UI patterns (.d-switch hidden checkbox, 去声明 -> modal -> 声明原创, already declared idempotency, broken switch warning)", async () => {
    const work = createTestWork();
    const origOnlyOpts = createFullFillOptions({
      uploadCover: false,
      fillTitle: false,
      fillDescription: false,
      fillTags: false,
      fillChapters: false,
      fillExtra: false,
      fillSchedule: false,
      fillOriginal: true,
    });

    // Pattern A: CSS-hidden <input type="checkbox" style="opacity:0"> inside styled .d-switch
    const hiddenSwitchState = mountXiaohongshuDom(document, { originalUi: "hidden_d_switch" });
    const repA = await xiaohongshuAdapter.fill({ work, options: origOnlyOpts, doc: document });
    expect(repA.steps.find((s) => s.step === "original")?.status).toBe("success");
    expect(hiddenSwitchState.originalEnabled).toBe(true);
    expect(hiddenSwitchState.publishClicks).toBe(0);

    // Pattern B: Real Xiaohongshu "去声明" button -> modal -> "我已阅读并同意" hidden checkbox -> "声明原创" confirm!
    const modalState = mountXiaohongshuDom(document, { originalUi: "action_modal" });
    const repB = await xiaohongshuAdapter.fill({ work, options: origOnlyOpts, doc: document });
    expect(repB.steps.find((s) => s.step === "original")?.status).toBe("success");
    expect(modalState.originalModalOpened).toBe(true);
    expect(modalState.originalAgreementChecked).toBe(true);
    expect(modalState.originalEnabled).toBe(true);
    expect(document.querySelector(".original-modal")).toBeNull();
    expect(modalState.publishClicks).toBe(0);

    // Pattern C: Already declared ("已声明原创") idempotency
    const alreadyState = mountXiaohongshuDom(document, { originalUi: "already_declared" });
    const repC = await xiaohongshuAdapter.fill({ work, options: origOnlyOpts, doc: document });
    expect(repC.steps.find((s) => s.step === "original")?.status).toBe("success");
    expect(alreadyState.originalModalOpened).toBe(false);
    expect(alreadyState.publishClicks).toBe(0);

    // Pattern D: Unresponsive / broken switch honestly returns `warning` (NEVER fake success!)
    const brokenState = mountXiaohongshuDom(document, { originalUi: "broken_switch" });
    const repD = await xiaohongshuAdapter.fill({ work, options: origOnlyOpts, doc: document });
    expect(repD.steps.find((s) => s.step === "original")?.status).toBe("warning");
    expect(brokenState.originalEnabled).toBe(false);
    expect(brokenState.publishClicks).toBe(0);
  });

  it("fills Xiaohongshu chapters on happy path and gracefully warns with copyable timeline when locked before video upload", async () => {
    const work = createTestWork();
    const chaptersOnlyOpts = createFullFillOptions({
      uploadCover: false,
      fillTitle: false,
      fillDescription: false,
      fillTags: false,
      fillOriginal: false,
      fillExtra: false,
      fillSchedule: false,
      fillChapters: true,
    });

    // Happy path: video uploaded & chapter editor unlocked
    const unlockedState = mountXiaohongshuDom(document, { chaptersUnlocked: true });
    const repOk = await xiaohongshuAdapter.fill({ work, options: chaptersOnlyOpts, doc: document });
    const chOk = repOk.steps.find((s) => s.step === "chapters");
    expect(chOk?.status).toBe("success");
    expect(unlockedState.getChapters()).toEqual(work.common.chapters);
    expect(unlockedState.publishClicks).toBe(0);

    // Locked before video upload: graceful warning with copyable timeline text
    const lockedState = mountXiaohongshuDom(document, { chaptersUnlocked: false });
    const repLocked = await xiaohongshuAdapter.fill({
      work,
      options: chaptersOnlyOpts,
      doc: document,
    });
    const chLocked = repLocked.steps.find((s) => s.step === "chapters");
    expect(chLocked?.status).toBe("warning");
    expect(chLocked?.message).toContain("00:00 痛点分析与开场");
    expect(chLocked?.message).toContain("01:25 五大平台一键填充演示");
    expect(lockedState.publishClicks).toBe(0);

    // Disabled via platforms.xiaohongshu.enableChapters === false -> skipped
    const disabledWork = createTestWork({
      platforms: {
        ...createTestWork().platforms,
        xiaohongshu: {
          ...createTestWork().platforms.xiaohongshu,
          enableChapters: false,
        },
      },
    });
    mountXiaohongshuDom(document, { chaptersUnlocked: true });
    const repSkipped = await xiaohongshuAdapter.fill({
      work: disabledWork,
      options: chaptersOnlyOpts,
      doc: document,
    });
    expect(repSkipped.steps.find((s) => s.step === "chapters")?.status).toBe("skipped");
  });

  it("handles real Vue 3 async .d-checkbox (child .d-checkbox-simulator.checked updated on nextTick without double-click toggle-back)", async () => {
    let agreed = false;
    let declared = false;

    document.body.innerHTML = `
      <div class="original-setting-row">
        <span>原创声明</span>
        <div class="d-switch" role="switch" aria-checked="false">
          <div class="d-switch-simulator"></div>
        </div>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    const sw = document.querySelector<HTMLElement>(".d-switch")!;
    sw.addEventListener("click", () => {
      if (document.querySelector(".d-modal")) return;
      const modal = document.createElement("div");
      modal.className = "d-modal";
      modal.setAttribute("role", "dialog");
      modal.innerHTML = `
        <div class="d-modal-header">原创声明须知</div>
        <div class="d-modal-body">
          <span class="d-checkbox">
            <span class="d-checkbox-main">
              <span class="d-checkbox-simulator"></span>
            </span>
            <span class="d-checkbox-label">我已阅读并同意《原创声明须知》</span>
          </span>
        </div>
        <div class="d-modal-footer">
          <button type="button" class="d-button confirm-btn" disabled>声明原创</button>
        </div>
      `;
      document.body.appendChild(modal);

      const checkbox = modal.querySelector<HTMLElement>(".d-checkbox")!;
      const simulator = modal.querySelector<HTMLElement>(".d-checkbox-simulator")!;
      const confirmBtn = modal.querySelector<HTMLButtonElement>(".confirm-btn")!;

      // Simulate Vue 3 asynchronous nextTick update (breaks synchronous double-click!)
      checkbox.addEventListener("click", () => {
        setTimeout(() => {
          agreed = !agreed;
          simulator.classList.toggle("checked", agreed);
          confirmBtn.disabled = !agreed;
        }, 5);
      });

      confirmBtn.addEventListener("click", () => {
        if (confirmBtn.disabled) return;
        declared = true;
        sw.setAttribute("aria-checked", "true");
        sw.classList.add("d-switch--checked");
        modal.remove();
      });
    });

    const report = await xiaohongshuAdapter.fill({
      work: createTestWork(),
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

    const origStep = report.steps.find((s) => s.step === "original");
    expect(origStep?.status).toBe("success");
    expect(agreed).toBe(true);
    expect(declared).toBe(true);
    expect(document.querySelector(".d-modal")).toBeNull();
  });

  it("handles 2-step Xiaohongshu Cover Modal (设置封面 -> 上传封面 tab -> file input -> 确定)", async () => {
    let uploadedName = "";
    let confirmed = false;

    document.body.innerHTML = `
      <div class="cover-wrapper">
        <button type="button" class="cover-setting-btn">设置封面</button>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    document.querySelector<HTMLButtonElement>(".cover-setting-btn")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal cover-modal";
      modal.setAttribute("role", "dialog");
      modal.innerHTML = `
        <div class="tabs">
          <div role="tab" class="tab active">视频帧选择</div>
          <div role="tab" class="tab upload-tab">上传封面</div>
        </div>
        <div class="tab-content">
          <div class="frame-picker">请拖动进度条选择视频帧</div>
        </div>
        <div class="footer">
          <button type="button" class="d-button confirm-cover" disabled>确定</button>
        </div>
      `;
      document.body.appendChild(modal);

      const uploadTab = modal.querySelector<HTMLElement>(".upload-tab")!;
      const content = modal.querySelector<HTMLElement>(".tab-content")!;
      const confirmBtn = modal.querySelector<HTMLButtonElement>(".confirm-cover")!;

      uploadTab.addEventListener("click", () => {
        content.innerHTML = `<input type="file" accept=".png,.jpg,.jpeg" class="xhs-cover-input" />`;
        const fileInput = content.querySelector<HTMLInputElement>(".xhs-cover-input")!;
        fileInput.addEventListener("change", () => {
          uploadedName = fileInput.files?.[0]?.name ?? "";
          setTimeout(() => {
            confirmBtn.disabled = false;
          }, 10);
        });
      });

      confirmBtn.addEventListener("click", () => {
        if (confirmBtn.disabled) return;
        confirmed = true;
        modal.remove();
      });
    });

    const report = await xiaohongshuAdapter.fill({
      work: createTestWork(),
      options: createFullFillOptions({
        uploadCover: true,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      portraitCoverAsset: createDummyImageAsset("math-cover.png"),
      doc: document,
    });

    const coverStep = report.steps.find((s) => s.step === "cover");
    expect(coverStep?.status).toBe("success");
    expect(uploadedName).toBe("math-cover.png");
    expect(confirmed).toBe(true);
  });

  it("handles Teleported Xiaohongshu Chapter Modal with split MM/SS inputs and Save confirmation", async () => {
    let savedChapters: Array<{ time: string; title: string }> = [];

    document.body.innerHTML = `
      <div class="video-chapter-row">
        <span>视频章节</span>
        <button type="button" class="open-chapter-modal">添加章节</button>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    document.querySelector<HTMLButtonElement>(".open-chapter-modal")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal chapter-modal";
      modal.setAttribute("role", "dialog");
      modal.innerHTML = `
        <div class="d-modal-header">视频章节设置</div>
        <div class="chapter-items"></div>
        <button type="button" class="add-chapter-btn">+ 添加章节</button>
        <div class="d-modal-footer">
          <button type="button" class="d-button save-chapters">确定</button>
        </div>
      `;
      document.body.appendChild(modal);

      const items = modal.querySelector<HTMLElement>(".chapter-items")!;
      modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
        const row = document.createElement("div");
        row.className = "chapter-item";
        row.innerHTML = `
          <input type="text" class="mm" placeholder="分" />
          <span>:</span>
          <input type="text" class="ss" placeholder="秒" />
          <input type="text" class="title" placeholder="请输入章节名称" />
        `;
        items.appendChild(row);
      });

      modal.querySelector<HTMLButtonElement>(".save-chapters")!.addEventListener("click", () => {
        savedChapters = Array.from(items.querySelectorAll<HTMLElement>(".chapter-item")).map(
          (row) => ({
            time: `${row.querySelector<HTMLInputElement>(".mm")!.value}:${row.querySelector<HTMLInputElement>(".ss")!.value}`,
            title: row.querySelector<HTMLInputElement>(".title")!.value,
          }),
        );
        modal.remove();
      });
    });

    const work = createTestWork();
    const report = await xiaohongshuAdapter.fill({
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

    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(savedChapters).toEqual(work.common.chapters);
    expect(document.querySelector(".chapter-modal")).toBeNull();
  });

  it("handles real live Xiaohongshu DOM (.cover-edit-entry + 3:4 crop, .creator-chapter-content w/ 11-char title & 15-cap, .collection-plugin-popover prefix match)", async () => {
    let coverName = "";
    let ratioPicked = "";
    let coverConfirmed = false;
    let savedChapterRows: Array<{ time: string; title: string; desc: string }> = [];
    let collectionPicked = "";

    document.body.innerHTML = `
      <div class="cover-plugin-preview">
        <div class="cover-plugin-title"><span>设置封面</span></div>
        <div class="operator default column center" style="display: none;">
          <div class="cover-edit-stack">
            <div class="cover-edit-entry"><span class="cover-edit-entry-text">编辑封面</span></div>
          </div>
        </div>
      </div>
      <div class="chapter-container">
        <div class="add-box"><span class="add-chapter-title">添加章节</span></div>
      </div>
      <div class="collection-plugin-wrapper">
        <div class="collection-plugin-content-title">加入合集</div>
        <div class="collection-plugin-button">选择合集</div>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    // 1. Live cover modal (.cover-edit-entry -> .d-modal with uploadTab + 3:4 + .btn-confirm)
    document.querySelector<HTMLElement>(".cover-edit-entry")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal";
      modal.innerHTML = `
        <div class="d-modal-header"><span>设置封面</span></div>
        <div class="d-tabs-pane" name="uploadTab">
          <input class="upload-input" type="file" accept="image/png, image/jpeg, image/*" />
          <div class="crop-ratio-item crop-ratio-item-active">原始</div>
          <div class="crop-ratio-item">3:4</div>
        </div>
        <div class="d-modal-footer">
          <button class="cancelBtn">取消</button>
          <button class="d-button btn-confirm disabled" disabled>确定</button>
        </div>
      `;
      document.body.appendChild(modal);

      const input = modal.querySelector<HTMLInputElement>(".upload-input")!;
      const confirmBtn = modal.querySelector<HTMLButtonElement>(".btn-confirm")!;
      input.addEventListener("change", () => {
        coverName = input.files?.[0]?.name ?? "";
        confirmBtn.disabled = false;
        confirmBtn.classList.remove("disabled");
      });
      modal.querySelectorAll<HTMLElement>(".crop-ratio-item").forEach((r) => {
        r.addEventListener("click", () => {
          ratioPicked = r.textContent?.trim() ?? "";
        });
      });
      confirmBtn.addEventListener("click", () => {
        coverConfirmed = true;
        modal.remove();
      });
    });

    // 2. Live chapter modal (.chapter-container .add-box -> .creator-chapter-content)
    document.querySelector<HTMLElement>(".chapter-container .add-box")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <textarea class="summary-textarea" maxlength="100"></textarea>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <button class="clear-btn clear-btn--disabled" disabled>清空</button>
          <div class="chapter-items"></div>
        </div>
        <button class="d-button add-chapter-btn">添加章节</button>
        <button class="d-button cancel-button">取消</button>
        <button class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      const addBtn = modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!;
      const headerTitle = modal.querySelector<HTMLElement>(".chapter-list-title")!;

      headerTitle.addEventListener("click", () => {
        itemsEl.querySelectorAll(".chapter-item").forEach((it) => it.setAttribute("is-confirmed", "true"));
      });
      addBtn.addEventListener("click", () => {
        if (itemsEl.querySelectorAll(".chapter-item").length >= 2) {
          addBtn.disabled = true;
          return;
        }
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        item.innerHTML = `
          <input class="time-field minutes-field" />
          <input class="time-field" />
          <input class="title-field" maxlength="11" />
          <textarea class="description-field" maxlength="100"></textarea>
        `;
        itemsEl.appendChild(item);
        if (itemsEl.querySelectorAll(".chapter-item").length >= 2) {
          addBtn.disabled = true;
        }
      });
      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        savedChapterRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
            desc: it.querySelector<HTMLTextAreaElement>(".description-field")!.value,
          };
        });
        modal.remove();
      });
    });

    // 3. Live collection popover (.collection-plugin-button -> .collection-plugin-popover .item)
    document.querySelector<HTMLElement>(".collection-plugin-button")!.addEventListener("click", () => {
      const pop = document.createElement("div");
      pop.className = "d-popover collection-plugin-popover";
      pop.innerHTML = `
        <div class="item"><div class="item-label">七年级数学</div></div>
        <div class="item"><div class="item-label">七年级历史</div></div>
      `;
      document.body.appendChild(pop);
      pop.querySelectorAll<HTMLElement>(".item").forEach((it) => {
        it.addEventListener("click", () => {
          collectionPicked = it.querySelector(".item-label")!.textContent!.trim();
          pop.remove();
        });
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "数轴三要素：原点、正方向、单位长度" }, // > 11 chars, no explicit desc -> fallback to desc
          { time: "01:25", title: "相反数", description: "解释只有符号不同的两个数互为相反数及数轴位置关系" },
          { time: "03:40", title: "绝对值", description: "到原点的距离" }, // beyond simulated cap of 2
        ],
      },
      platforms: {
        ...createTestWork().platforms,
        xiaohongshu: {
          ...createTestWork().platforms.xiaohongshu,
          collection: "七年级数学上册", // prefix-matches "七年级数学"!
        },
      },
    });

    const report = await xiaohongshuAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: true,
        fillTitle: false,
        fillDescription: false,
        fillTags: false,
        fillOriginal: false,
        fillChapters: true,
        fillExtra: true,
        fillSchedule: false,
      }),
      portraitCoverAsset: createDummyImageAsset("lesson2-cover.png"),
      doc: document,
    });

    expect(report.steps.find((s) => s.step === "cover")?.status).toBe("success");
    expect(coverName).toBe("lesson2-cover.png");
    expect(ratioPicked).toBe("3:4");
    expect(coverConfirmed).toBe(true);

    expect(report.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(savedChapterRows).toHaveLength(2);
    expect(savedChapterRows[0].time).toBe("00:00");
    expect(countGraphemes(savedChapterRows[0].title)).toBe(11);
    expect(savedChapterRows[0].desc).toBe("数轴三要素：原点、正方向、单位长度");
    expect(savedChapterRows[1]).toEqual({
      time: "01:25",
      title: "相反数",
      desc: "解释只有符号不同的两个数互为相反数及数轴位置关系",
    });

    expect(report.steps.find((s) => s.step === "collection")?.status).toBe("success");
    expect(collectionPicked).toBe("七年级数学");
  });

  it("deduplicates same/within-3s chapter timestamps, respects UTF-16 <=11 title limit, and self-heals on '不允许添加相同时刻点章节' toast", async () => {
    let savedChapterRows: Array<{ time: string; title: string; desc: string }> = [];
    let rejectedOnce = false;

    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box"><span class="add-chapter-title">添加章节</span></div>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    document.querySelector<HTMLElement>(".chapter-container .add-box")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <div class="chapter-items"></div>
        </div>
        <button class="d-button add-chapter-btn">添加章节</button>
        <button class="d-button cancel-button">取消</button>
        <button class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const video = modal.querySelector<HTMLVideoElement>("video")!;
      Object.defineProperty(video, "duration", { value: 600, configurable: true });
      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      const addBtn = modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!;
      const headerTitle = modal.querySelector<HTMLElement>(".chapter-list-title")!;

      const showToast = (msg: string) => {
        document.querySelectorAll(".d-toast").forEach((n) => n.remove());
        const t = document.createElement("div");
        t.className = "d-toast";
        t.textContent = msg;
        document.body.appendChild(t);
      };

      headerTitle.addEventListener("click", () => {
        itemsEl.querySelectorAll(".chapter-item").forEach((it) => it.setAttribute("is-confirmed", "true"));
      });

      addBtn.addEventListener("click", () => {
        const curSec = Math.floor(video.currentTime || 0);
        // Simulate stale seek causing Xiaohongshu's "不允许添加相同时刻点章节" once on the 2nd chapter
        if (itemsEl.querySelectorAll(".chapter-item").length === 1 && !rejectedOnce) {
          rejectedOnce = true;
          showToast("不允许添加相同时刻点章节");
          return;
        }
        // Real Xiaohongshu eS validation: reject < 3s proximity
        const existingSecs = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return parseInt(tfs[0].value || "0", 10) * 60 + parseInt(tfs[1].value || "0", 10);
        });
        if (existingSecs.some((s) => Math.abs(s - curSec) < 3)) {
          showToast(existingSecs.some((s) => Math.abs(s - curSec) < 0.1) ? "不允许添加相同时刻点章节" : "前后3秒内已有章节");
          return;
        }
        document.querySelectorAll(".d-toast").forEach((n) => n.remove());
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        const mm = String(Math.floor(curSec / 60)).padStart(2, "0");
        const ss = String(curSec % 60).padStart(2, "0");
        item.innerHTML = `
          <input class="time-field minutes-field" value="${mm}" />
          <input class="time-field" value="${ss}" />
          <input class="title-field" maxlength="11" />
          <textarea class="description-field" maxlength="100"></textarea>
        `;
        // Simulate Xiaohongshu's real UTF-16 `.length > 11` guard in ChapterItem
        const titleInput = item.querySelector<HTMLInputElement>(".title-field")!;
        let acceptedTitle = "";
        titleInput.addEventListener("input", () => {
          if (titleInput.value.length > 11) {
            titleInput.value = acceptedTitle;
            return;
          }
          acceptedTitle = titleInput.value;
        });
        itemsEl.appendChild(item);
      });

      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        savedChapterRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
            desc: it.querySelector<HTMLTextAreaElement>(".description-field")!.value,
          };
        });
        modal.remove();
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "🔥有理数正负数分类例题" }, // 11 graphemes, 12 UTF-16 units!
          { time: "00:12", title: "数轴三要素", description: "原点、正方向、单位长度" },
          { time: "00:12", title: "重复时刻点" }, // exact duplicate -> skipped
          { time: "00:14", title: "间隔不足三秒" }, // < 3s after 00:12 -> skipped
          { time: "00:45", title: "绝对值", description: "到原点的距离" },
        ],
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(chStep?.message).toContain("跳过 2 条");
    expect(rejectedOnce).toBe(true);
    expect(savedChapterRows).toHaveLength(3);
    expect(savedChapterRows[0].time).toBe("00:00");
    // UTF-16 length MUST be <= 11 so Xiaohongshu's `value.length > 11` guard accepts it!
    expect(savedChapterRows[0].title.length).toBeLessThanOrEqual(11);
    expect(savedChapterRows[0].title).toBe("🔥有理数正负数分类例");
    expect(savedChapterRows[0].desc).toBe("🔥有理数正负数分类例题");
    expect(savedChapterRows[1]).toEqual({
      time: "00:12",
      title: "数轴三要素",
      desc: "原点、正方向、单位长度",
    });
    expect(savedChapterRows[2]).toEqual({
      time: "00:45",
      title: "绝对值",
      desc: "到原点的距离",
    });
  });

  it("defeats Xiaohongshu VideoTimeline 150ms scroll-revert race in real-time seek mode with 0 duplicate-time toasts", async () => {
    setDomEngineFastMode(false);
    let savedChapterRows: Array<{ time: string; title: string }> = [];
    const toasts: string[] = [];

    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box"><span class="add-chapter-title">添加章节</span></div>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    document.querySelector<HTMLElement>(".chapter-container .add-box")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <div class="chapter-items"></div>
        </div>
        <button class="d-button add-chapter-btn">添加章节</button>
        <button class="d-button cancel-button">取消</button>
        <button class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const video = modal.querySelector<HTMLVideoElement>("video")!;
      let fakeCT = 0;
      let revertedOnce = false;
      Object.defineProperty(video, "duration", { value: 600, configurable: true });
      Object.defineProperty(video, "readyState", { value: 4, configurable: true });
      Object.defineProperty(video, "paused", { value: true, configurable: true });
      Object.defineProperty(video, "seeking", { value: false, configurable: true });
      Object.defineProperty(video, "currentTime", {
        configurable: true,
        get: () => fakeCT,
        set: (v: number) => {
          fakeCT = v;
          // Simulate VideoTimeline's 150ms delayed Q() callback reverting 26s back to 0s once after 60ms!
          if (Math.round(v) === 26 && !revertedOnce) {
            revertedOnce = true;
            setTimeout(() => {
              fakeCT = 0;
            }, 60);
          }
        },
      });

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      const addBtn = modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!;
      const headerTitle = modal.querySelector<HTMLElement>(".chapter-list-title")!;

      headerTitle.addEventListener("click", () => {
        itemsEl.querySelectorAll(".chapter-item").forEach((it) => it.setAttribute("is-confirmed", "true"));
      });

      addBtn.addEventListener("click", () => {
        const curSec = Math.floor(video.currentTime || 0);
        const existingSecs = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return parseInt(tfs[0].value || "0", 10) * 60 + parseInt(tfs[1].value || "0", 10);
        });
        if (existingSecs.some((s) => Math.abs(s - curSec) < 0.1)) {
          toasts.push("不允许添加相同时刻点章节");
          return;
        }
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        const mm = String(Math.floor(curSec / 60)).padStart(2, "0");
        const ss = String(curSec % 60).padStart(2, "0");
        item.innerHTML = `
          <input class="time-field minutes-field" value="${mm}" />
          <input class="time-field" value="${ss}" />
          <input class="title-field" maxlength="11" />
          <textarea class="description-field" maxlength="100"></textarea>
        `;
        itemsEl.appendChild(item);
      });

      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        savedChapterRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
          };
        });
        modal.remove();
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "开场导入" },
          { time: "00:26", title: "整数概念" },
        ],
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    expect(report.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(toasts).toEqual([]);
    expect(savedChapterRows).toEqual([
      { time: "00:00", title: "开场导入" },
      { time: "00:26", title: "整数概念" },
    ]);
  });

  it("commits chapter titles into parent ChapterModal via Enter keydown even when document is unfocused (el.blur() suppressed)", async () => {
    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">添加章节</div>
      </div>
    `;

    // Model real Xiaohongshu ChapterModal parent `s.value` array:
    // Each row starts with `text: ""` and ONLY commits into parent on `Enter` keydown or explicit `blur` event.
    // Simulate Chrome Side Panel unfocused behavior by making native `el.blur()` a no-op!
    const parentRows: Array<{ time: number; text: string; description: string; isEditing: boolean }> = [];
    let savedRows: typeof parentRows = [];
    const toasts: string[] = [];

    document.querySelector<HTMLElement>(".chapter-container .add-box")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <div class="chapter-items"></div>
        </div>
        <button class="d-button add-chapter-btn">添加章节</button>
        <button class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const video = modal.querySelector<HTMLVideoElement>("video")!;
      let currentSec = 0;
      Object.defineProperty(video, "duration", { value: 600, configurable: true });
      Object.defineProperty(video, "readyState", { value: 4, configurable: true });
      Object.defineProperty(video, "currentTime", {
        get: () => currentSec,
        set: (v: number) => {
          currentSec = v;
        },
        configurable: true,
      });
      video.pause = () => {};

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      const addBtn = modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!;

      addBtn.addEventListener("click", () => {
        const row = { time: Math.round(currentSec), text: "", description: "", isEditing: true };
        parentRows.push(row);
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        const mm = String(Math.floor(row.time / 60)).padStart(2, "0");
        const ss = String(row.time % 60).padStart(2, "0");
        item.innerHTML = `
          <input class="time-field minutes-field" value="${mm}" />
          <input class="time-field" value="${ss}" />
          <input class="title-field" maxlength="11" />
          <textarea class="description-field" maxlength="100"></textarea>
        `;

        const tfs = item.querySelectorAll<HTMLInputElement>(".time-field");
        const titleEl = item.querySelector<HTMLInputElement>(".title-field")!;
        const descEl = item.querySelector<HTMLTextAreaElement>(".description-field")!;
        // Suppress native el.blur() (Chrome Side Panel unfocused tab behavior)
        titleEl.blur = () => {};
        descEl.blur = () => {};
        tfs[0].blur = () => {};
        tfs[1].blur = () => {};

        const commit = () => {
          row.time = (parseInt(tfs[0].value, 10) || 0) * 60 + (parseInt(tfs[1].value, 10) || 0);
          row.text = titleEl.value.trim();
          row.description = descEl.value.trim();
          row.isEditing = false;
          item.setAttribute("is-confirmed", "true");
        };

        titleEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        });
        itemsEl.appendChild(item);
      });

      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        const empty = parentRows.find((r) => !r.text.trim());
        if (empty) {
          toasts.push("章节名称不能为空");
          const toast = document.createElement("div");
          toast.className = "d-toast";
          toast.textContent = "章节名称不能为空";
          document.body.appendChild(toast);
          return;
        }
        savedRows = parentRows.map((r) => ({ ...r }));
        modal.remove();
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "引言", description: "介绍本节内容" },
          { time: "00:26", title: "有理数", description: "讲解有理数概念" },
          { time: "03:44", title: "数轴", description: "数轴三要素" },
        ],
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    expect(toasts).toEqual([]);
    expect(report.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(savedRows).toHaveLength(3);
    expect(savedRows.map((r) => r.text)).toEqual(["引言", "有理数", "数轴"]);
    expect(savedRows.map((r) => r.description)).toEqual([
      "介绍本节内容",
      "讲解有理数概念",
      "数轴三要素",
    ]);
  });

  it("handles redesigned live Xiaohongshu chapter card (button.smart-generate-btn + span.add-chapter-title + span.add-chapter-desc without .add-box) across 9 chapters of a 16+ min video and NEVER clicks smart-generate-btn", async () => {
    let smartGenerateClicks = 0;
    let publishClicks = 0;
    let savedRows: Array<{ time: string; title: string }> = [];

    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="chapter-manual-card" role="button">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
      <button type="button" id="xhs-pub">发布笔记</button>
    `;

    document.getElementById("xhs-pub")!.addEventListener("click", () => {
      publishClicks++;
    });
    document.querySelector<HTMLButtonElement>(".smart-generate-btn")!.addEventListener("click", () => {
      smartGenerateClicks++;
    });

    document.querySelector<HTMLElement>(".chapter-manual-card")!.addEventListener("click", () => {
      if (document.querySelector(".creator-chapter-content")) return;
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <div class="chapter-items"></div>
        </div>
        <button type="button" class="d-button add-chapter-btn">添加章节</button>
        <button type="button" class="d-button cancel-button">取消</button>
        <button type="button" class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const video = modal.querySelector<HTMLVideoElement>("video")!;
      let curTime = 0;
      Object.defineProperty(video, "duration", { value: 990, configurable: true });
      Object.defineProperty(video, "readyState", { value: 4, configurable: true });
      Object.defineProperty(video, "currentTime", {
        get: () => curTime,
        set: (v: number) => {
          curTime = v;
        },
        configurable: true,
      });
      video.pause = () => {};

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      modal.querySelector<HTMLElement>(".chapter-list-title")!.addEventListener("click", () => {
        itemsEl.querySelectorAll(".chapter-item").forEach((it) => it.setAttribute("is-confirmed", "true"));
      });

      modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
        const sec = Math.floor(video.currentTime || 0);
        const mm = String(Math.floor(sec / 60)).padStart(2, "0");
        const ss = String(sec % 60).padStart(2, "0");
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        item.innerHTML = `
          <input class="time-field minutes-field" value="${mm}" />
          <input class="time-field" value="${ss}" />
          <input class="title-field" maxlength="11" />
          <textarea class="description-field" maxlength="100"></textarea>
        `;
        itemsEl.appendChild(item);
      });

      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        savedRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
          };
        });
        modal.remove();
      });
    });

    const nineChapters = [
      { time: "00:00", title: "引言" },
      { time: "01:32", title: "大气的组成" },
      { time: "03:37", title: "污染与二氧化碳" },
      { time: "05:07", title: "高原与含氧量" },
      { time: "06:59", title: "分层与对流层" },
      { time: "09:24", title: "平流层" },
      { time: "11:16", title: "高层大气" },
      { time: "13:28", title: "保护臭氧层" },
      { time: "15:47", title: "小结与小测" },
    ];

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: nineChapters,
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(chStep?.selectorUsed).toBe(".creator-chapter-content");
    expect(smartGenerateClicks).toBe(0);
    expect(publishClicks).toBe(0);
    expect(savedRows).toEqual(nineChapters);
  });

  it("opens chapter modal cleanly both when @click moved off .add-box onto inner manual wrapper AND when .add-box uses @click.self alongside button.smart-generate-btn", async () => {
    const mountModal = (onSave: (rows: Array<{ time: string; title: string }>) => void) => {
      if (document.querySelector(".creator-chapter-content")) return;
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-list-title">已添加 0 个章节</div>
          <div class="chapter-items"></div>
        </div>
        <button type="button" class="d-button add-chapter-btn">添加章节</button>
        <button type="button" class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      modal.querySelector<HTMLElement>(".chapter-list-title")!.addEventListener("click", () => {
        itemsEl.querySelectorAll(".chapter-item").forEach((it) => it.setAttribute("is-confirmed", "true"));
      });
      modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        item.innerHTML = `
          <input class="time-field minutes-field" />
          <input class="time-field" />
          <input class="title-field" maxlength="11" />
        `;
        itemsEl.appendChild(item);
      });
      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        onSave(
          Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
            const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
            return {
              time: `${tfs[0].value}:${tfs[1].value}`,
              title: it.querySelector<HTMLInputElement>(".title-field")!.value,
            };
          }),
        );
        modal.remove();
      });
    };

    const chaptersOnlyOpts = createFullFillOptions({
      uploadCover: false,
      fillTitle: false,
      fillDescription: false,
      fillTags: false,
      fillOriginal: false,
      fillExtra: false,
      fillSchedule: false,
      fillChapters: true,
    });
    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "开篇引言" },
          { time: "02:15", title: "核心概念" },
        ],
      },
    });

    // Sub-case A: `.add-box` is a dead layout wrapper; `@click` lives ONLY on inner `.manual-entry` next to `button.smart-generate-btn`
    let smartClicksA = 0;
    let savedA: Array<{ time: string; title: string }> = [];
    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <div class="manual-entry">
            <span class="add-chapter-title">添加章节</span>
            <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
          </div>
          <button type="button" class="smart-generate-btn">智能生成章节</button>
        </div>
      </div>
    `;
    document.querySelector(".smart-generate-btn")!.addEventListener("click", () => smartClicksA++);
    document.querySelector(".manual-entry")!.addEventListener("click", () => {
      mountModal((rows) => {
        savedA = rows;
      });
    });

    const repA = await xiaohongshuAdapter.fill({ work, options: chaptersOnlyOpts, doc: document });
    expect(repA.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(smartClicksA).toBe(0);
    expect(savedA).toEqual([
      { time: "00:00", title: "开篇引言" },
      { time: "02:15", title: "核心概念" },
    ]);

    // Sub-case B: `.add-box` uses `@click.self` (ignores bubbled clicks from `span.add-chapter-title`) -> retries onto `.add-box` directly!
    let smartClicksB = 0;
    let savedB: Array<{ time: string; title: string }> = [];
    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
    `;
    document.querySelector(".smart-generate-btn")!.addEventListener("click", () => smartClicksB++);
    const addBoxB = document.querySelector<HTMLElement>(".add-box")!;
    addBoxB.addEventListener("click", (e) => {
      if (e.target !== addBoxB) return; // simulates Vue @click.self
      mountModal((rows) => {
        savedB = rows;
      });
    });

    const repB = await xiaohongshuAdapter.fill({ work, options: chaptersOnlyOpts, doc: document });
    expect(repB.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(smartClicksB).toBe(0);
    expect(savedB).toEqual([
      { time: "00:00", title: "开篇引言" },
      { time: "02:15", title: "核心概念" },
    ]);
  });

  it("recovers when background tab pauses Vue <Transition> modal at opacity:0 (ignoring pre-mounted display:none modal) and saves chapters cleanly", async () => {
    let smartClicks = 0;
    let savedRows: Array<{ time: string; title: string }> = [];

    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
      <div class="d-modal" style="display: none;">
        <div class="creator-chapter-content">
          <button class="add-chapter-btn">添加章节</button>
          <button class="confirm-button">保存章节</button>
        </div>
      </div>
    `;

    document.querySelector(".smart-generate-btn")!.addEventListener("click", () => smartClicks++);

    // Simulate background/occluded tab where Vue <Transition> mounts modal async and stays at opacity: 0
    document.querySelector<HTMLElement>(".chapter-container .add-box")!.addEventListener("click", () => {
      setTimeout(() => {
        const wrapper = document.createElement("div");
        wrapper.className = "d-modal chapter-enter-from";
        wrapper.style.opacity = "0";
        wrapper.innerHTML = `
          <div class="creator-chapter-content">
            <video></video>
            <div class="chapter-list">
              <div class="chapter-list-title">已添加 0 个章节</div>
              <div class="chapter-items"></div>
            </div>
            <button type="button" class="d-button add-chapter-btn">添加章节</button>
            <button type="button" class="d-button confirm-button">保存章节</button>
          </div>
        `;
        document.body.appendChild(wrapper);

        const itemsEl = wrapper.querySelector<HTMLElement>(".chapter-items")!;
        wrapper.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
          const item = document.createElement("div");
          item.className = "chapter-item";
          item.setAttribute("is-confirmed", "false");
          item.innerHTML = `
            <input class="time-field minutes-field" />
            <input class="time-field" />
            <input class="title-field" maxlength="11" />
          `;
          itemsEl.appendChild(item);
        });
        wrapper.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
          savedRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
            const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
            return {
              time: `${tfs[0].value}:${tfs[1].value}`,
              title: it.querySelector<HTMLInputElement>(".title-field")!.value,
            };
          });
          wrapper.remove();
        });
      }, 20);
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "引言" },
          { time: "05:07", title: "高原与含氧量" },
        ],
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(smartClicks).toBe(0);
    expect(savedRows).toEqual([
      { time: "00:00", title: "引言" },
      { time: "05:07", title: "高原与含氧量" },
    ]);
  });

  it("reuses pre-populated empty 00:00 row, supports renamed chapter modal class, and warns cleanly with platform toast + DOM clues without clicking smart-generate-btn when modal never opens", async () => {
    const chaptersOnlyOpts = createFullFillOptions({
      uploadCover: false,
      fillTitle: false,
      fillDescription: false,
      fillTags: false,
      fillOriginal: false,
      fillExtra: false,
      fillSchedule: false,
      fillChapters: true,
    });

    // Part 1: Renamed modal container class (`.d-modal.video-chapter-modal`) + pre-populated empty 00:00 row
    let savedRows: Array<{ time: string; title: string }> = [];
    let addBtnClicks = 0;
    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
    `;
    document.querySelector<HTMLElement>(".add-box")!.addEventListener("click", () => {
      if (document.querySelector(".video-chapter-modal")) return;
      const modal = document.createElement("div");
      modal.className = "d-modal video-chapter-modal";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-items">
            <div class="chapter-item" is-confirmed="false">
              <input class="time-field minutes-field" value="00" />
              <input class="time-field" value="00" />
              <input class="title-field" maxlength="11" value="" />
            </div>
          </div>
        </div>
        <button type="button" class="d-button add-chapter-btn">添加章节</button>
        <button type="button" class="d-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
        addBtnClicks++;
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        item.innerHTML = `
          <input class="time-field minutes-field" />
          <input class="time-field" />
          <input class="title-field" maxlength="11" />
        `;
        itemsEl.appendChild(item);
      });
      const saveBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "保存章节",
      )!;
      saveBtn.addEventListener("click", () => {
        savedRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
          };
        });
        modal.remove();
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "引言" },
          { time: "01:32", title: "大气的组成" },
        ],
      },
    });

    const rep1 = await xiaohongshuAdapter.fill({ work, options: chaptersOnlyOpts, doc: document });
    expect(rep1.steps.find((s) => s.step === "chapters")?.status).toBe("success");
    expect(addBtnClicks).toBe(1); // Reused pre-populated 00:00 row instead of clicking addBtn twice!
    expect(savedRows).toEqual([
      { time: "00:00", title: "引言" },
      { time: "01:32", title: "大气的组成" },
    ]);

    // Part 2: Modal genuinely fails to open (platform toast "视频正在处理中，请稍后再试") -> NEVER clicks smart-generate-btn & reports toast + clues + timeline
    let smartClicks = 0;
    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
    `;
    document.querySelector(".smart-generate-btn")!.addEventListener("click", () => smartClicks++);
    document.querySelector(".add-box")!.addEventListener("click", () => {
      if (!document.querySelector(".d-toast")) {
        const toast = document.createElement("div");
        toast.className = "d-toast";
        toast.textContent = "视频正在处理中，请稍后再试";
        document.body.appendChild(toast);
      }
    });

    const rep2 = await xiaohongshuAdapter.fill({ work, options: chaptersOnlyOpts, doc: document });
    const chWarn = rep2.steps.find((s) => s.step === "chapters");
    expect(chWarn?.status).toBe("warning");
    expect(smartClicks).toBe(0);
    expect(chWarn?.message).toContain("视频正在处理中，请稍后再试");
    expect(chWarn?.message).toContain("DOM线索:");
    expect(chWarn?.message).toContain("00:00 引言");
    expect(chWarn?.message).toContain("01:32 大气的组成");
  });

  it("does not abort post-save modal close detection on a visible toast (e.g. '保存成功' or lingering toast) while modal closes asynchronously", async () => {
    let savedRows: Array<{ time: string; title: string }> = [];

    document.body.innerHTML = `
      <div class="chapter-container">
        <div class="add-box">
          <span class="add-chapter-title">添加章节</span>
          <span class="add-chapter-desc">清晰的视频结构能提升观看体验，有助于完播</span>
        </div>
        <button type="button" class="smart-generate-btn">智能生成章节</button>
      </div>
    `;

    document.querySelector<HTMLElement>(".add-box")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "d-modal creator-chapter-content";
      modal.innerHTML = `
        <video></video>
        <div class="chapter-list">
          <div class="chapter-items"></div>
        </div>
        <button type="button" class="d-button add-chapter-btn">添加章节</button>
        <button type="button" class="d-button confirm-button">保存章节</button>
      `;
      document.body.appendChild(modal);

      const itemsEl = modal.querySelector<HTMLElement>(".chapter-items")!;
      modal.querySelector<HTMLButtonElement>(".add-chapter-btn")!.addEventListener("click", () => {
        const item = document.createElement("div");
        item.className = "chapter-item";
        item.setAttribute("is-confirmed", "false");
        item.innerHTML = `
          <input class="time-field minutes-field" />
          <input class="time-field" />
          <input class="title-field" maxlength="11" />
        `;
        itemsEl.appendChild(item);
      });

      modal.querySelector<HTMLButtonElement>(".confirm-button")!.addEventListener("click", () => {
        savedRows = Array.from(itemsEl.querySelectorAll<HTMLElement>(".chapter-item")).map((it) => {
          const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
          return {
            time: `${tfs[0].value}:${tfs[1].value}`,
            title: it.querySelector<HTMLInputElement>(".title-field")!.value,
          };
        });
        // Immediately show a visible "保存成功" toast while the modal closes asynchronously 30ms later
        const toast = document.createElement("div");
        toast.className = "d-toast";
        toast.textContent = "保存成功";
        document.body.appendChild(toast);
        setTimeout(() => {
          modal.remove();
        }, 30);
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        chapters: [
          { time: "00:00", title: "引言" },
          { time: "01:32", title: "大气的组成" },
        ],
      },
    });

    const report = await xiaohongshuAdapter.fill({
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

    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(chStep?.message).toContain("已填充并保存 2 个小红书视频章节");
    expect(savedRows).toEqual([
      { time: "00:00", title: "引言" },
      { time: "01:32", title: "大气的组成" },
    ]);
  });
});
