import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clickByText,
  findInputByLabel,
  handleCropConfirmModal,
  injectFileToInput,
  inputSequentialTags,
  inspectPageDiagnostics,
  isForbiddenPublishText,
  moveCaretToEnd,
  queryAllDeep,
  queryDeep,
  readControlState,
  resolveSelectors,
  runStep,
  selectDropdownOption,
  setDomEngineFastMode,
  setNativeInputValue,
  setRichTextValue,
  toggleControl,
  waitForElement,
  waitForElementWithSelector,
} from "../src/content/core/dom-engine";
import { attachReactControlledTracker } from "./fixtures/mock-work";

describe("dom-engine core primitives", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setDomEngineFastMode(true);
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  it("queryDeep & queryAllDeep traverse light DOM, nested open Shadow DOMs, and same-origin iframes", () => {
    const lightInput = document.createElement("input");
    lightInput.className = "target-field";
    lightInput.dataset.loc = "light";
    document.body.appendChild(lightInput);

    // Open Shadow DOM with nested Shadow DOM
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow1 = host.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    shadow1.appendChild(innerHost);
    const shadow2 = innerHost.attachShadow({ mode: "open" });
    const shadowInput = document.createElement("input");
    shadowInput.className = "target-field shadow-only";
    shadowInput.dataset.loc = "shadow";
    shadow2.appendChild(shadowInput);

    // Same-origin iframe
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const iframeDoc = iframe.contentDocument!;
    const iframeInput = iframeDoc.createElement("input");
    iframeInput.className = "target-field iframe-only";
    iframeInput.dataset.loc = "iframe";
    iframeDoc.body.appendChild(iframeInput);

    expect(queryDeep<HTMLInputElement>(".shadow-only")?.dataset.loc).toBe("shadow");
    expect(queryDeep<HTMLInputElement>(".iframe-only")?.dataset.loc).toBe("iframe");

    const all = queryAllDeep<HTMLInputElement>(".target-field");
    // BFS order: light DOM -> depth-1 iframe -> depth-2 nested Shadow DOM
    expect(all.map((el) => el.dataset.loc)).toEqual(["light", "iframe", "shadow"]);
  });

  it("waitForElementWithSelector detects dynamically mounted elements via MutationObserver", async () => {
    setTimeout(() => {
      const delayed = document.createElement("input");
      delayed.id = "late-title";
      delayed.placeholder = "延迟加载标题";
      document.body.appendChild(delayed);
    }, 30);

    const match = await waitForElementWithSelector<HTMLInputElement>(
      ["#missing-first", 'input[placeholder*="延迟加载标题"]'],
      { timeoutMs: 600 },
    );

    expect(match).not.toBeNull();
    expect(match!.element.id).toBe("late-title");
    expect(match!.selector).toBe('input[placeholder*="延迟加载标题"]');

    const plain = await waitForElement<HTMLInputElement>("#late-title", { timeoutMs: 100 });
    expect(plain?.id).toBe("late-title");
  });

  it("findInputByLabel locates controls by Chinese labels across <label for>, nested, sibling, and container layouts", () => {
    document.body.innerHTML = `
      <div class="form-row">
        <label for="f-title">* 稿件标题：</label>
        <input id="f-title" type="text" />
      </div>
      <div class="form-row">
        <span class="label">简介：</span>
        <div class="control"><textarea id="f-desc"></textarea></div>
      </div>
      <div class="form-row">
        <label><span>原创声明</span><input id="f-orig" type="checkbox" /></label>
      </div>
    `;

    expect(findInputByLabel(["稿件标题"])?.id).toBe("f-title");
    expect(findInputByLabel(["简介"])?.id).toBe("f-desc");
    expect(findInputByLabel(["原创声明"], 'input[type="checkbox"]')?.id).toBe("f-orig");
  });

  it("setNativeInputValue updates React-controlled <input> and <textarea> with IME + input + change events", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    document.body.append(input, textarea);

    const inputTracker = attachReactControlledTracker(input);
    const textareaTracker = attachReactControlledTracker(textarea);

    expect(setNativeInputValue(input, "React 受控标题")).toBe(true);
    expect(input.value).toBe("React 受控标题");
    expect(inputTracker.getReactState()).toBe("React 受控标题");
    expect(inputTracker.getEvents()).toEqual([
      "compositionstart",
      "compositionend",
      "input",
      "change",
      "blur",
    ]);

    expect(setNativeInputValue(textarea, "多行简介内容\n第二行")).toBe(true);
    expect(textarea.value).toBe("多行简介内容\n第二行");
    expect(textareaTracker.getReactState()).toBe("多行简介内容\n第二行");
  });

  it("setRichTextValue supports replace and append on contenteditable editors and dispatches input/change", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "旧内容";
    document.body.appendChild(editor);

    const inputEvents: string[] = [];
    editor.addEventListener("input", () => inputEvents.push(editor.textContent ?? ""));

    expect(setRichTextValue(editor, "全新正文内容")).toBe(true);
    expect(editor.textContent).toBe("全新正文内容");

    expect(setRichTextValue(editor, " #效率工具", { append: true })).toBe(true);
    expect(editor.textContent).toBe("全新正文内容 #效率工具");
    expect(inputEvents.length).toBeGreaterThanOrEqual(2);
  });

  it("injectFileToInput assigns binary File to <input type=file> and fires input + change events", () => {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png";
    document.body.appendChild(fileInput);

    const events: string[] = [];
    fileInput.addEventListener("input", () => events.push("input"));
    fileInput.addEventListener("change", () => events.push("change"));

    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const ok = injectFileToInput(fileInput, bytes, "cover-16x9.png", "image/png");

    expect(ok).toBe(true);
    expect(fileInput.files?.length).toBe(1);
    expect(fileInput.files?.[0]?.name).toBe("cover-16x9.png");
    expect(fileInput.files?.[0]?.type).toBe("image/png");
    expect(fileInput.files?.[0]?.size).toBe(bytes.byteLength);
    expect(events).toEqual(["input", "change"]);
  });

  it("handleCropConfirmModal waits for delayed crop dialog and clicks confirm button", async () => {
    let confirmed = false;

    setTimeout(() => {
      const modal = document.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.className = "cover-crop-modal";
      const okBtn = document.createElement("button");
      okBtn.textContent = "完成";
      okBtn.addEventListener("click", () => {
        confirmed = true;
        modal.remove();
      });
      modal.appendChild(okBtn);
      document.body.appendChild(modal);
    }, 25);

    const res = await handleCropConfirmModal(["完成", "确定"], 500);
    expect(res).toBe(true);
    expect(confirmed).toBe(true);
  });

  it("inputSequentialTags deduplicates, enforces maxTags, and supports Enter and dropdown #topic modes", async () => {
    const tagInput = document.createElement("input");
    document.body.appendChild(tagInput);
    const captured: string[] = [];
    tagInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && tagInput.value.trim()) {
        captured.push(tagInput.value.trim());
        tagInput.value = "";
      }
    });

    const added = await inputSequentialTags(
      tagInput,
      ["效率", "#效率", "视频创作", "自媒体", "多余标签"],
      { trigger: "enter", maxTags: 3 },
    );

    expect(added).toBe(3);
    expect(captured).toEqual(["效率", "视频创作", "自媒体"]);
  });

  it("clickByText and isForbiddenPublishText strictly refuse final publish/submit buttons while allowing 定时发布", () => {
    expect(isForbiddenPublishText("发布")).toBe(true);
    expect(isForbiddenPublishText("立即投稿")).toBe(true);
    expect(isForbiddenPublishText("发表")).toBe(true);
    expect(isForbiddenPublishText("发布笔记")).toBe(true);
    expect(isForbiddenPublishText("发布作品")).toBe(true);
    expect(isForbiddenPublishText("定时发布")).toBe(false);
    expect(isForbiddenPublishText("声明原创")).toBe(false);

    const publishSpy = vi.fn();
    const scheduleSpy = vi.fn();

    const pubBtn = document.createElement("button");
    pubBtn.textContent = "立即投稿";
    pubBtn.addEventListener("click", publishSpy);

    const pubBtn2 = document.createElement("button");
    pubBtn2.textContent = "发布";
    pubBtn2.addEventListener("click", publishSpy);

    const schedBtn = document.createElement("button");
    schedBtn.textContent = "定时发布";
    schedBtn.addEventListener("click", scheduleSpy);

    document.body.append(pubBtn, pubBtn2);
    expect(clickByText(["立即投稿", "发布"])).toBeNull();
    expect(publishSpy).not.toHaveBeenCalled();

    document.body.append(schedBtn);
    expect(clickByText(["立即投稿", "发布"], { exact: true })).toBeNull();
    expect(publishSpy).not.toHaveBeenCalled();

    expect(clickByText(["定时发布"])).toBe(schedBtn);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
  });

  it("toggleControl is idempotent for checkboxes and aria-checked switches", () => {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    const cbClickSpy = vi.fn();
    cb.addEventListener("click", cbClickSpy);

    const sw = document.createElement("button");
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", "false");
    sw.addEventListener("click", () => {
      const next = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", String(next));
    });

    document.body.append(cb, sw);

    // Already true -> should NOT click
    toggleControl(cb, true);
    expect(cbClickSpy).not.toHaveBeenCalled();

    // Flip to false -> should click once
    toggleControl(cb, false);
    expect(cb.checked).toBe(false);
    expect(cbClickSpy).toHaveBeenCalledTimes(1);

    // Switch false -> true -> true (only 1 click)
    toggleControl(sw, true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    toggleControl(sw, true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("selectDropdownOption handles cascading multi-step dropdowns", async () => {
    const trigger = document.createElement("div");
    trigger.className = "cascader-trigger";
    trigger.textContent = "请选择";
    const menu = document.createElement("div");
    menu.style.display = "none";
    document.body.append(trigger, menu);

    const picked: string[] = [];
    trigger.addEventListener("click", () => {
      menu.style.display = "block";
      menu.innerHTML = `<ul class="l1"><li role="option">科技</li></ul><ul class="l2"></ul>`;
      menu.querySelector(".l1 li")!.addEventListener("click", () => {
        picked.push("科技");
        const l2 = menu.querySelector(".l2")!;
        const sub = document.createElement("li");
        sub.setAttribute("role", "option");
        sub.textContent = "软件应用";
        sub.addEventListener("click", () => {
          picked.push("软件应用");
          menu.style.display = "none";
        });
        l2.appendChild(sub);
      });
    });

    const res = await selectDropdownOption(trigger, ["科技", "软件应用"], {
      cascader: true,
      timeoutMs: 400,
    });
    expect(res.allMatched).toBe(true);
    expect(res.matched).toEqual(["科技", "软件应用"]);
    expect(picked).toEqual(["科技", "软件应用"]);
  });

  it("resolveSelectors prepends user custom overrides (both nested map & flat map) before defaults", () => {
    const nested = resolveSelectors(
      "bilibili",
      "title",
      ['input[placeholder*="标题"]'],
      { bilibili: { title: "#custom-title-1\n#custom-title-2" } },
    );
    expect(nested).toEqual([
      "#custom-title-1",
      "#custom-title-2",
      'input[placeholder*="标题"]',
    ]);

    const flat = resolveSelectors(
      "douyin",
      "description",
      [".zone-container"],
      { description: "#override-desc" },
    );
    expect(flat).toEqual(["#override-desc", ".zone-container"]);
  });

  it("runStep isolates thrown errors, records timing, and invokes live onProgress", async () => {
    const progress = vi.fn();

    const okStep = await runStep(
      "title",
      "填充标题",
      async () => ({ status: "success", message: "ok", selectorUsed: "#title" }),
      progress,
    );
    expect(okStep.status).toBe("success");
    expect(okStep.selectorUsed).toBe("#title");
    expect(okStep.durationMs).toBeGreaterThanOrEqual(0);

    const errStep = await runStep(
      "broken",
      "异常测试",
      async () => {
        throw new Error("Simulated DOM crash");
      },
      progress,
    );
    expect(errStep.status).toBe("error");
    expect(errStep.message).toContain("Simulated DOM crash");
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("inspectPageDiagnostics summarizes light DOM, Shadow DOM, and iframe controls", () => {
    document.body.innerHTML = `
      <input placeholder="标题" />
      <textarea placeholder="简介"></textarea>
      <div contenteditable="true" class="editor"></div>
      <input type="file" accept="image/*" />
    `;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: "open" });
    const shadowInp = document.createElement("input");
    shadowInp.placeholder = "影子输入";
    sr.appendChild(shadowInp);

    const diag = inspectPageDiagnostics();
    expect(diag.summary.inputs).toBe(2);
    expect(diag.summary.textareas).toBe(1);
    expect(diag.summary.editors).toBe(1);
    expect(diag.summary.fileInputs).toBe(1);
    expect(diag.summary.shadowRoots).toBe(1);
    expect(diag.inputs.some((i) => i.inShadowOrIframe && i.placeholder === "影子输入")).toBe(true);
  });

  it("moveCaretToEnd anchors collapsed Range inside deepest last content node (never outer wrapper) for ProseMirror/TipTap", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.className = "tiptap ProseMirror";
    editor.innerHTML = `<p>第一段</p><p>第二段<br class="ProseMirror-trailingBreak" /></p>`;
    document.body.appendChild(editor);

    const events: string[] = [];
    document.addEventListener("selectionchange", () => events.push("selectionchange"), { once: true });
    editor.addEventListener("keydown", (e) => {
      if (e.key === "End") events.push("End-keydown");
    });

    moveCaretToEnd(editor);

    const sel = window.getSelection();
    expect(sel).not.toBeNull();
    expect(sel!.rangeCount).toBe(1);
    const range = sel!.getRangeAt(0);
    expect(range.collapsed).toBe(true);
    // Crucial: MUST NOT be anchored on the outer editor div (which ProseMirror resets to pos 0!)
    expect(range.startContainer).not.toBe(editor);
    expect(range.startContainer.nodeType).toBe(Node.TEXT_NODE);
    expect(range.startContainer.textContent).toBe("第二段");
    expect(range.startOffset).toBe(3);
    expect(events).toContain("selectionchange");
    expect(events).toContain("End-keydown");

    // Empty trailing paragraph with <br>: position right before <br> inside <p>
    editor.innerHTML = `<p>第一段</p><p><br /></p>`;
    moveCaretToEnd(editor);
    const r2 = window.getSelection()!.getRangeAt(0);
    expect(r2.startContainer).toBe(editor.children[1]);
    expect(r2.startOffset).toBe(0);

    // Non-editable mention/topic chip: position right AFTER chip inside <p>, never inside chip
    editor.innerHTML = `<p>正文 <span contenteditable="false" class="topic-chip">#旧话题</span></p>`;
    moveCaretToEnd(editor);
    const r3 = window.getSelection()!.getRangeAt(0);
    expect(r3.startContainer).toBe(editor.children[0]);
    expect(r3.startOffset).toBe(2);

    // ByteDance editor-kit / Douyin `.ace-line` with trailing `span[data-enter="true"]` (\u200B)
    // and `[data-mention="#"]` pills: NEVER anchor after `\u200B` (offset 1) or inside `[data-mention]`!
    const dyEditor = document.createElement("div");
    dyEditor.setAttribute("contenteditable", "true");
    dyEditor.setAttribute("data-slate-editor", "true");
    dyEditor.className = "zone-container editor-kit-container";
    dyEditor.innerHTML =
      `<div class="ace-line"><div><span data-string="true">第一段</span><span data-string="true" data-enter="true">\u200B</span></div></div>` +
      `<div class="ace-line"><div><span data-string="true">结尾两张表做小结。</span><span data-string="true" data-enter="true">\u200B</span></div></div>`;
    document.body.appendChild(dyEditor);

    moveCaretToEnd(dyEditor);
    const r4 = window.getSelection()!.getRangeAt(0);
    expect(r4.collapsed).toBe(true);
    expect(r4.startContainer.nodeType).toBe(Node.TEXT_NODE);
    expect(r4.startContainer.textContent).toBe("结尾两张表做小结。");
    expect(r4.startOffset).toBe("结尾两张表做小结。".length);

    // Empty `.ace-line` containing only `<span data-enter="true">\u200B</span>`: offset MUST be 0 (not 1)
    dyEditor.innerHTML = `<div class="ace-line"><div><span data-string="true" data-enter="true">\u200B</span></div></div>`;
    moveCaretToEnd(dyEditor);
    const r5 = window.getSelection()!.getRangeAt(0);
    expect(r5.startContainer.nodeType).toBe(Node.TEXT_NODE);
    expect(r5.startContainer.textContent).toBe("\u200B");
    expect(r5.startOffset).toBe(0);

    // `.ace-line` ending with `[data-mention="#"]` pill + `<span data-enter="true">\u200B</span>`:
    // MUST anchor AFTER the pill (on `data-enter` offset 0), NEVER inside the mention pill!
    dyEditor.innerHTML = `<div class="ace-line"><div><span data-string="true">正文 </span><div data-mention="#"><span data-string="true">#高中地理</span></div><span data-string="true" data-enter="true">\u200B</span></div></div>`;
    moveCaretToEnd(dyEditor);
    const r6 = window.getSelection()!.getRangeAt(0);
    const r6Parent =
      r6.startContainer.nodeType === Node.ELEMENT_NODE
        ? (r6.startContainer as Element)
        : r6.startContainer.parentElement;
    expect(r6Parent?.closest("[data-mention]")).toBeNull();
    expect(r6.startContainer.textContent).toBe("\u200B");
    expect(r6.startOffset).toBe(0);
  });

  it("setRichTextValue & inputSequentialTags ALWAYS append tags strictly at the END of multi-paragraph ProseMirror editors (never index 0)", async () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.className = "tiptap ProseMirror";
    editor.innerHTML = `<p>第一段</p><p>第二段</p>`;
    document.body.appendChild(editor);

    // Track caret anchor before each input to confirm selection is never left on outer wrapper
    const outerWrapperDetections: boolean[] = [];
    editor.addEventListener("beforeinput", () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        outerWrapperDetections.push(sel.getRangeAt(0).startContainer === editor);
      }
    });

    // append_newline (default): tags land in a new <p> at the VERY END while preserving existing <p> blocks!
    const added = await inputSequentialTags(editor, ["效率工具", "视频创作"], {
      trigger: "dropdown",
      prefixHash: true,
      placement: "append_newline",
      root: document,
    });

    expect(added).toBe(2);
    expect(outerWrapperDetections.every((isOuter) => isOuter === false)).toBe(true);
    const paragraphs = Array.from(editor.querySelectorAll("p")).map((p) => p.textContent ?? "");
    expect(paragraphs.length).toBe(3);
    expect(paragraphs[0]).toBe("第一段");
    expect(paragraphs[1]).toBe("第二段");
    expect(paragraphs[2]).toContain("#效率工具");
    expect(paragraphs[2]).toContain("#视频创作");
    const fullText = editor.textContent ?? "";
    expect(fullText.startsWith("#")).toBe(false);
    expect(fullText.indexOf("#效率工具")).toBeGreaterThan(fullText.indexOf("第二段"));

    // append_inline: tags append inline at the END of the last paragraph
    const editor2 = document.createElement("div");
    editor2.setAttribute("contenteditable", "true");
    editor2.innerHTML = `<p>正文第一行</p><p>正文第二行</p>`;
    document.body.appendChild(editor2);

    await inputSequentialTags(editor2, ["标签A", "标签B"], {
      trigger: "space",
      prefixHash: true,
      placement: "append_inline",
      root: document,
    });

    const p2 = Array.from(editor2.querySelectorAll("p")).map((p) => p.textContent ?? "");
    expect(p2[0]).toBe("正文第一行");
    expect(p2[1].startsWith("正文第二行 #标签A")).toBe(true);
    expect(p2[1]).toContain("#标签B");
  });

  it("toggleControl handles CSS-hidden checkboxes inside styled switches and honestly returns false for unresponsive controls", () => {
    // 1. CSS-hidden native checkbox inside Xiaohongshu .d-switch wrapper
    const dSwitch = document.createElement("div");
    dSwitch.className = "d-switch";
    const hiddenCb = document.createElement("input");
    hiddenCb.type = "checkbox";
    hiddenCb.style.opacity = "0";
    hiddenCb.style.width = "0px";
    hiddenCb.style.height = "0px";
    dSwitch.appendChild(hiddenCb);
    dSwitch.addEventListener("click", () => {
      hiddenCb.checked = !hiddenCb.checked;
      dSwitch.classList.toggle("d-switch--checked", hiddenCb.checked);
    });
    document.body.appendChild(dSwitch);

    expect(toggleControl(hiddenCb, true)).toBe(true);
    expect(hiddenCb.checked).toBe(true);
    expect(dSwitch.classList.contains("d-switch--checked")).toBe(true);
    expect(readControlState(dSwitch)).toBe(true);

    // 2. Framework state class recognition
    const semi = document.createElement("div");
    semi.className = "semi-switch semi-switch-checked";
    const ant = document.createElement("button");
    ant.className = "ant-switch ant-switch-checked";
    const elem = document.createElement("div");
    elem.className = "el-switch is-checked";
    const weui = document.createElement("div");
    weui.className = "weui-desktop-switch weui-desktop-switch_checked";
    const radix = document.createElement("button");
    radix.setAttribute("data-state", "checked");
    expect(readControlState(semi)).toBe(true);
    expect(readControlState(ant)).toBe(true);
    expect(readControlState(elem)).toBe(true);
    expect(readControlState(weui)).toBe(true);
    expect(readControlState(radix)).toBe(true);

    // 3. Unresponsive control MUST honestly return false (no fake `|| true`!)
    const brokenSwitch = document.createElement("button");
    brokenSwitch.setAttribute("role", "switch");
    brokenSwitch.setAttribute("aria-checked", "false");
    const disabledCb = document.createElement("input");
    disabledCb.type = "checkbox";
    disabledCb.disabled = true;
    document.body.append(brokenSwitch, disabledCb);

    expect(toggleControl(brokenSwitch, true)).toBe(false);
    expect(toggleControl(disabledCb, true)).toBe(false);
  });
});
