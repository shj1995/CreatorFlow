import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countGraphemes } from "@creatorflow/shared";
import { kuaishouAdapter } from "../../src/content/adapters/kuaishou";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";
import {
  createDummyImageAsset,
  createFullFillOptions,
  createTestWork,
} from "../fixtures/mock-work";
import { mountKuaishouDom } from "../fixtures/platform-doms";

describe("kuaishouAdapter (快手)", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  it("fills all Kuaishou fields end-to-end (portrait cover crop, description + max 4 #topics, cascader domain category, original protection, collection, location, visibility/download/duet, schedule) and NEVER clicks publish", async () => {
    const domState = mountKuaishouDom(document);
    const work = createTestWork();
    const progressSteps: string[] = [];

    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("ks-3x4.png"),
      onStepProgress: (s) => progressSteps.push(s.step),
      doc: document,
    });

    expect(report.platform).toBe("kuaishou");
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(progressSteps).toEqual(report.steps.map((s) => s.step));

    expect(domState.uploadedCoverName).toBe("ks-3x4.png");
    expect(domState.cropConfirmed).toBe(true);
    expect(domState.getEditorText()).toContain(work.common.description);
    // Max 4 topics on Kuaishou
    expect(domState.selectedTopics).toEqual(work.common.tags.slice(0, 4));
    const tagsStep = report.steps.find((s) => s.step === "tags");
    expect(tagsStep?.label).toContain("最多4个");
    expect(tagsStep?.message).toContain("上限 4 个");
    expect(domState.savedChapters).toEqual([
      { timeSec: 0, title: "痛点分析与开场" },
      { timeSec: 85, title: "五大平台一键填充演示" },
      { timeSec: 220, title: "外部 API 接入与总结" },
    ]);
    expect(domState.selectedCategory).toEqual(["科技数码", "软件教程"]);
    expect(domState.originalEnabled).toBe(true);
    expect(domState.selectedCollection).toBe("实用软件教程");
    expect(domState.selectedLocation).toBe("上海市");
    expect(domState.visibility).toBe("friends");
    expect(domState.allowDownload).toBe(true);
    // allowDuet started true and config sets it to false!
    expect(domState.allowDuet).toBe(false);
    expect(domState.scheduleEnabled).toBe(true);
    expect(domState.getScheduleValue()).toBe("2026-12-05T18:30");

    // NEVER click 发布!
    expect(domState.publishClicks).toBe(0);
  });

  it("truncates >500 char description with warning, caps #topics at 4, and gracefully degrades on partial DOM", async () => {
    const domState = mountKuaishouDom(document, { partialDom: true });
    const longDesc = "快".repeat(550);
    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: longDesc,
        tags: ["标签1", "标签2", "标签3", "标签4", "标签5", "标签6", "标签7"],
      },
    });

    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("ks-cover.png"),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    const descStep = report.steps.find((s) => s.step === "description");
    expect(descStep?.status).toBe("warning");
    expect(countGraphemes(domState.getEditorText().split(/\s+#/)[0])).toBeLessThanOrEqual(500);
    expect(domState.getEditorText().startsWith("#")).toBe(false);
    expect(domState.selectedTopics.length).toBe(4);
    expect(domState.selectedTopics).toEqual(["标签1", "标签2", "标签3", "标签4"]);
    expect(report.steps.find((s) => s.step === "category")?.status).toBe("warning");
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("warning");
    expect(domState.publishClicks).toBe(0);
  });

  it("supports customSelectors override cleanly", async () => {
    document.body.innerHTML = `
      <div id="ks-desc-override" contenteditable="true"></div>
      <button type="button" id="ks-pub">发布</button>
    `;
    const pubSpy = vi.fn();
    document.getElementById("ks-pub")!.addEventListener("click", pubSpy);

    const work = createTestWork();
    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      customSelectors: {
        description: "#ks-desc-override",
      },
      doc: document,
    });

    expect(document.querySelector<HTMLElement>("#ks-desc-override")!.textContent).toContain(
      work.common.description,
    );
    expect(document.querySelector<HTMLElement>("#ks-desc-override")!.textContent).toContain(
      "#效率工具",
    );
    expect(report.steps.find((s) => s.step === "description")?.selectorUsed).toBe("#ks-desc-override");
    expect(pubSpy).not.toHaveBeenCalled();
  });

  it("ALWAYS appends #tags strictly at the END on multi-paragraph Kuaishou editors (never index 0)", async () => {
    const domState = mountKuaishouDom(document, { partialDom: true });
    const editor = document.querySelector<HTMLElement>(".description-editor [contenteditable='true']")!;
    editor.innerHTML = `<p>占位</p>`;

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "快手第一段正文\n快手第二段正文",
        tags: ["快手创作", "软件教程"],
      },
    });

    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    const paragraphs = Array.from(editor.querySelectorAll("p")).map((p) => p.textContent ?? "");
    expect(paragraphs[0]).toBe("快手第一段正文");
    expect(paragraphs[1]).toBe("快手第二段正文");
    expect(paragraphs[2]).toContain("#快手创作");
    expect(paragraphs[2]).toContain("#软件教程");
    expect(domState.getEditorText().startsWith("#")).toBe(false);
    expect(domState.publishClicks).toBe(0);
  });

  it("handles live 2026 Kuaishou cover modal (ignoring phantom outer #main-tours input, switching to 上传封面 tab, clearing prior upload, clicking 确认 not 去编辑)", async () => {
    let phantomUploads = 0;
    let modalUploads: string[] = [];
    let editClicks = 0;
    let confirmClicks = 0;
    let hasExistingUpload = true;

    document.body.innerHTML = `
      <div id="main-tours">
        <input type="file" accept="image/png,image/jpeg" id="phantom-outer-img" style="display:none" />
      </div>
      <div class="_high-cover-editor_ps02t_1">
        <div class="_default-cover_ps02t_86">
          <div class="_cover-full-editor_ps02t_40">封面设置</div>
          <img src="blob:https://cp.kuaishou.com/default-frame" />
        </div>
      </div>
      <button type="button" id="ks-pub">发布</button>
    `;

    const phantom = document.getElementById("phantom-outer-img") as HTMLInputElement;
    phantom.addEventListener("change", () => phantomUploads++);

    const trigger = document.querySelector<HTMLElement>("._cover-full-editor_ps02t_40")!;
    trigger.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "ant-modal";
      modal.innerHTML = `
        <div class="_header_2t3fe_7">
          <span class="_header-title_2t3fe_14">
            <div class="_header-title-item_2t3fe_27 _header-title-item-active_2t3fe_34">封面截取</div>
            <div class="_header-title-item_2t3fe_27">上传封面</div>
          </span>
        </div>
        <div class="_body_slot"></div>
        <div class="_footer_1i0wh_126">
          <button type="button" class="ant-btn ant-btn-default _footer-btn_1i0wh_133"><span>确认</span></button>
          <button type="button" class="ant-btn ant-btn-primary _footer-btn_1i0wh_133"><span>去编辑</span></button>
        </div>
      `;

      const [tabFrame, tabUpload] = Array.from(
        modal.querySelectorAll<HTMLElement>("._header-title-item_2t3fe_27"),
      );
      const bodySlot = modal.querySelector<HTMLElement>("._body_slot")!;

      const mountUploadTab = () => {
        if (hasExistingUpload) {
          bodySlot.innerHTML = `
            <div class="_cropper-upload_1i0wh_29">
              <div class="_cutter_y1mcy_1"></div>
              <div class="_cropper-upload-clear_1i0wh_115">清空上传</div>
            </div>
          `;
          bodySlot.querySelector("._cropper-upload-clear_1i0wh_115")!.addEventListener("click", () => {
            hasExistingUpload = false;
            mountUploadTab();
          });
        } else {
          bodySlot.innerHTML = `
            <div class="_cropper-upload_1i0wh_29">
              <div class="_cropper-upload-upload_1i0wh_38">
                <input type="file" accept="image/png,image/jpeg" style="display:none" />
              </div>
            </div>
          `;
          const inp = bodySlot.querySelector<HTMLInputElement>('input[type="file"]')!;
          inp.addEventListener("change", () => {
            const f = inp.files?.[0];
            if (!f) return;
            modalUploads.push(f.name);
            bodySlot.innerHTML = `
              <div class="_cropper-upload_1i0wh_29">
                <div class="_cutter_y1mcy_1"></div>
                <div class="_cropper-upload-clear_1i0wh_115">清空上传</div>
              </div>
            `;
          });
        }
      };

      tabUpload.addEventListener("click", () => {
        tabFrame.classList.remove("_header-title-item-active_2t3fe_34");
        tabUpload.classList.add("_header-title-item-active_2t3fe_34");
        mountUploadTab();
      });

      const [btnConfirm, btnEdit] = Array.from(
        modal.querySelectorAll<HTMLButtonElement>("._footer_1i0wh_126 button"),
      );
      btnConfirm.addEventListener("click", () => {
        confirmClicks++;
        document
          .querySelector<HTMLImageElement>("._default-cover_ps02t_86 img")!
          .setAttribute("src", "blob:https://cp.kuaishou.com/new-3x4-cover");
        modal.remove();
      });
      btnEdit.addEventListener("click", () => {
        editClicks++;
      });

      document.body.appendChild(modal);
    });

    const work = createTestWork();
    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions({
        fillDescription: false,
        fillTags: false,
        fillChapters: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      portraitCoverAsset: createDummyImageAsset("cover_portrait.png"),
      doc: document,
    });

    expect(report.steps.find((s) => s.step === "cover")?.status).toBe("success");
    expect(phantomUploads).toBe(0);
    expect(modalUploads).toEqual(["cover_portrait.png"]);
    expect(confirmClicks).toBe(1);
    expect(editClicks).toBe(0);
  });

  it("handles live 2026 Kuaishou #work-description-edit topic chips (strictly max 4 separate chips via _desc-dropdown_ without merging) and 10-chapter / 12-char / >5s-gap chapter modal with idempotent clear", async () => {
    let savedChapters: Array<{ timeSec: number; title: string }> = [
      { timeSec: 99, title: "旧章节" },
    ];

    document.body.innerHTML = `
      <div id="work-description-edit" class="_description_17g9x_24" contenteditable="true"></div>
      <div class="_desc-dropdown_1bgjm_29" style="display:none"></div>
      <div id="chapter-guide" class="_chapter_wqd3a_1">
        <div class="_chapter-desc_wqd3a_37">已添加1个章节</div>
        <span class="_chapter-btn_wqd3a_45"><div class="_button_3a3lq_1">编辑章节</div></span>
      </div>
      <button type="button" id="ks-pub">发布</button>
    `;

    // Simulate Kuaishou's live `#work-description-edit` `/tag/search` dropdown -> `<span is-tag="true">` chip conversion
    const editor = document.getElementById("work-description-edit")!;
    const dropdown = document.querySelector<HTMLElement>("._desc-dropdown_1bgjm_29")!;
    editor.addEventListener("input", () => {
      editor.normalize();
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let lastText: Text | null = null;
      let cur = walker.nextNode();
      while (cur) {
        if (!cur.parentElement?.closest('[is-tag="true"]')) {
          lastText = cur as Text;
        }
        cur = walker.nextNode();
      }
      const m = lastText?.textContent?.match(/^([\s\S]*)#([^\s#]+)$/);
      if (m && lastText) {
        const prefix = m[1];
        const tagName = m[2];
        const targetNode = lastText;
        dropdown.innerHTML = `
          <div class="_topic-item_90hd7_7"><span class="_at-tag-name_90hd7_24">${tagName}上册</span></div>
          <div class="_topic-item_90hd7_7 _active_90hd7_14"><span class="_at-tag-name_90hd7_24">${tagName}</span></div>
        `;
        dropdown.style.display = "block";
        dropdown.querySelectorAll<HTMLElement>("._topic-item_90hd7_7").forEach((item) => {
          item.addEventListener("click", () => {
            const picked = item.querySelector("._at-tag-name_90hd7_24")!.textContent!.trim();
            const parent = targetNode.parentNode!;
            if (prefix) parent.insertBefore(document.createTextNode(prefix), targetNode);
            const outer = document.createElement("span");
            outer.setAttribute("is-tag", "true");
            outer.innerHTML = `<span class="at-tag-item" data-tag-name="${picked}">#${picked}</span>`;
            parent.insertBefore(outer, targetNode);
            parent.insertBefore(document.createTextNode("\u00a0"), targetNode);
            parent.removeChild(targetNode);
            dropdown.style.display = "none";
            dropdown.innerHTML = "";
          });
        });
      }
    });

    // Simulate Kuaishou's live chapter modal with async /chapterCheck + 10-cap + >5s gap + 12-char cap
    const openChapterBtn = document.querySelector<HTMLElement>("._button_3a3lq_1")!;
    openChapterBtn.addEventListener("click", () => {
      const modal = document.createElement("div");
      modal.className = "ant-modal";
      let draft = [...savedChapters];
      let currentSec = 0;

      const renderList = () => {
        const listMain = modal.querySelector("._list-main_14ncn_28")!;
        const clear = modal.querySelector("._list-header-clear_14ncn_20")!;
        clear.className =
          draft.length === 0 ? "_list-header-clear_14ncn_20 _disabled_14ncn_25" : "_list-header-clear_14ncn_20";
        listMain.innerHTML = draft
          .map(
            (c) =>
              `<div class="_item_14ncn_42"><div class="_item-time_14ncn_63">${c.timeSec}</div><div class="_item-label_14ncn_68">${c.title}</div></div>`,
          )
          .join("");
      };

      modal.innerHTML = `
        <div class="_main-left_1dxmo_34">
          <video preload="metadata"></video>
          <input class="_seek_n5wg3_72" type="range" min="0" max="663" step="1" value="0" />
          <div class="_slot"></div>
        </div>
        <div class="_main-right_1dxmo_38">
          <div class="_list_14ncn_1">
            <div class="_list-header-clear_14ncn_20">清空</div>
            <div class="_list-main_14ncn_28"></div>
          </div>
        </div>
        <div class="_footer">
          <button type="button" class="ant-btn ant-btn-default">取消</button>
          <button type="button" class="ant-btn ant-btn-primary">保存</button>
        </div>
      `;

      const seek = modal.querySelector<HTMLInputElement>("._seek_n5wg3_72")!;
      const slot = modal.querySelector<HTMLElement>("._slot")!;

      const renderPrimary = () => {
        const invalid =
          draft.length >= 10 ||
          draft.some((d) => Math.abs(d.timeSec - currentSec) <= 5) ||
          Math.abs(663 - currentSec) <= 5;
        slot.innerHTML = `<div class="_primary-btn_1jp1u_12${invalid ? " _disabled_1jp1u_29" : ""}">添加章节</div>`;
        const add = slot.querySelector<HTMLElement>("._primary-btn_1jp1u_12")!;
        add.addEventListener("click", () => {
          if (add.className.includes("_disabled_")) return;
          slot.innerHTML = `
            <div class="_editor_1jp1u_34">
              <input class="_editor-input-item_1jp1u_50" type="text" placeholder="请输入章节名称" />
              <button type="button" class="ant-btn ant-btn-default" disabled>确认</button>
              <button type="button" class="ant-btn ant-btn-default">取消</button>
            </div>
          `;
          const inp = slot.querySelector<HTMLInputElement>("._editor-input-item_1jp1u_50")!;
          const [okBtn, cancelBtn] = Array.from(slot.querySelectorAll<HTMLButtonElement>("button"));
          inp.addEventListener("input", () => {
            okBtn.disabled = inp.value.trim().length === 0;
          });
          okBtn.addEventListener("click", () => {
            // Simulate async /chapterCheck
            setTimeout(() => {
              draft.push({ timeSec: currentSec, title: inp.value.trim() });
              renderList();
              renderPrimary();
            }, 15);
          });
          cancelBtn.addEventListener("click", () => renderPrimary());
        });
      };

      seek.addEventListener("input", () => {
        currentSec = Number(seek.value) || 0;
        if (!slot.querySelector("._editor_1jp1u_34")) renderPrimary();
      });

      modal.querySelector("._list-header-clear_14ncn_20")!.addEventListener("click", () => {
        draft = [];
        renderList();
        renderPrimary();
      });

      modal.querySelector("button.ant-btn-primary")!.addEventListener("click", () => {
        savedChapters = [...draft];
        document.querySelector("._chapter-desc_wqd3a_37")!.textContent =
          `已添加${draft.length}个章节`;
        modal.remove();
      });

      document.body.appendChild(modal);
      renderList();
      renderPrimary();
    });

    // 13 chapters (with one too-close within 5s, one near-end within 5s of 663s, and one >12 chars)
    const manyChapters = [
      { time: "00:00", title: "有理数" },
      { time: "00:04", title: "间距太近应跳过" },
      { time: "00:12", title: "这节课学什么" },
      { time: "00:26", title: "① 整数：正整数、0、负整数" }, // > 12 chars -> clamped to 12
      { time: "00:51", title: "分数与小数" },
      { time: "01:27", title: "整数写成分数" },
      { time: "01:45", title: "有理数的概念" },
      { time: "02:10", title: "理字的由来" },
      { time: "02:37", title: "例1分一分" },
      { time: "03:27", title: "正负有理数" },
      { time: "03:44", title: "数轴三要素" },
      { time: "04:13", title: "超出10个应截断" },
      { time: "11:00", title: "距结尾<=5秒应跳过" },
    ];

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "七年级数学精讲正文",
        tags: ["七年级数学", "初中数学", "有理数及其大小比较", "数学知识讲解", "人教版", "多余第六个"],
        chapters: manyChapters,
        video: { ...createTestWork().common.video, durationSecs: 663.4 },
      },
    });

    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    // Strictly max 4 distinct atomic tag chips (5th and 6th tags dropped, exact match over prefix option, NOT merged pairs!)
    const tagChips = Array.from(editor.querySelectorAll<HTMLElement>(".at-tag-item")).map(
      (el) => el.getAttribute("data-tag-name"),
    );
    expect(tagChips).toEqual([
      "七年级数学",
      "初中数学",
      "有理数及其大小比较",
      "数学知识讲解",
    ]);
    const tagsStep = report.steps.find((s) => s.step === "tags");
    expect(tagsStep?.status).toBe("success");
    expect(tagsStep?.label).toContain("最多4个");
    expect(tagsStep?.message).toContain("上限 4 个");

    // Exactly 10 saved chapters (old chapter cleared, too-close skipped, titles <=12 chars, capped at 10)
    const chStep = report.steps.find((s) => s.step === "chapters");
    expect(chStep?.status).toBe("success");
    expect(savedChapters.length).toBe(10);
    expect(savedChapters[0]).toEqual({ timeSec: 0, title: "有理数" });
    expect(savedChapters[1]).toEqual({ timeSec: 12, title: "这节课学什么" });
    expect(savedChapters[2].title.length).toBeLessThanOrEqual(12);
    expect(savedChapters[9]).toEqual({ timeSec: 224, title: "数轴三要素" });
  });

  it("strictly caps 5 kuaishou tagsOverride inputs to 4 tags on live #work-description-edit", async () => {
    document.body.innerHTML = `
      <div id="work-description-edit" class="_description_17g9x_24" contenteditable="true"></div>
      <button type="button" id="ks-pub">发布</button>
    `;
    const editor = document.getElementById("work-description-edit")!;
    const baseWork = createTestWork();
    const work = createTestWork({
      platforms: {
        ...baseWork.platforms,
        kuaishou: {
          ...baseWork.platforms.kuaishou,
          tagsOverride: ["高中地理", "必修一", "大气的组成和垂直分层", "地理知识讲解", "人教版"],
        },
      },
    });

    const report = await kuaishouAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillChapters: false,
        fillOriginal: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    const tagsStep = report.steps.find((s) => s.step === "tags");
    expect(tagsStep?.status).toBe("success");
    expect(tagsStep?.message).toContain("4 个");
    expect(tagsStep?.message).toContain("上限 4 个");
    const content = editor.textContent ?? "";
    expect(content).toContain("#高中地理");
    expect(content).toContain("#必修一");
    expect(content).toContain("#大气的组成和垂直分层");
    expect(content).toContain("#地理知识讲解");
    expect(content).not.toContain("#人教版");
  });
});
