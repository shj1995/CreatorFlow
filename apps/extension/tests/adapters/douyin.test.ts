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
    // 抖音网页发布页没有原创声明开关：找不到时记为跳过，而不是每次都报警告
    const originalStep = report.steps.find((s) => s.step === "original");
    expect(originalStep?.status).toBe("skipped");
    expect(originalStep?.message).toContain("没有「声明原创」开关");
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

  it("prevents plain-text duplicate tags, offset-0 splice before last paragraph, and retry storms when Douyin #添加话题 collapses selection and ignores paste('\\n') (append_newline & append_inline)", async () => {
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
      constructor(
        type: string,
        init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: MockDataTransfer },
      ) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? null;
      }
    }
    (globalThis as unknown as Record<string, unknown>).DataTransfer = MockDataTransfer;
    (globalThis as unknown as Record<string, unknown>).ClipboardEvent = MockClipboardEvent;

    /**
     * Stateful ByteDance `editor-kit` (Slate) simulator reproducing all real live quirks of
     * `job-0f90aaddce1c`:
     * 1. Multi-paragraph `.ace-line` with `<span data-string="true">` + `<span data-enter="true">\u200B</span>`.
     * 2. Lone `paste("\n")` is ignored; `keydown("Enter")` splits `.ace-line` at current DOM selection.
     * 3. Clicking `#添加话题` appends `#` to the last `.ace-line` AND collapses `window.getSelection()`
     *    back to offset 0 of that `.ace-line` (reproducing the Chrome Live-Range / background-tab bug!).
     * 4. `paste(text)` inserts strictly at the CURRENT `window.getSelection()` point (not blindly at end!).
     * 5. A stale hidden `.mention-suggest-mount-dom` exists in DOM before the live visible popup.
     */
    const mountRealisticDouyinEditorKit = (opts: {
      rpcMode:
        | "exact_suggest"
        | "space_commit"
        | "enter_commit_with_newline"
        | "fail_first_then_cleanup"
        | "stuck_uncleanable";
    }) => {
      document.body.innerHTML = `
        <div class="mention-suggest-mount-dom" style="display:none"></div>
        <div class="zone-container editor-kit-container" data-slate-editor="true" contenteditable="true"></div>
        <div class="toolbar-comp-button-container-FoZUGL">
          <div class="toolbar-button-spPS4r">#添加话题</div>
        </div>
        <button type="button" id="dy-pub">发布</button>
      `;

      const editor = document.querySelector<HTMLElement>(".zone-container")!;
      const tagBtn = document.querySelector<HTMLElement>(".toolbar-button-spPS4r")!;
      let pasteCount = 0;
      let btnClickCount = 0;
      const failFirstSeen = new Set<string>();

      const makeAceLine = (text = ""): HTMLElement => {
        const line = document.createElement("div");
        line.className = "ace-line";
        const inner = document.createElement("div");
        if (text) {
          const span = document.createElement("span");
          span.setAttribute("data-string", "true");
          span.textContent = text;
          inner.appendChild(span);
        }
        const enter = document.createElement("span");
        enter.setAttribute("data-string", "true");
        enter.setAttribute("data-enter", "true");
        enter.textContent = "\u200B";
        inner.appendChild(enter);
        line.appendChild(inner);
        return line;
      };

      const collapseSelToStartOfLine = (line: HTMLElement) => {
        const inner = line.firstElementChild as HTMLElement;
        const firstText = inner.querySelector<HTMLElement>('span[data-string="true"]')?.firstChild;
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        if (firstText) {
          range.setStart(firstText, 0);
        } else {
          range.setStart(inner, 0);
        }
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      };

      const clearActiveSuggest = () => {
        document.querySelectorAll<HTMLElement>(".mention-suggest-mount-dom").forEach((m) => {
          if (m.style.display !== "none") m.remove();
        });
      };

      const commitHashInLastLine = (pickedTag: string, addTrailingSpace = true) => {
        const lastLine = editor.querySelector<HTMLElement>(".ace-line:last-child");
        if (!lastLine) return;
        const inner = lastLine.firstElementChild as HTMLElement;
        const enter = inner.querySelector<HTMLElement>('span[data-enter="true"]')!;
        // Remove the trailing `#<pickedTag>` text from the last text span(s)
        const nonEnterSpans = Array.from(
          inner.querySelectorAll<HTMLElement>(':scope > span[data-string="true"]:not([data-enter="true"])'),
        );
        const lastSpan = nonEnterSpans[nonEnterSpans.length - 1];
        if (lastSpan) {
          const cleaned = (lastSpan.textContent ?? "").replace(
            new RegExp(`#${pickedTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`),
            "",
          );
          if (cleaned.length === 0) {
            lastSpan.remove();
          } else {
            lastSpan.textContent = cleaned;
          }
        }
        const pill = document.createElement("div");
        pill.setAttribute("data-mention", "#");
        pill.innerHTML = `<span data-string="true">#${pickedTag}</span>`;
        inner.insertBefore(pill, enter);
        if (addTrailingSpace) {
          const sp = document.createElement("span");
          sp.setAttribute("data-string", "true");
          sp.textContent = " ";
          inner.insertBefore(sp, enter);
        }
        clearActiveSuggest();
      };

      const mountActiveSuggest = (items: string[]) => {
        clearActiveSuggest();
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
            commitHashInLastLine(picked, true);
          });
        });
      };

      tagBtn.addEventListener("click", () => {
        btnClickCount++;
        const lastLine = editor.querySelector<HTMLElement>(".ace-line:last-child");
        if (!lastLine) return;
        const inner = lastLine.firstElementChild as HTMLElement;
        const enter = inner.querySelector<HTMLElement>('span[data-enter="true"]')!;
        const existingText = (lastLine.textContent ?? "").replace(/\u200B/g, "");
        const hashSpan = document.createElement("span");
        hashSpan.setAttribute("data-string", "true");
        hashSpan.textContent =
          existingText.length > 0 && !/\s$/.test(existingText) ? " #" : "#";
        inner.insertBefore(hashSpan, enter);
        // CRITICAL LIVE QUIRK: re-rendering `.ace-line` collapses DOM selection to OFFSET 0!
        collapseSelToStartOfLine(lastLine);
        if (opts.rpcMode !== "space_commit") {
          mountActiveSuggest(["热点", "热点新闻事件"]);
        }
      });

      editor.addEventListener("keydown", (ev) => {
        const lastLine = editor.querySelector<HTMLElement>(".ace-line:last-child");
        if (!lastLine) return;
        const inner = lastLine.firstElementChild as HTMLElement;
        const lineText = (lastLine.textContent ?? "").replace(/\u200B/g, "");

        if (ev.key === " " && opts.rpcMode === "space_commit") {
          const m = lineText.match(/#([^\s#]+)$/);
          if (m) {
            ev.preventDefault();
            commitHashInLastLine(m[1], true);
          }
          return;
        }

        if (ev.key === "Enter") {
          if (opts.rpcMode === "enter_commit_with_newline") {
            const m = lineText.match(/#([^\s#]+)\s*$/);
            if (m) {
              commitHashInLastLine(m[1], true);
              editor.appendChild(makeAceLine(""));
              return;
            }
          }
          // Split `.ace-line` at current selection!
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && lastLine.contains(sel.anchorNode)) {
            const afterRange = document.createRange();
            afterRange.setStart(sel.anchorNode!, sel.anchorOffset);
            afterRange.setEnd(lastLine, lastLine.childNodes.length);
            const trailing = afterRange.toString().replace(/\u200B/g, "");
            if (trailing.length === 0) {
              const newLine = makeAceLine("");
              editor.appendChild(newLine);
              collapseSelToStartOfLine(newLine);
            } else {
              // Splitting mid-line moves trailing text to new line (would corrupt description if caret was at 0!)
              const newLine = makeAceLine(trailing);
              const firstSpan = inner.querySelector<HTMLElement>(
                'span[data-string="true"]:not([data-enter="true"])',
              );
              if (firstSpan) {
                firstSpan.textContent = (firstSpan.textContent ?? "").slice(
                  0,
                  Math.max(0, (firstSpan.textContent ?? "").length - trailing.length),
                );
              }
              editor.appendChild(newLine);
            }
          }
          return;
        }

        if (ev.key === "Backspace") {
          if (opts.rpcMode === "stuck_uncleanable") return;
          const lines = editor.querySelectorAll<HTMLElement>(".ace-line");
          if (
            lines.length > 1 &&
            lineText.trim().length === 0 &&
            lastLine.querySelectorAll('[data-mention="#"]').length === 0
          ) {
            lastLine.remove();
            return;
          }
          // Delete 1 char from the last non-enter span
          const spans = Array.from(
            inner.querySelectorAll<HTMLElement>(':scope > span[data-string="true"]:not([data-enter="true"])'),
          );
          const lastSpan = spans[spans.length - 1];
          if (lastSpan && (lastSpan.textContent ?? "").length > 0) {
            const chars = Array.from(lastSpan.textContent ?? "");
            chars.pop();
            if (chars.length === 0) lastSpan.remove();
            else lastSpan.textContent = chars.join("");
          }
        }
      });

      editor.addEventListener("paste", (ev) => {
        pasteCount++;
        const text =
          (ev as unknown as MockClipboardEvent).clipboardData?.getData("text/plain") ?? "";
        ev.preventDefault();

        // Live Douyin quirk: lone `paste("\n")` does NOT split `.ace-line`!
        if (text === "\n") {
          return;
        }

        // Initial multi-line description replace when editor is empty
        if (editor.querySelectorAll(".ace-line").length === 0) {
          editor.innerHTML = "";
          for (const line of text.split("\n")) {
            editor.appendChild(makeAceLine(line));
          }
          return;
        }

        // Insert strictly at CURRENT DOM selection (reproducing offset-0 splice if caret wasn't rescued!)
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) return;
        const node = sel.anchorNode!;
        const offset = sel.anchorOffset;

        if (node.nodeType === Node.TEXT_NODE) {
          const parentEl = node.parentElement;
          if (parentEl?.getAttribute("data-enter") === "true") {
            const span = document.createElement("span");
            span.setAttribute("data-string", "true");
            span.textContent = text;
            parentEl.parentElement!.insertBefore(span, parentEl);
            const r = document.createRange();
            r.setStart(span.firstChild!, text.length);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
          } else {
            const cur = node.textContent ?? "";
            node.textContent = cur.slice(0, offset) + text + cur.slice(offset);
            const r = document.createRange();
            r.setStart(node, offset + text.length);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
          }
        } else {
          const lastLine = editor.querySelector<HTMLElement>(".ace-line:last-child")!;
          const inner = lastLine.firstElementChild as HTMLElement;
          const enter = inner.querySelector<HTMLElement>('span[data-enter="true"]')!;
          const span = document.createElement("span");
          span.setAttribute("data-string", "true");
          span.textContent = text;
          inner.insertBefore(span, enter);
        }

        // Check if last `.ace-line` now ends with `#<query>` -> fire async RPC suggest
        const lastLine = editor.querySelector<HTMLElement>(".ace-line:last-child")!;
        const cleanLine = (lastLine.textContent ?? "").replace(/\u200B/g, "");
        const m = cleanLine.match(/#([^\s#]+)$/);
        if (m && opts.rpcMode === "exact_suggest") {
          const query = m[1];
          setTimeout(() => {
            mountActiveSuggest([query, `${query}讲解`]);
          }, 15);
        } else if (m && opts.rpcMode === "fail_first_then_cleanup") {
          const query = m[1];
          if (failFirstSeen.has(query)) {
            setTimeout(() => {
              mountActiveSuggest([query]);
            }, 15);
          } else {
            failFirstSeen.add(query);
          }
        }
      });

      const getLinesWithoutPills = () =>
        Array.from(editor.querySelectorAll<HTMLElement>(".ace-line")).map((line) => {
          const clone = line.cloneNode(true) as HTMLElement;
          clone.querySelectorAll('[data-mention="#"]').forEach((p) => p.remove());
          return (clone.textContent ?? "").replace(/\u200B/g, "");
        });

      const getLineFullTexts = () =>
        Array.from(editor.querySelectorAll<HTMLElement>(".ace-line")).map((line) =>
          (line.textContent ?? "").replace(/\u200B/g, ""),
        );

      return {
        editor,
        getPills: () =>
          Array.from(editor.querySelectorAll<HTMLElement>('[data-mention="#"]')).map((p) =>
            p.textContent?.trim(),
          ),
        getLinesWithoutPills,
        getLineFullTexts,
        getCounts: () => ({ pasteCount, btnClickCount }),
      };
    };

    try {
      const geoDesc =
        "第一段：大气的组成与干洁空气成分。\n结尾两张表做小结，有课堂小测，下节课讲大气受热过程和大气运动。";
      const geoTags = [
        "高中地理",
        "必修一",
        "大气的组成和垂直分层",
        "地理知识讲解",
        "人教版",
      ];

      // 1. `append_newline` (default): reproduces exact `job-0f90aaddce1c` work
      const h1 = mountRealisticDouyinEditorKit({ rpcMode: "exact_suggest" });
      const work1 = createTestWork({
        common: { ...createTestWork().common, description: geoDesc, tags: geoTags },
      });
      const rep1 = await douyinAdapter.fill({
        work: work1,
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_newline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });

      expect(rep1.steps.find((s) => s.step === "description")?.status).toBe("success");
      const tagStep1 = rep1.steps.find((s) => s.step === "tags");
      expect(tagStep1?.status).toBe("success");
      expect(h1.getPills()).toEqual([
        "#高中地理",
        "#必修一",
        "#大气的组成和垂直分层",
        "#地理知识讲解",
        "#人教版",
      ]);
      // Strictly 3 `.ace-line` blocks: para 1, para 2 (completely untouched!), and 1 single inline tag line!
      const lines1 = h1.getLineFullTexts();
      expect(lines1).toHaveLength(3);
      expect(lines1[0]).toBe("第一段：大气的组成与干洁空气成分。");
      expect(lines1[1]).toBe("结尾两张表做小结，有课堂小测，下节课讲大气受热过程和大气运动。");
      // ZERO plain-text tag duplicates anywhere (neither before 结尾两张表 nor next to #pills!)
      const plainOnly1 = h1.getLinesWithoutPills();
      expect(plainOnly1[1]).toBe(
        "结尾两张表做小结，有课堂小测，下节课讲大气受热过程和大气运动。",
      );
      expect(plainOnly1[2].trim()).toBe("");
      // Exactly 5 `#添加话题` clicks & 6 pastes (1 description + 5 tags — zero retry storm or double spaces!)
      expect(h1.getCounts().btnClickCount).toBe(5);
      expect(h1.getCounts().pasteCount).toBe(6);

      // 2. `append_inline`: tags stay strictly AFTER `结尾两张表做小结...` (NEVER spliced at offset 0!)
      const h2 = mountRealisticDouyinEditorKit({ rpcMode: "exact_suggest" });
      const rep2 = await douyinAdapter.fill({
        work: work1,
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_inline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });

      expect(rep2.steps.find((s) => s.step === "tags")?.status).toBe("success");
      expect(h2.getPills()).toEqual([
        "#高中地理",
        "#必修一",
        "#大气的组成和垂直分层",
        "#地理知识讲解",
        "#人教版",
      ]);
      const lines2 = h2.getLineFullTexts();
      expect(lines2).toHaveLength(2);
      expect(
        lines2[1].startsWith(
          "结尾两张表做小结，有课堂小测，下节课讲大气受热过程和大气运动。",
        ),
      ).toBe(true);
      // Stripping pills leaves ONLY the untouched description paragraph + spaces (zero duplicate tag text!)
      expect(h2.getLinesWithoutPills()[1].trim()).toBe(
        "结尾两张表做小结，有课堂小测，下节课讲大气受热过程和大气运动。",
      );

      // 3. Space-key inline commit fallback (offline/custom tags with no dropdown popup -> fast, inline, zero duplicates!)
      const h3 = mountRealisticDouyinEditorKit({ rpcMode: "space_commit" });
      const rep3 = await douyinAdapter.fill({
        work: createTestWork({
          common: {
            ...createTestWork().common,
            description: "正文段落",
            tags: ["冷门地理话题", "自建标签二"],
          },
        }),
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_newline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });
      expect(rep3.steps.find((s) => s.step === "tags")?.status).toBe("success");
      expect(h3.getPills()).toEqual(["#冷门地理话题", "#自建标签二"]);
      expect(h3.getLineFullTexts()).toHaveLength(2);
      expect(h3.getLinesWithoutPills()[1].trim()).toBe("");

      // 4. Enter fallback stray-newline collapse: if Enter commits pill + creates an extra empty `.ace-line`,
      //    Backspace collapses the stray empty line so tags remain on ONE tag line with zero duplicates!
      const h4 = mountRealisticDouyinEditorKit({ rpcMode: "enter_commit_with_newline" });
      const rep4 = await douyinAdapter.fill({
        work: createTestWork({
          common: {
            ...createTestWork().common,
            description: "章节小结正文",
            tags: ["高中地理", "必修一"],
          },
        }),
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_newline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });
      expect(rep4.steps.find((s) => s.step === "tags")?.status).toBe("success");
      expect(h4.getPills()).toEqual(["#高中地理", "#必修一"]);
      expect(h4.getLineFullTexts()).toHaveLength(2);
      expect(h4.getLinesWithoutPills()[1].trim()).toBe("");

      // 5. Cleanup-gated retry: when attempt 1 fails leaving uncommitted `#高中地理`, cleanup erases
      //    the uncommitted tail before attempt 2 succeeds -> ZERO duplicate plain text!
      const h5 = mountRealisticDouyinEditorKit({ rpcMode: "fail_first_then_cleanup" });
      const rep5 = await douyinAdapter.fill({
        work: createTestWork({
          common: {
            ...createTestWork().common,
            description: "地理正文",
            tags: ["高中地理", "人教版"],
          },
        }),
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_newline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });
      expect(rep5.steps.find((s) => s.step === "tags")?.status).toBe("success");
      expect(h5.getPills()).toEqual(["#高中地理", "#人教版"]);
      expect(h5.getLinesWithoutPills()[0]).toBe("地理正文");
      expect(h5.getLinesWithoutPills()[1].trim()).toBe("");

      // 6. Uncleanable failure guard: if attempt 1 leaves uncommitted `#卡住标签` and editor ignores
      //    cleanup, NEVER blindly retry and duplicate plain text!
      const h6 = mountRealisticDouyinEditorKit({ rpcMode: "stuck_uncleanable" });
      const rep6 = await douyinAdapter.fill({
        work: createTestWork({
          common: {
            ...createTestWork().common,
            description: "正文",
            tags: ["卡住标签"],
          },
        }),
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: true,
          fillTags: true,
          tagPlacement: "append_newline",
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });
      expect(rep6.steps.find((s) => s.step === "tags")?.status).toBe("warning");
      expect(h6.getCounts().btnClickCount).toBe(1);
      const full6 = h6.getLineFullTexts().join("\n");
      expect(full6.match(/卡住标签/g)?.length).toBe(1);
    } finally {
      (globalThis as unknown as Record<string, unknown>).ClipboardEvent = origClipboardEvent;
      (globalThis as unknown as Record<string, unknown>).DataTransfer = origDataTransfer;
    }
  });
  it("waits for the slow hashtag RPC to replace the stale 热点 list before committing (never presses Enter/Space on the stale list)", async () => {
    setDomEngineFastMode(false);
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
      let rpcResolved = false;
      let commitKeysBeforeResults = 0;

      const mountSuggest = (items: string[]) => {
        document.querySelectorAll(".mention-suggest-mount-dom").forEach((n) => n.remove());
        const mount = document.createElement("div");
        mount.className = "mention-suggest-mount-dom";
        mount.innerHTML = items
          .map(
            (name) =>
              `<div class="tag-hash-o0tpyE"><span class="tag-hash-view-name-DwMEe8">${name}</span></div>`,
          )
          .join("");
        document.body.appendChild(mount);
        mount.querySelectorAll<HTMLElement>(".tag-hash-o0tpyE").forEach((item) => {
          item.addEventListener("click", () => {
            const pill = document.createElement("div");
            pill.setAttribute("data-mention", "#");
            pill.textContent = `#${item.textContent!.trim()}`;
            editor.appendChild(pill);
            mentionMode = false;
            mount.remove();
          });
        });
      };

      tagBtn.addEventListener("click", () => {
        mentionMode = true;
        mountSuggest(["热点", "热点新闻事件"]);
      });
      editor.addEventListener("keydown", (ev) => {
        const key = (ev as KeyboardEvent).key;
        if ((key === "Enter" || key === " ") && !rpcResolved) commitKeysBeforeResults++;
      });
      editor.addEventListener("paste", (ev) => {
        ev.preventDefault();
        const text = (ev as unknown as MockClipboardEvent).clipboardData?.getData("text/plain") ?? "";
        if (!mentionMode || !text.trim()) return;
        const query = text.trim();
        // Slow network: search RPC takes 2.6s (longer than the old fixed 2.2s wait)
        setTimeout(() => {
          rpcResolved = true;
          if (mentionMode) mountSuggest([`${query}知识`, query]);
        }, 2600);
      });

      const work = createTestWork({
        common: { ...createTestWork().common, description: "", tags: ["八年级地理"] },
      });
      const report = await douyinAdapter.fill({
        work,
        options: createFullFillOptions({
          uploadCover: false,
          fillTitle: false,
          fillDescription: false,
          fillTags: true,
          fillOriginal: false,
          fillChapters: false,
          fillExtra: false,
          fillSchedule: false,
        }),
        doc: document,
      });

      const pills = Array.from(editor.querySelectorAll('[data-mention="#"]')).map((e) => e.textContent);
      expect(pills).toEqual(["#八年级地理"]);
      expect(commitKeysBeforeResults).toBe(0);
      expect(report.steps.find((s) => s.step === "tags")?.status).toBe("success");
    } finally {
      (globalThis as unknown as Record<string, unknown>).ClipboardEvent = origClipboardEvent;
      (globalThis as unknown as Record<string, unknown>).DataTransfer = origDataTransfer;
    }
  }, 20000);

  it("injects the 3:4 cover into step 2's own upload area when step 1's selectArea stays mounted (hidden) in the 2-step wizard", async () => {
    let horizUploaded = "";
    let vertUploaded = "";
    let step1GotPortrait = false;

    document.body.innerHTML = `
      <div class="content-upload-new">
        <div class="coverControl-CjlzqC"><div class="cover-Jg3T4p">选择封面</div><div class="cover-tip-YkBvmu">横封面4:3</div></div>
        <div class="coverControl-CjlzqC"><div class="cover-Jg3T4p">选择封面</div><div class="cover-tip-YkBvmu">竖封面3:4</div></div>
      </div>
      <button type="button" id="dy-pub">发布</button>
    `;

    const openWizard = () => {
      const modal = document.createElement("div");
      modal.className = "dy-creator-content-modal";
      modal.innerHTML = `
        <div class="dy-creator-content-modal-body">
          <div class="steps-cgzd9T">
            <div class="step-dXVbPX step-active-aa"><span>设置横封面</span></div>
            <div class="step-dXVbPX"><span>设置竖封面</span></div>
          </div>
          <div class="selectArea-BCIYQD step1-area">
            <div class="semi-upload">点击上传文件<input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" /></div>
          </div>
          <div class="buttons-BoCvr4">
            <button type="button" class="semi-button finish-btn">完成</button>
            <button type="button" class="semi-button next-btn">设置竖封面</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      const body = modal.querySelector<HTMLElement>(".dy-creator-content-modal-body")!;
      const step1Input = modal.querySelector<HTMLInputElement>(".step1-area input")!;
      step1Input.addEventListener("change", () => {
        const name = step1Input.files?.[0]?.name ?? "";
        if (name.includes("3x4")) step1GotPortrait = true;
        else horizUploaded = name;
      });
      const nextBtn = modal.querySelector<HTMLButtonElement>(".next-btn")!;
      nextBtn.addEventListener("click", () => {
        // Step 2 renders its own selectArea AFTER the existing (now hidden) step-1 area, a bit later
        setTimeout(() => {
          modal.querySelector<HTMLElement>(".step1-area")!.hidden = true;
          const area2 = document.createElement("div");
          area2.className = "selectArea-XyZ123 step2-area";
          area2.innerHTML = `<div class="semi-upload">点击上传文件<input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" /></div>`;
          body.insertBefore(area2, modal.querySelector(".buttons-BoCvr4"));
          const step2Input = area2.querySelector<HTMLInputElement>("input")!;
          step2Input.addEventListener("change", () => {
            vertUploaded = step2Input.files?.[0]?.name ?? "";
          });
          nextBtn.remove();
        }, 5);
      });
      modal.querySelector<HTMLButtonElement>(".finish-btn")!.addEventListener("click", () => modal.remove());
    };

    document
      .querySelectorAll<HTMLElement>(".coverControl-CjlzqC .cover-Jg3T4p")
      .forEach((c) => c.addEventListener("click", openWizard));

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
      fourByThreeCoverAsset: createDummyImageAsset("lesson-4x3.jpg"),
      portraitCoverAsset: createDummyImageAsset("lesson-3x4.png"),
      doc: document,
    });

    expect(report.steps.find((s) => s.step === "cover")?.status).toBe("success");
    expect(horizUploaded).toBe("lesson-4x3.jpg");
    expect(vertUploaded).toBe("lesson-3x4.png");
    expect(step1GotPortrait).toBe(false);
  });

  /**
   * Live-like dual-cover wizard: one shared upload area, `设置竖封面` disabled while step 1 is
   * processing, and the page cards showing whatever the modal applied on 完成.
   * `ignoreFirstHorizontal`: the first time, Douyin drops the step-1 upload and keeps its
   * auto-picked frame of the 16:9 video on the 横封面 card.
   */
  const mountDouyinCoverWizard = (opts: { processingMs: number; ignoreFirstHorizontal?: boolean }) => {
    const state = { horizUploads: [] as string[], vertUploads: [] as string[], opens: 0 };
    document.body.innerHTML = `
      <div class="content-upload-new">
        <div class="coverControl-CjlzqC"><div class="cover-Jg3T4p"><img class="h-img" src="https://p3.douyinpic.com/auto-frame-16x9.jpeg" /></div><div class="cover-tip-YkBvmu">横封面4:3</div></div>
        <div class="coverControl-CjlzqC"><div class="cover-Jg3T4p"><img class="v-img" src="https://p3.douyinpic.com/auto-frame-3x4.jpeg" /></div><div class="cover-tip-YkBvmu">竖封面3:4</div></div>
      </div>
      <button type="button" id="dy-pub">发布</button>
    `;
    const openWizard = () => {
      state.opens += 1;
      const dropHorizontal = Boolean(opts.ignoreFirstHorizontal) && state.opens === 1;
      let step: "horiz" | "vert" = "horiz";
      let pendingH = "";
      let pendingV = "";
      const modal = document.createElement("div");
      modal.className = "dy-creator-content-modal";
      modal.innerHTML = `
        <div class="dy-creator-content-modal-body">
          <div class="selectArea-BCIYQD"><div class="semi-upload">点击上传文件<input class="semi-upload-hidden-input" type="file" accept="image/png,image/jpeg" /></div></div>
          <div class="buttons-BoCvr4">
            <button type="button" class="semi-button finish-btn">完成</button>
            <button type="button" class="semi-button next-btn">设置竖封面</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      const input = modal.querySelector<HTMLInputElement>("input")!;
      const nextBtn = modal.querySelector<HTMLButtonElement>(".next-btn")!;
      input.addEventListener("change", () => {
        const name = input.files?.[0]?.name ?? "";
        if (step === "horiz") {
          state.horizUploads.push(name);
          if (!dropHorizontal) pendingH = name;
          nextBtn.disabled = true;
          setTimeout(() => {
            nextBtn.disabled = false;
          }, opts.processingMs);
        } else {
          state.vertUploads.push(name);
          pendingV = name;
        }
      });
      nextBtn.addEventListener("click", () => {
        step = "vert";
        nextBtn.remove();
      });
      modal.querySelector<HTMLButtonElement>(".finish-btn")!.addEventListener("click", () => {
        if (pendingH) document.querySelector<HTMLImageElement>(".h-img")!.src = `blob:https://creator.douyin.com/${pendingH}`;
        if (pendingV) document.querySelector<HTMLImageElement>(".v-img")!.src = `blob:https://creator.douyin.com/${pendingV}`;
        modal.remove();
      });
    };
    document
      .querySelectorAll<HTMLElement>(".coverControl-CjlzqC .cover-Jg3T4p")
      .forEach((c) => c.addEventListener("click", openWizard));
    return state;
  };

  const fillDouyinCoversOnly = () =>
    douyinAdapter.fill({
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
      fourByThreeCoverAsset: createDummyImageAsset("lesson-4x3.jpg"),
      landscapeCoverAsset: createDummyImageAsset("lesson-16x9.jpg"),
      portraitCoverAsset: createDummyImageAsset("lesson-3x4.png"),
      doc: document,
    });

  it("waits for 设置竖封面 to become enabled before switching steps, so the 3:4 file never lands in the 横封面 slot", async () => {
    const state = mountDouyinCoverWizard({ processingMs: 60 });

    const report = await fillDouyinCoversOnly();

    expect(report.steps.find((s) => s.step === "cover")?.status).toBe("success");
    expect(state.horizUploads).toEqual(["lesson-4x3.jpg"]);
    expect(state.vertUploads).toEqual(["lesson-3x4.png"]);
    expect(document.querySelector<HTMLImageElement>(".h-img")!.src).toContain("lesson-4x3.jpg");
  });

  it("redoes the covers once when the 横封面4:3 card still shows Douyin's auto-picked video frame after 完成", async () => {
    const state = mountDouyinCoverWizard({ processingMs: 5, ignoreFirstHorizontal: true });

    const report = await fillDouyinCoversOnly();

    const cover = report.steps.find((s) => s.step === "cover");
    expect(cover?.status).toBe("success");
    expect(cover?.message).toContain("横封面首次未生效，已自动重传");
    expect(state.opens).toBe(2);
    expect(state.horizUploads).toEqual(["lesson-4x3.jpg", "lesson-4x3.jpg"]);
    expect(document.querySelector<HTMLImageElement>(".h-img")!.src).toContain("lesson-4x3.jpg");
    expect(document.querySelector<HTMLImageElement>(".v-img")!.src).toContain("lesson-3x4.png");
  });
});
