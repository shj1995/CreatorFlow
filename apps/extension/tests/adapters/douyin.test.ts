import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { douyinAdapter } from "../../src/content/adapters/douyin";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";
import {
  createDummyImageAsset,
  createFullFillOptions,
  createTestWork,
} from "../fixtures/mock-work";
import { mountDouyinDom } from "../fixtures/platform-doms";

describe("douyinAdapter", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  it("fills all Douyin fields end-to-end (cover crop, title, ProseMirror description + #topics autocomplete, original, collection, POI, permissions, chapters, schedule) and NEVER clicks publish", async () => {
    const domState = mountDouyinDom(document);
    const work = createTestWork({
      common: {
        ...createTestWork().common,
        title: "CreatorFlow多平台一键发布演示", // <= 30 chars
      },
    });
    const progressSteps: string[] = [];

    const report = await douyinAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("douyin-3x4.png"),
      onStepProgress: (s) => progressSteps.push(s.step),
      doc: document,
    });

    expect(report.platform).toBe("douyin");
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(progressSteps).toEqual(report.steps.map((s) => s.step));

    expect(domState.uploadedCoverName).toBe("douyin-3x4.png");
    expect(domState.cropConfirmed).toBe(true);
    expect(domState.titleTracker.getReactState()).toBe("CreatorFlow多平台一键发布演示");
    expect(domState.getEditorText()).toContain(work.common.description);
    // Max 5 topics on Douyin
    expect(domState.selectedTopics).toEqual(work.common.tags.slice(0, 5));
    expect(domState.originalEnabled).toBe(true);
    expect(domState.selectedCollection).toBe("效率神器合集");
    expect(domState.selectedLocation).toBe("上海市·静安区");
    expect(domState.allowDownload).toBe(true);
    expect(domState.visibility).toBe("public");
    expect(domState.getChapters()).toEqual(work.common.chapters);
    expect(domState.scheduleEnabled).toBe(true);
    expect(domState.getScheduleDate()).toBe("2026-12-05");
    expect(domState.getScheduleTime()).toBe("18:30");

    // NEVER click 发布!
    expect(domState.publishClicks).toBe(0);
  });

  it("safely truncates >30-char Douyin titles with warning while filling remaining steps", async () => {
    const domState = mountDouyinDom(document, { chaptersAvailable: false, partialDom: true });
    const longTitle = "这是一个超级长的抖音视频标题测试用来验证超过三十个字符会被自动安全截断并且不会崩溃";
    const work = createTestWork({
      common: {
        ...createTestWork().common,
        title: longTitle,
      },
    });

    const report = await douyinAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("douyin-cover.png"),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    const filledTitle = domState.titleTracker.getReactState();
    expect(Array.from(filledTitle).length).toBe(30);
    expect(report.steps.find((s) => s.step === "title")?.status).toBe("warning");
    expect(domState.getEditorText()).toContain(work.common.description);
    expect(domState.selectedTopics.length).toBe(5);
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("warning");
    expect(domState.publishClicks).toBe(0);
  });

  it("supports customSelectors override cleanly without clicking publish", async () => {
    document.body.innerHTML = `
      <input id="dy-custom-title" />
      <div id="dy-custom-editor" contenteditable="true"></div>
      <button type="button" id="dy-pub">发布作品</button>
    `;
    const pubSpy = vi.fn();
    document.getElementById("dy-pub")!.addEventListener("click", pubSpy);

    const work = createTestWork({
      common: { ...createTestWork().common, title: "抖音自定义选择器标题" },
    });

    const report = await douyinAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      customSelectors: {
        title: "#dy-custom-title",
        description: "#dy-custom-editor",
      },
      doc: document,
    });

    expect(document.querySelector<HTMLInputElement>("#dy-custom-title")!.value).toBe(
      "抖音自定义选择器标题",
    );
    expect(document.querySelector<HTMLElement>("#dy-custom-editor")!.textContent).toContain(
      work.common.description,
    );
    expect(document.querySelector<HTMLElement>("#dy-custom-editor")!.textContent).toContain(
      "#效率工具",
    );
    expect(report.steps.find((s) => s.step === "title")?.selectorUsed).toBe("#dy-custom-title");
    expect(pubSpy).not.toHaveBeenCalled();
  });

  it("ALWAYS appends #tags at the END on ProseMirror multi-paragraph editors and handles hidden .semi-switch / broken switch honestly", async () => {
    mountDouyinDom(document, { partialDom: true });
    const editor = document.querySelector<HTMLElement>(".zone-container")!;
    editor.innerHTML = `<p>旧占位</p>`;

    // Mount Semi Design .semi-switch with CSS-hidden checkbox
    const origRow = document.createElement("div");
    origRow.className = "original-row";
    origRow.innerHTML = `
      <span>声明原创</span>
      <div class="semi-switch" role="switch" aria-checked="false">
        <input type="checkbox" style="opacity:0;width:0px;height:0px" />
      </div>
    `;
    let semiChecked = false;
    const semiSwitch = origRow.querySelector<HTMLElement>(".semi-switch")!;
    const semiCb = origRow.querySelector<HTMLInputElement>("input")!;
    semiSwitch.addEventListener("click", () => {
      semiChecked = !semiChecked;
      semiCb.checked = semiChecked;
      semiSwitch.setAttribute("aria-checked", String(semiChecked));
      semiSwitch.classList.toggle("semi-switch-checked", semiChecked);
    });
    document.body.appendChild(origRow);

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        title: "抖音多段落测试标题",
        description: "第一段抖音文案\n第二段抖音文案",
        tags: ["效率工具", "抖音创作"],
      },
    });

    const report = await douyinAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillChapters: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    const paragraphs = Array.from(editor.querySelectorAll("p")).map((p) => p.textContent ?? "");
    expect(paragraphs[0]).toBe("第一段抖音文案");
    expect(paragraphs[1]).toBe("第二段抖音文案");
    expect(paragraphs[2]).toContain("#效率工具");
    expect(paragraphs[2]).toContain("#抖音创作");
    expect((editor.textContent ?? "").startsWith("#")).toBe(false);
    expect(semiChecked).toBe(true);
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("success");

    // Broken / unresponsive switch honestly reports warning
    origRow.innerHTML = `<span>声明原创</span><button type="button" role="switch" aria-checked="false" class="semi-switch"></button>`;
    const repBroken = await douyinAdapter.fill({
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
    expect(repBroken.steps.find((s) => s.step === "original")?.status).toBe("warning");
  });

  it("handles real live Douyin dual-cover 2-step modal (ignores hidden payVideo 商品封面 & AI reference inputs, uploads both 横封面4:3 & 竖封面3:4, clicks 完成)", async () => {
    let payVideoTouched = false;
    let aiRefTouched = false;
    let horizUploaded = "";
    let vertUploaded = "";
    let finished = false;
    let activeStep: "horiz" | "vert" = "horiz";

    document.body.innerHTML = `
      <div class="payVideoContainer-lgeFvX" hidden>
        <div class="subItemWrapper-WxHKT6">
          <span>商品封面</span>
          <input class="upload-btn-input-UY_qeY" type="file" accept="image/png,image/jpeg,image/jpg" />
        </div>
      </div>
      <div class="content-upload-new">
        <div class="coverControl-CjlzqC">
          <div class="cover-Jg3T4p">选择封面</div>
          <div class="cover-tip-YkBvmu">横封面4:3</div>
        </div>
        <div class="coverControl-CjlzqC">
          <div class="cover-Jg3T4p">选择封面</div>
          <div class="cover-tip-YkBvmu">竖封面3:4</div>
        </div>
      </div>
      <button type="button" id="dy-pub">发布</button>
    `;

    document.querySelector<HTMLInputElement>(".upload-btn-input-UY_qeY")!.addEventListener("change", () => {
      payVideoTouched = true;
    });

    const openCoverModal = (initial: "horiz" | "vert") => {
      activeStep = initial;
      const modal = document.createElement("div");
      modal.className = "dy-creator-content-modal";
      modal.innerHTML = `
        <div class="dy-creator-content-modal-body">
          <div class="steps-cgzd9T">
            <div class="step-dXVbPX"><span>设置横封面</span></div>
            <div class="step-dXVbPX"><span>设置竖封面</span></div>
          </div>
          <div class="ai-ref-panel">
            <div class="semi-upload">
              <input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" />
            </div>
          </div>
          <div class="selectArea-BCIYQD">
            <div class="semi-upload upload-BvM5FF">
              点击上传文件或拖拽文件到这里
              <input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" />
            </div>
          </div>
          <div class="buttons-BoCvr4">
            <button type="button" class="semi-button secondary-zU1YLr">完成</button>
            <button type="button" class="semi-button primary-RstHX_">设置竖封面</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.querySelector<HTMLInputElement>(".ai-ref-panel input")!.addEventListener("change", () => {
        aiRefTouched = true;
      });
      const realInput = modal.querySelector<HTMLInputElement>(".selectArea-BCIYQD input")!;
      realInput.addEventListener("change", () => {
        const name = realInput.files?.[0]?.name ?? "";
        if (activeStep === "horiz") horizUploaded = name;
        else vertUploaded = name;
      });
      modal.querySelector<HTMLButtonElement>(".primary-RstHX_")!.addEventListener("click", () => {
        activeStep = "vert";
      });
      modal.querySelector<HTMLButtonElement>(".secondary-zU1YLr")!.addEventListener("click", () => {
        finished = true;
        modal.remove();
      });
    };

    const cards = document.querySelectorAll<HTMLElement>(".coverControl-CjlzqC .cover-Jg3T4p");
    cards[0].addEventListener("click", () => openCoverModal("horiz"));
    cards[1].addEventListener("click", () => openCoverModal("vert"));

    const report = await douyinAdapter.fill({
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
      landscapeCoverAsset: createDummyImageAsset("lesson2-16x9.jpg"),
      portraitCoverAsset: createDummyImageAsset("lesson2-3x4.png"),
      doc: document,
    });

    const coverStep = report.steps.find((s) => s.step === "cover");
    expect(coverStep?.status).toBe("success");
    expect(payVideoTouched).toBe(false);
    expect(aiRefTouched).toBe(false);
    expect(horizUploaded).toBe("lesson2-16x9.jpg");
    expect(vertUploaded).toBe("lesson2-3x4.png");
    expect(finished).toBe(true);
    expect(document.querySelector(".dy-creator-content-modal-body")).toBeNull();
  });

  it("handles real live Douyin editor-kit (Slate) description + strictly top 5 #话题 pills via #添加话题 & .mention-suggest-mount-dom (ignoring default 热点 list)", async () => {
    // Polyfill ClipboardEvent & DataTransfer for jsdom so the exact Chrome paste path is exercised
    const origClipboardEvent = globalThis.ClipboardEvent;
    const origDataTransfer = globalThis.DataTransfer;
    class MockDataTransfer {
      private store = new Map<string, string>();
      setData(type: string, val: string) {
        this.store.set(type, val);
      }
      getData(type: string) {
        return this.store.get(type) ?? "";
      }
    }
    class MockClipboardEvent extends Event {
      clipboardData: MockDataTransfer | null;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: MockDataTransfer }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? null;
      }
    }
    (globalThis as unknown as Record<string, unknown>).DataTransfer = MockDataTransfer;
    (globalThis as unknown as Record<string, unknown>).ClipboardEvent = MockClipboardEvent;

    try {
      document.body.innerHTML = `
        <div class="zone-container editor-kit-container" data-slate-editor="true" contenteditable="true"></div>
        <div class="toolbar-comp-button-container-FoZUGL">
          <div class="toolbar-button-spPS4r">#添加话题</div>
        </div>
        <button type="button" id="dy-pub">发布</button>
      `;

      const editor = document.querySelector<HTMLElement>(".zone-container")!;
      const tagBtn = document.querySelector<HTMLElement>(".toolbar-button-spPS4r")!;
      let mentionMode = false;
      let typedTagQuery = "";

      const mountSuggest = (items: string[]) => {
        document.querySelectorAll(".mention-suggest-mount-dom").forEach((n) => n.remove());
        const mount = document.createElement("div");
        mount.className = "mention-suggest-mount-dom";
        mount.innerHTML = items
          .map(
            (name) => `
            <div class="tag-dVUDkJ tag-hash-o0tpyE">
              <div><span class="tag-hash-view-tag-DojbdU">#</span><span class="tag-hash-view-name-DwMEe8">${name}</span></div>
            </div>`,
          )
          .join("");
        document.body.appendChild(mount);
        mount.querySelectorAll<HTMLElement>(".tag-hash-o0tpyE").forEach((item) => {
          item.addEventListener("click", () => {
            const picked = item.querySelector(".tag-hash-view-name-DwMEe8")!.textContent!.trim();
            const line = editor.querySelector(".ace-line:last-child") ?? editor;
            const pill = document.createElement("div");
            pill.setAttribute("data-mention", "#");
            pill.textContent = `#${picked}`;
            line.appendChild(pill);
            mentionMode = false;
            typedTagQuery = "";
            mount.remove();
          });
        });
      };

      tagBtn.addEventListener("click", () => {
        mentionMode = true;
        typedTagQuery = "";
        // Douyin initially shows generic "热点" before RPC resolves!
        mountSuggest(["热点", "热点新闻事件"]);
      });

      editor.addEventListener("paste", (ev) => {
        const text = (ev as unknown as MockClipboardEvent).clipboardData?.getData("text/plain") ?? "";
        ev.preventDefault();
        if (mentionMode) {
          typedTagQuery += text;
          const query = typedTagQuery.trim();
          // Simulate async RPC returning exact match after 20ms
          setTimeout(() => {
            if (mentionMode && query) {
              mountSuggest([query, `${query}讲解`]);
            }
          }, 20);
          return;
        }
        if (text === "\n") {
          const line = document.createElement("div");
          line.className = "ace-line";
          line.innerHTML = `<span data-string="true" data-enter="true">\u200B</span>`;
          editor.appendChild(line);
          return;
        }
        // Replace description with Douyin-style `.ace-line` containing `\u200B` enter markers!
        editor.innerHTML = text
          .split("\n")
          .map(
            (l) =>
              `<div class="ace-line"><span data-string="true">${l}</span><span data-string="true" data-enter="true">\u200B</span></div>`,
          )
          .join("");
      });

      const work = createTestWork({
        common: {
          ...createTestWork().common,
          description: "第一段精讲\n第二段总结",
          tags: [
            "七年级数学",
            "初中数学",
            "有理数及其大小比较",
            "数学知识讲解",
            "人教版",
            "有理数",
            "数轴",
            "相反数",
            "绝对值",
          ],
        },
      });

      const report = await douyinAdapter.fill({
        work,
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });

      expect(report.steps.find((s) => s.step === "description")?.status).toBe("success");
      // Description must NOT be duplicated despite `\u200B` zero-width enter markers!
      const cleanText = (editor.textContent ?? "").replace(/\u200B/g, "");
      expect(cleanText.match(/第一段精讲/g)?.length).toBe(1);

      const tagStep = report.steps.find((s) => s.step === "tags");
      expect(tagStep?.status).toBe("success");
      expect(tagStep?.message).toContain("只取前 5 个");
      const pills = Array.from(editor.querySelectorAll('[data-mention="#"]')).map((e) =>
        e.textContent?.trim(),
      );
      expect(pills).toEqual([
        "#七年级数学",
        "#初中数学",
        "#有理数及其大小比较",
        "#数学知识讲解",
        "#人教版",
      ]);
    } finally {
      (globalThis as unknown as Record<string, unknown>).ClipboardEvent = origClipboardEvent;
      (globalThis as unknown as Record<string, unknown>).DataTransfer = origDataTransfer;
    }
  });

  it("handles real live Douyin 视频章节 modal (手动添加 -> 12-char UTF-16 title + 100-char desc -> 确定 -> 5s gap dedup -> 保存)", async () => {
    let savedChapters: Array<{ time: number; title: string; desc: string }> = [];
    let savedAbstract = "";

    document.body.innerHTML = `
      <div class="content-obt4oA">
        <div><div class="title-dS7kae"><span class="title-content-oaqcSp">视频章节</span></div></div>
        <div class="content-child-V0CB7w">
          <div class="container-pTOqHG">
            <div class="content-pfjQLZ">为进度条增加章节信息，让视频结构更清晰</div>
          </div>
        </div>
      </div>
      <button type="button" id="dy-pub">发布</button>
    `;

    document.querySelector<HTMLElement>(".content-pfjQLZ")!.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "dy-creator-content-modal-content";
      modal.innerHTML = `
        <video></video>
        <span class="timeTextBase-vr0DMp">00:00</span>
        <button type="button" class="semi-button primary-btn-yYoMPj">手动添加</button>
        <div class="inline-slot"></div>
        <div class="chapter-info-gNBvAr">
          <div class="abstract-wrapper-TKgbzC">
            <button type="button" class="semi-button add-abstract-button-BoeTzn">添加全文总结</button>
          </div>
          <div class="clear-btn-d_op0B disabled-YX5i3a">清空</div>
          <ul class="list-__zOO2"></ul>
        </div>
        <button type="button" class="semi-button cancel-btn-iyxdpC">取消</button>
        <button type="button" class="semi-button semi-button-disabled confirm-btn-JwJNCk" disabled>保存</button>
      `;
      document.body.appendChild(modal);

      const video = modal.querySelector<HTMLVideoElement>("video")!;
      Object.defineProperty(video, "duration", { value: 663, configurable: true });
      const inlineSlot = modal.querySelector<HTMLElement>(".inline-slot")!;
      const listEl = modal.querySelector<HTMLUListElement>(".list-__zOO2")!;
      const saveBtn = modal.querySelector<HTMLButtonElement>(".confirm-btn-JwJNCk")!;
      const manualBtn = modal.querySelector<HTMLButtonElement>(".primary-btn-yYoMPj")!;
      const records: Array<{ time: number; title: string; desc: string }> = [];

      modal.querySelector<HTMLButtonElement>(".add-abstract-button-BoeTzn")!.addEventListener("click", () => {
        const wrap = modal.querySelector<HTMLElement>(".abstract-wrapper-TKgbzC")!;
        wrap.innerHTML = `<div class="abstract-content-acOTGF"><textarea class="semi-input-textarea"></textarea></div>`;
      });

      manualBtn.addEventListener("click", () => {
        const curSec = Math.floor(video.currentTime || 0);
        if (records.some((r) => Math.abs(r.time - curSec) < 5)) return;
        inlineSlot.innerHTML = `
          <div class="input-mode-M5m4y6">
            <input type="text" placeholder="输入章节名" />
            <span class="input-suffix-Mpagiy">0/12</span>
            <textarea placeholder="输入章节简介"></textarea>
            <div class="textarea-suffix-LMb96T">0/100</div>
            <div class="cancel-btn-PHI9_f">取消</div>
            <div class="confirm-btn-UvJnwN btn-disabled-ks4GAK">确定</div>
          </div>
        `;
        const titleEl = inlineSlot.querySelector<HTMLInputElement>('input[placeholder="输入章节名"]')!;
        const descEl = inlineSlot.querySelector<HTMLTextAreaElement>('textarea[placeholder="输入章节简介"]')!;
        const okDiv = inlineSlot.querySelector<HTMLElement>(".confirm-btn-UvJnwN")!;
        titleEl.addEventListener("input", () => {
          const valid = titleEl.value.trim().length > 0 && titleEl.value.length <= 12;
          okDiv.classList.toggle("btn-disabled-ks4GAK", !valid);
        });
        okDiv.addEventListener("click", () => {
          if (okDiv.classList.contains("btn-disabled-ks4GAK")) return;
          records.push({ time: curSec, title: titleEl.value, desc: descEl.value });
          const li = document.createElement("li");
          li.className = "item-oRjaG5";
          li.textContent = `${curSec} ${titleEl.value}`;
          listEl.appendChild(li);
          saveBtn.disabled = false;
          saveBtn.classList.remove("semi-button-disabled");
          inlineSlot.innerHTML = "";
        });
      });

      saveBtn.addEventListener("click", () => {
        savedChapters = records;
        savedAbstract = modal.querySelector<HTMLTextAreaElement>(".abstract-content-acOTGF textarea")?.value ?? "";
        modal.remove();
      });
    });

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "七年级数学有理数整节精讲总结",
        chapters: [
          { time: "00:00", title: "🔥有理数分类与数轴三要素完整讲解" }, // >12 UTF-16 -> truncated <=12, full title in desc
          { time: "00:03", title: "3秒冲突测试" }, // <5s after 00:00 -> skipped!
          { time: "00:12", title: "相反数", description: "符号不同、到原点距离相等的两个数" },
          { time: "00:26", title: "绝对值", description: "数轴上表示数a的点与原点的距离" },
        ],
      },
    });

    const report = await douyinAdapter.fill({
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
    expect(chStep?.message).toContain("跳过 1 条");
    expect(savedAbstract).toBe("七年级数学有理数整节精讲总结");
    expect(savedChapters).toHaveLength(3);
    expect(savedChapters[0].time).toBe(0);
    expect(savedChapters[0].title.length).toBeLessThanOrEqual(12);
    expect(savedChapters[0].desc).toBe("🔥有理数分类与数轴三要素完整讲解");
    expect(savedChapters[1]).toEqual({
      time: 12,
      title: "相反数",
      desc: "符号不同、到原点距离相等的两个数",
    });
    expect(savedChapters[2]).toEqual({
      time: 26,
      title: "绝对值",
      desc: "数轴上表示数a的点与原点的距离",
    });
  });

  it("handles Douyin Edit-Mode (编辑封面) single-cover modals sequentially, preferring 4:3 cover + 3:4 portrait cover", async () => {
    let horizUploaded = "";
    let vertUploaded = "";
    let modalOpens = 0;

    document.body.innerHTML = `
      <div class="content-upload-new">
        <div class="coverControl-CjlzqC">
          <div class="cover-Jg3T4p">编辑封面</div>
          <div class="cover-tip-YkBvmu">横封面4:3</div>
        </div>
        <div class="coverControl-CjlzqC">
          <div class="cover-Jg3T4p">编辑封面</div>
          <div class="cover-tip-YkBvmu">竖封面3:4</div>
        </div>
      </div>
      <button type="button" id="dy-pub">发布</button>
    `;

    // Edit-mode modal has NO steps and NO "设置竖封面" button — only 取消 + 完成!
    const openEditModal = (slot: "horiz" | "vert") => {
      modalOpens++;
      const modal = document.createElement("div");
      modal.className = "dy-creator-content-modal";
      modal.innerHTML = `
        <div class="dy-creator-content-modal-body">
          <div class="selectArea-BCIYQD">
            <div class="semi-upload upload-BvM5FF">
              点击上传文件或拖拽文件到这里
              <input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" />
            </div>
          </div>
          <div class="buttons-BoCvr4">
            <button type="button" class="semi-button secondary-zU1YLr">取消</button>
            <button type="button" class="semi-button primary-RstHX_">完成</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      const input = modal.querySelector<HTMLInputElement>(".selectArea-BCIYQD input")!;
      input.addEventListener("change", () => {
        const name = input.files?.[0]?.name ?? "";
        if (slot === "horiz") horizUploaded = name;
        else vertUploaded = name;
      });
      modal.querySelector<HTMLButtonElement>(".primary-RstHX_")!.addEventListener("click", () => {
        modal.remove();
      });
    };

    const cards = document.querySelectorAll<HTMLElement>(".coverControl-CjlzqC .cover-Jg3T4p");
    cards[0].addEventListener("click", () => openEditModal("horiz"));
    cards[1].addEventListener("click", () => openEditModal("vert"));

    const report = await douyinAdapter.fill({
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
      fourByThreeCoverAsset: createDummyImageAsset("lesson2-4x3.jpg"),
      landscapeCoverAsset: createDummyImageAsset("lesson2-16x9.jpg"),
      portraitCoverAsset: createDummyImageAsset("lesson2-3x4.png"),
      doc: document,
    });

    const coverStep = report.steps.find((s) => s.step === "cover");
    expect(coverStep?.status).toBe("success");
    expect(modalOpens).toBe(2);
    // MUST prefer 4:3 over 16:9 for Douyin 横封面4:3!
    expect(horizUploaded).toBe("lesson2-4x3.jpg");
    expect(vertUploaded).toBe("lesson2-3x4.png");
    expect(document.querySelector(".dy-creator-content-modal-body")).toBeNull();
  });
});
