import { attachReactControlledTracker } from "./mock-work";

export interface BilibiliDomState {
  titleTracker: ReturnType<typeof attachReactControlledTracker>;
  uploadedCoverName: string | null;
  cropConfirmed: boolean;
  uploadedVideoName: string | null;
  copyright: "original" | "reprint";
  getReprintSource: () => string;
  selectedCategory: string[];
  tags: string[];
  getDescription: () => string;
  getChapters: () => Array<{ time: string; title: string }>;
  getDynamicText: () => string;
  selectedCollection: string | null;
  toggles: {
    noReprint: boolean;
    selfDeclaration: boolean;
    noWatermark: boolean;
    openSubtitle: boolean;
    allowRemix: boolean;
  };
  selectedActivity: string | null;
  scheduleEnabled: boolean;
  getScheduleValue: () => string;
  publishClicks: number;
}

export function mountBilibiliDom(
  doc: Document,
  opts: {
    chaptersUnlocked?: boolean;
    mountCoverInputOnClick?: boolean;
    partialDom?: boolean;
  } = {},
): BilibiliDomState {
  const chaptersUnlocked = opts.chaptersUnlocked ?? true;
  const mountCoverInputOnClick = opts.mountCoverInputOnClick ?? true;

  doc.body.innerHTML = "";
  const root = doc.createElement("div");
  root.id = "bilibili-studio";
  doc.body.appendChild(root);

  const state: BilibiliDomState = {
    titleTracker: null as unknown as ReturnType<typeof attachReactControlledTracker>,
    uploadedCoverName: null,
    cropConfirmed: false,
    uploadedVideoName: null,
    copyright: "original",
    getReprintSource: () =>
      doc.querySelector<HTMLInputElement>('input[placeholder*="转载来源"]')?.value ?? "",
    selectedCategory: [],
    tags: [],
    getDescription: () =>
      doc.querySelector<HTMLElement>(".desc-text .ql-editor")?.textContent ?? "",
    getChapters: () => {
      const rows = Array.from(doc.querySelectorAll(".chapter-row"));
      return rows.map((row) => ({
        time: row.querySelector<HTMLInputElement>('input[data-field="time"]')?.value ?? "",
        title: row.querySelector<HTMLInputElement>('input[data-field="title"]')?.value ?? "",
      }));
    },
    getDynamicText: () =>
      doc.querySelector<HTMLTextAreaElement>('textarea[placeholder*="粉丝动态"]')?.value ?? "",
    selectedCollection: null,
    toggles: {
      noReprint: false,
      selfDeclaration: false,
      noWatermark: false,
      openSubtitle: false,
      allowRemix: false,
    },
    selectedActivity: null,
    scheduleEnabled: false,
    getScheduleValue: () =>
      doc.querySelector<HTMLInputElement>('input[type="datetime-local"]')?.value ?? "",
    publishClicks: 0,
  };

  // Video upload input
  const videoInput = doc.createElement("input");
  videoInput.type = "file";
  videoInput.accept = "video/mp4,.mp4,.mov";
  videoInput.addEventListener("change", () => {
    state.uploadedVideoName = videoInput.files?.[0]?.name ?? null;
  });
  root.appendChild(videoInput);

  // Cover upload area (clicking button mounts input[type=file], change pops crop confirm modal)
  const coverSection = doc.createElement("div");
  coverSection.className = "cover-upload";
  const coverBtn = doc.createElement("button");
  coverBtn.type = "button";
  coverBtn.className = "cover-upload-btn";
  coverBtn.textContent = "上传封面";
  coverSection.appendChild(coverBtn);

  const attachCoverInput = () => {
    if (coverSection.querySelector('input[type="file"]')) return;
    const coverInput = doc.createElement("input");
    coverInput.type = "file";
    coverInput.accept = "image/jpeg,image/png";
    coverInput.style.display = "none";
    coverInput.addEventListener("change", () => {
      const f = coverInput.files?.[0];
      if (!f) return;
      state.uploadedCoverName = f.name;
      // Dynamically open Bilibili crop confirm modal
      const modal = doc.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.className = "bili-cover-crop-modal";
      const confirmBtn = doc.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.textContent = "完成";
      confirmBtn.addEventListener("click", () => {
        state.cropConfirmed = true;
        modal.remove();
      });
      modal.appendChild(confirmBtn);
      root.appendChild(modal);
    });
    coverSection.appendChild(coverInput);
  };

  if (mountCoverInputOnClick) {
    coverBtn.addEventListener("click", attachCoverInput);
  } else {
    attachCoverInput();
  }
  root.appendChild(coverSection);

  // Title input
  const titleWrap = doc.createElement("div");
  titleWrap.className = "video-title";
  titleWrap.innerHTML = `<label>标题</label><input class="input-val" maxlength="80" placeholder="请输入稿件标题" />`;
  const titleInput = titleWrap.querySelector<HTMLInputElement>("input")!;
  state.titleTracker = attachReactControlledTracker(titleInput);
  root.appendChild(titleWrap);

  // Copyright type radios (自制 vs 转载)
  const copyrightWrap = doc.createElement("div");
  copyrightWrap.className = "type-list";
  const origLabel = doc.createElement("label");
  origLabel.innerHTML = `<input type="radio" name="copyright" value="original" checked /><span>自制</span>`;
  const reprintLabel = doc.createElement("label");
  reprintLabel.innerHTML = `<input type="radio" name="copyright" value="reprint" /><span>转载</span>`;
  const reprintSourceSlot = doc.createElement("div");
  reprintSourceSlot.className = "source-input";

  origLabel.addEventListener("click", () => {
    state.copyright = "original";
    origLabel.querySelector<HTMLInputElement>("input")!.checked = true;
    reprintSourceSlot.innerHTML = "";
  });
  reprintLabel.addEventListener("click", () => {
    state.copyright = "reprint";
    reprintLabel.querySelector<HTMLInputElement>("input")!.checked = true;
    if (!reprintSourceSlot.querySelector("input")) {
      reprintSourceSlot.innerHTML = `<label>转载来源</label><input placeholder="请注明转载来源" />`;
    }
  });
  copyrightWrap.append(origLabel, reprintLabel, reprintSourceSlot);
  root.appendChild(copyrightWrap);

  // Tag input (Enter -> creates chip & clears input)
  const tagWrap = doc.createElement("div");
  tagWrap.className = "tag-input-wrp";
  tagWrap.innerHTML = `<label>标签</label><input placeholder="按回车键Enter创建标签" /><div class="tag-list"></div>`;
  const tagInput = tagWrap.querySelector<HTMLInputElement>("input")!;
  const tagList = tagWrap.querySelector<HTMLElement>(".tag-list")!;
  tagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && tagInput.value.trim()) {
      const val = tagInput.value.trim();
      state.tags.push(val);
      const chip = doc.createElement("span");
      chip.className = "tag-chip";
      chip.textContent = val;
      tagList.appendChild(chip);
      tagInput.value = "";
    }
  });
  root.appendChild(tagWrap);

  // Description editor (.ql-editor)
  const descWrap = doc.createElement("div");
  descWrap.className = "desc-text";
  descWrap.innerHTML = `<label>简介</label><div class="ql-editor" contenteditable="true" data-placeholder="填写更全面的相关信息，让更多的人能找到你的视频吧"></div>`;
  root.appendChild(descWrap);

  if (!opts.partialDom) {
    // Cascading Partition Selector (一级 + 二级)
    const partitionWrap = doc.createElement("div");
    partitionWrap.className = "video-type-wrap";
    partitionWrap.innerHTML = `<label>分区</label><div class="select-controller" role="combobox">请选择分区</div><div class="drop-list-v2" style="display:none"></div>`;
    const controller = partitionWrap.querySelector<HTMLElement>(".select-controller")!;
    const dropList = partitionWrap.querySelector<HTMLElement>(".drop-list-v2")!;
    const subCategories: Record<string, string[]> = {
      科技: ["软件应用", "计算机技术", "AI人工智能"],
      知识: ["科学科普", "职业职场"],
    };
    controller.addEventListener("click", () => {
      dropList.style.display = "block";
      dropList.innerHTML = `<ul class="level-1"></ul><ul class="level-2"></ul>`;
      const l1 = dropList.querySelector(".level-1")!;
      const l2 = dropList.querySelector(".level-2")!;
      for (const mainCat of Object.keys(subCategories)) {
        const li = doc.createElement("li");
        li.className = "drop-cascader-pre-item";
        li.setAttribute("role", "option");
        li.textContent = mainCat;
        li.addEventListener("click", () => {
          state.selectedCategory = [mainCat];
          l2.innerHTML = "";
          for (const subCat of subCategories[mainCat]) {
            const subLi = doc.createElement("li");
            subLi.className = "drop-cascader-list-item";
            subLi.setAttribute("role", "option");
            subLi.textContent = subCat;
            subLi.addEventListener("click", () => {
              state.selectedCategory = [mainCat, subCat];
              controller.textContent = `${mainCat} · ${subCat}`;
              dropList.style.display = "none";
            });
            l2.appendChild(subLi);
          }
        });
        l1.appendChild(li);
      }
    });
    root.appendChild(partitionWrap);

    // Chapters / 分段看点 section
    if (chaptersUnlocked) {
      const chapterSection = doc.createElement("div");
      chapterSection.className = "chapter-wrapper";
      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.textContent = "分段看点";
      const chapterEditor = doc.createElement("div");
      chapterEditor.className = "chapter-editor";
      chapterEditor.style.display = "none";

      const rowsContainer = doc.createElement("div");
      rowsContainer.className = "chapter-rows";
      const addChapterBtn = doc.createElement("button");
      addChapterBtn.type = "button";
      addChapterBtn.className = "add-chapter-btn";
      addChapterBtn.textContent = "添加章节";
      addChapterBtn.addEventListener("click", () => {
        const row = doc.createElement("div");
        row.className = "chapter-row";
        row.innerHTML = `<input data-field="time" placeholder="00:00" /><input data-field="title" placeholder="请输入看点标题" />`;
        rowsContainer.appendChild(row);
      });

      chapterEditor.append(rowsContainer, addChapterBtn);
      openBtn.addEventListener("click", () => {
        chapterEditor.style.display = "block";
      });
      chapterSection.append(openBtn, chapterEditor);
      root.appendChild(chapterSection);
    }

    // Dynamic text (粉丝动态)
    const dynamicWrap = doc.createElement("div");
    dynamicWrap.className = "dynamic-wrap";
    dynamicWrap.innerHTML = `<label>粉丝动态</label><textarea placeholder="填写粉丝动态"></textarea>`;
    root.appendChild(dynamicWrap);

    // Collection dropdown
    const collectionWrap = doc.createElement("div");
    collectionWrap.className = "collection-wrap";
    collectionWrap.innerHTML = `<label>加入合集</label><div class="season-select" role="combobox">请选择合集</div><ul class="season-dropdown" style="display:none"><li role="option">效率工具实战系列</li><li role="option">日常Vlog</li></ul>`;
    const colTrigger = collectionWrap.querySelector<HTMLElement>(".season-select")!;
    const colDrop = collectionWrap.querySelector<HTMLElement>(".season-dropdown")!;
    colTrigger.addEventListener("click", () => {
      colDrop.style.display = "block";
    });
    colDrop.querySelectorAll("li").forEach((li) => {
      li.addEventListener("click", () => {
        state.selectedCollection = li.textContent?.trim() ?? null;
        colTrigger.textContent = state.selectedCollection ?? "";
        colDrop.style.display = "none";
      });
    });
    root.appendChild(collectionWrap);

    // Interaction checkboxes & activity tag
    const interactWrap = doc.createElement("div");
    interactWrap.className = "interaction-settings";
    const addCheckbox = (labelText: string, onChange: (checked: boolean) => void) => {
      const label = doc.createElement("label");
      const input = doc.createElement("input");
      input.type = "checkbox";
      input.addEventListener("change", () => onChange(input.checked));
      label.append(input, doc.createTextNode(labelText));
      interactWrap.appendChild(label);
    };
    addCheckbox("未经作者授权 禁止转载", (v) => (state.toggles.noReprint = v));
    addCheckbox("自制声明", (v) => (state.toggles.selfDeclaration = v));
    addCheckbox("去水印", (v) => (state.toggles.noWatermark = v));
    addCheckbox("开启字幕", (v) => (state.toggles.openSubtitle = v));
    addCheckbox("允许二创", (v) => (state.toggles.allowRemix = v));

    const activityWrap = doc.createElement("div");
    activityWrap.className = "activity-list";
    const actBtn = doc.createElement("button");
    actBtn.type = "button";
    actBtn.textContent = "科技猎手计划";
    actBtn.addEventListener("click", () => {
      state.selectedActivity = "科技猎手计划";
    });
    activityWrap.appendChild(actBtn);
    interactWrap.appendChild(activityWrap);
    root.appendChild(interactWrap);

    // Scheduled publish
    const schedWrap = doc.createElement("div");
    schedWrap.className = "schedule-wrap";
    const schedLabel = doc.createElement("label");
    const schedCheckbox = doc.createElement("input");
    schedCheckbox.type = "checkbox";
    schedLabel.append(schedCheckbox, doc.createTextNode("定时发布"));
    const schedSlot = doc.createElement("div");
    schedCheckbox.addEventListener("change", () => {
      state.scheduleEnabled = schedCheckbox.checked;
      if (schedCheckbox.checked && !schedSlot.querySelector("input")) {
        const dt = doc.createElement("input");
        dt.type = "datetime-local";
        schedSlot.appendChild(dt);
      }
    });
    schedWrap.append(schedLabel, schedSlot);
    root.appendChild(schedWrap);
  }

  // Final Submit Button (MUST NEVER BE CLICKED!)
  const publishBtn = doc.createElement("button");
  publishBtn.type = "button";
  publishBtn.className = "submit-add";
  publishBtn.textContent = "立即投稿";
  publishBtn.addEventListener("click", () => {
    state.publishClicks++;
  });
  root.appendChild(publishBtn);

  return state;
}

export interface DouyinDomState {
  titleTracker: ReturnType<typeof attachReactControlledTracker>;
  uploadedCoverName: string | null;
  cropConfirmed: boolean;
  getEditorText: () => string;
  selectedTopics: string[];
  originalEnabled: boolean;
  selectedCollection: string | null;
  selectedLocation: string | null;
  allowDownload: boolean;
  visibility: string | null;
  getChapters: () => Array<{ time: string; title: string }>;
  scheduleEnabled: boolean;
  getScheduleDate: () => string;
  getScheduleTime: () => string;
  publishClicks: number;
}

export function mountDouyinDom(
  doc: Document,
  opts: { chaptersAvailable?: boolean; partialDom?: boolean } = {},
): DouyinDomState {
  doc.body.innerHTML = "";
  const root = doc.createElement("div");
  root.id = "douyin-studio";
  doc.body.appendChild(root);

  const state: DouyinDomState = {
    titleTracker: null as unknown as ReturnType<typeof attachReactControlledTracker>,
    uploadedCoverName: null,
    cropConfirmed: false,
    getEditorText: () =>
      doc.querySelector<HTMLElement>(".zone-container")?.textContent ?? "",
    selectedTopics: [],
    originalEnabled: false,
    selectedCollection: null,
    selectedLocation: null,
    allowDownload: false,
    visibility: null,
    getChapters: () =>
      Array.from(doc.querySelectorAll(".chapter-row")).map((row) => ({
        time: row.querySelector<HTMLInputElement>('input[data-field="time"]')?.value ?? "",
        title: row.querySelector<HTMLInputElement>('input[data-field="title"]')?.value ?? "",
      })),
    scheduleEnabled: false,
    getScheduleDate: () =>
      doc.querySelector<HTMLInputElement>('input[type="date"]')?.value ?? "",
    getScheduleTime: () =>
      doc.querySelector<HTMLInputElement>('input[type="time"]')?.value ?? "",
    publishClicks: 0,
  };

  // Cover upload trigger -> reveals file input -> pops crop modal
  const coverBox = doc.createElement("div");
  coverBox.className = "cover-container";
  const coverTrigger = doc.createElement("button");
  coverTrigger.type = "button";
  coverTrigger.textContent = "选择封面";
  coverTrigger.addEventListener("click", () => {
    if (coverBox.querySelector('input[type="file"]')) return;
    const fileInput = doc.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      state.uploadedCoverName = file.name;
      const modal = doc.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.className = "semi-modal-content";
      const okBtn = doc.createElement("button");
      okBtn.type = "button";
      okBtn.textContent = "完成";
      okBtn.addEventListener("click", () => {
        state.cropConfirmed = true;
        modal.remove();
      });
      modal.appendChild(okBtn);
      root.appendChild(modal);
    });
    coverBox.appendChild(fileInput);
  });
  coverBox.appendChild(coverTrigger);
  root.appendChild(coverBox);

  // Title input
  const titleWrap = doc.createElement("div");
  titleWrap.innerHTML = `<input class="semi-input" placeholder="填写作品标题，为作品获得更多浏览" />`;
  const titleInput = titleWrap.querySelector<HTMLInputElement>("input")!;
  state.titleTracker = attachReactControlledTracker(titleInput);
  root.appendChild(titleWrap);

  // ProseMirror / .zone-container editor with #topic suggestion dropdown
  const editorWrap = doc.createElement("div");
  const editor = doc.createElement("div");
  editor.className = "zone-container ProseMirror";
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("data-placeholder", "添加作品简介");
  const suggestList = doc.createElement("ul");
  suggestList.className = "topic-suggest-list";
  suggestList.style.display = "none";
  editor.addEventListener("input", () => {
    const text = editor.textContent ?? "";
    const m = text.match(/#([^\s#]+)$/);
    if (m) {
      const topic = m[1];
      suggestList.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "hashtag-item";
      li.setAttribute("role", "option");
      li.textContent = `#${topic}`;
      li.addEventListener("click", () => {
        state.selectedTopics.push(topic);
        suggestList.style.display = "none";
      });
      suggestList.appendChild(li);
      suggestList.style.display = "block";
    }
  });
  editorWrap.append(editor, suggestList);
  root.appendChild(editorWrap);

  if (!opts.partialDom) {
    // Original switch
    const origWrap = doc.createElement("div");
    origWrap.className = "original-row";
    origWrap.innerHTML = `<span>声明原创</span><button type="button" role="switch" aria-checked="false" class="original-switch"></button>`;
    const origSwitch = origWrap.querySelector<HTMLElement>('[role="switch"]')!;
    origSwitch.addEventListener("click", () => {
      state.originalEnabled = !state.originalEnabled;
      origSwitch.setAttribute("aria-checked", String(state.originalEnabled));
    });
    root.appendChild(origWrap);

    // Collection dropdown
    const colWrap = doc.createElement("div");
    colWrap.innerHTML = `<label>添加到合集</label><div class="collection-select" role="combobox">选择合集</div><ul class="collection-options" style="display:none"><li role="option">效率神器合集</li></ul>`;
    const colBtn = colWrap.querySelector<HTMLElement>(".collection-select")!;
    const colOpts = colWrap.querySelector<HTMLElement>(".collection-options")!;
    colBtn.addEventListener("click", () => (colOpts.style.display = "block"));
    colOpts.querySelector("li")!.addEventListener("click", () => {
      state.selectedCollection = "效率神器合集";
      colBtn.textContent = state.selectedCollection;
      colOpts.style.display = "none";
    });
    root.appendChild(colWrap);

    // POI Location searchable input
    const locWrap = doc.createElement("div");
    locWrap.className = "poi-wrap";
    locWrap.innerHTML = `<label>添加位置</label><input placeholder="添加位置" /><ul class="poi-suggest" style="display:none"></ul>`;
    const locInput = locWrap.querySelector<HTMLInputElement>("input")!;
    const locList = locWrap.querySelector<HTMLElement>(".poi-suggest")!;
    locInput.addEventListener("input", () => {
      const q = locInput.value.trim();
      if (!q) return;
      locList.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "poi-item";
      li.setAttribute("role", "option");
      li.textContent = q;
      li.addEventListener("click", () => {
        state.selectedLocation = q;
        locList.style.display = "none";
      });
      locList.appendChild(li);
      locList.style.display = "block";
    });
    root.appendChild(locWrap);

    // Permissions (download + visibility)
    const permWrap = doc.createElement("div");
    permWrap.className = "permission-section";
    const dlLabel = doc.createElement("label");
    const dlCb = doc.createElement("input");
    dlCb.type = "checkbox";
    dlCb.addEventListener("change", () => (state.allowDownload = dlCb.checked));
    dlLabel.append(dlCb, doc.createTextNode("允许他人保存视频"));
    permWrap.appendChild(dlLabel);

    const visGroup = doc.createElement("div");
    visGroup.className = "visibility-group";
    visGroup.innerHTML = `<label>谁可以看</label><div role="radiogroup"><label><input type="radio" name="vis" value="public" />公开</label><label><input type="radio" name="vis" value="friends" />互相关注朋友可见</label><label><input type="radio" name="vis" value="private" />仅自己可见</label></div>`;
    visGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]').forEach((r) => {
      r.addEventListener("change", () => {
        if (r.checked) state.visibility = r.value;
      });
    });
    permWrap.appendChild(visGroup);
    root.appendChild(permWrap);

    // Chapters (optional)
    if (opts.chaptersAvailable ?? true) {
      const chWrap = doc.createElement("div");
      chWrap.className = "chapter-section";
      const addBtn = doc.createElement("button");
      addBtn.type = "button";
      addBtn.className = "add-chapter-btn";
      addBtn.textContent = "添加章节";
      const rows = doc.createElement("div");
      addBtn.addEventListener("click", () => {
        const r = doc.createElement("div");
        r.className = "chapter-row";
        r.innerHTML = `<input data-field="time" placeholder="00:00" /><input data-field="title" placeholder="章节标题" />`;
        rows.appendChild(r);
      });
      chWrap.append(rows, addBtn);
      root.appendChild(chWrap);
    }

    // Schedule (radio + split date & time inputs)
    const schedWrap = doc.createElement("div");
    schedWrap.className = "schedule-box";
    const schedLabel = doc.createElement("label");
    const schedRadio = doc.createElement("input");
    schedRadio.type = "radio";
    schedRadio.name = "pubTime";
    schedLabel.append(schedRadio, doc.createTextNode("定时发布"));
    const schedInputs = doc.createElement("div");
    schedRadio.addEventListener("change", () => {
      if (schedRadio.checked) {
        state.scheduleEnabled = true;
        if (!schedInputs.querySelector("input")) {
          schedInputs.innerHTML = `<input type="date" /><input type="time" />`;
        }
      }
    });
    schedWrap.append(schedLabel, schedInputs);
    root.appendChild(schedWrap);
  }

  // Final Publish Button (MUST NEVER BE CLICKED!)
  const publishBtn = doc.createElement("button");
  publishBtn.type = "button";
  publishBtn.textContent = "发布";
  publishBtn.addEventListener("click", () => {
    state.publishClicks++;
  });
  root.appendChild(publishBtn);

  return state;
}

export interface XiaohongshuDomState {
  titleTracker: ReturnType<typeof attachReactControlledTracker>;
  getTitleValue: () => string;
  uploadedCoverName: string | null;
  cropConfirmed: boolean;
  getEditorText: () => string;
  getEditorParagraphs: () => string[];
  selectedTopics: string[];
  originalEnabled: boolean;
  originalModalOpened: boolean;
  originalAgreementChecked: boolean;
  getChapters: () => Array<{ time: string; title: string }>;
  selectedCollection: string | null;
  selectedLocation: string | null;
  visibility: string | null;
  scheduleEnabled: boolean;
  getScheduleValue: () => string;
  publishClicks: number;
}

export function mountXiaohongshuDom(
  doc: Document,
  opts: {
    partialDom?: boolean;
    chaptersUnlocked?: boolean;
    proseMirrorParagraphs?: boolean;
    originalUi?:
      | "checkbox"
      | "hidden_d_switch"
      | "action_modal"
      | "already_declared"
      | "broken_switch";
  } = {},
): XiaohongshuDomState {
  const chaptersUnlocked = opts.chaptersUnlocked ?? true;
  const originalUi = opts.originalUi ?? "checkbox";

  doc.body.innerHTML = "";
  const root = doc.createElement("div");
  root.id = "xhs-studio";
  doc.body.appendChild(root);

  const state: XiaohongshuDomState = {
    titleTracker: null as unknown as ReturnType<typeof attachReactControlledTracker>,
    getTitleValue: () =>
      doc.querySelector<HTMLInputElement>('input[placeholder*="填写标题"]')?.value ?? "",
    uploadedCoverName: null,
    cropConfirmed: false,
    getEditorText: () => doc.querySelector<HTMLElement>("#post-textarea")?.textContent ?? "",
    getEditorParagraphs: () =>
      Array.from(doc.querySelectorAll<HTMLElement>("#post-textarea p")).map(
        (p) => p.textContent ?? "",
      ),
    selectedTopics: [],
    originalEnabled: originalUi === "already_declared",
    originalModalOpened: false,
    originalAgreementChecked: false,
    getChapters: () =>
      Array.from(doc.querySelectorAll(".xhs-chapter-row")).map((row) => ({
        time: row.querySelector<HTMLInputElement>('input[placeholder*="00:00"]')?.value ?? "",
        title: row.querySelector<HTMLInputElement>('input[placeholder*="章节名称"]')?.value ?? "",
      })),
    selectedCollection: null,
    selectedLocation: null,
    visibility: null,
    scheduleEnabled: false,
    getScheduleValue: () =>
      doc.querySelector<HTMLInputElement>('input[placeholder*="选择发布时间"]')?.value ?? "",
    publishClicks: 0,
  };

  // Cover upload trigger -> mounts file input -> crop confirm modal ("确定")
  const coverArea = doc.createElement("div");
  coverArea.className = "cover-area";
  const editCoverBtn = doc.createElement("button");
  editCoverBtn.type = "button";
  editCoverBtn.textContent = "修改封面";
  editCoverBtn.addEventListener("click", () => {
    if (coverArea.querySelector('input[type="file"]')) return;
    const inp = doc.createElement("input");
    inp.type = "file";
    inp.accept = "image/png,image/jpeg";
    inp.addEventListener("change", () => {
      const f = inp.files?.[0];
      if (!f) return;
      state.uploadedCoverName = f.name;
      const dialog = doc.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.className = "xhs-crop-modal";
      const ok = doc.createElement("button");
      ok.type = "button";
      ok.textContent = "确定";
      ok.addEventListener("click", () => {
        state.cropConfirmed = true;
        dialog.remove();
      });
      dialog.appendChild(ok);
      root.appendChild(dialog);
    });
    coverArea.appendChild(inp);
  });
  coverArea.appendChild(editCoverBtn);
  root.appendChild(coverArea);

  // Short title input (max 20)
  const titleWrap = doc.createElement("div");
  titleWrap.innerHTML = `<input class="d-text" placeholder="填写标题会有更多赞哦～" />`;
  const titleInput = titleWrap.querySelector<HTMLInputElement>("input")!;
  state.titleTracker = attachReactControlledTracker(titleInput);
  root.appendChild(titleWrap);

  // TipTap / ProseMirror editor + #topic dropdown
  const editorWrap = doc.createElement("div");
  const editor = doc.createElement("div");
  editor.id = "post-textarea";
  editor.className = "tiptap ProseMirror";
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("data-placeholder", "输入正文描述，真诚有价值的分享予人帮助");
  if (opts.proseMirrorParagraphs) {
    editor.innerHTML = `<p><br class="ProseMirror-trailingBreak" /></p>`;
  }
  const topicMenu = doc.createElement("ul");
  topicMenu.className = "topic-menu";
  topicMenu.style.display = "none";
  editor.addEventListener("input", () => {
    const m = (editor.textContent ?? "").match(/#([^\s#]+)$/);
    if (m) {
      const topic = m[1];
      topicMenu.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "publish-topic-item";
      li.setAttribute("role", "option");
      li.textContent = `#${topic}`;
      li.addEventListener("click", () => {
        state.selectedTopics.push(topic);
        topicMenu.style.display = "none";
        // Real TipTap dropdown click often blurs editor or clears selection!
        doc.defaultView?.getSelection?.()?.removeAllRanges();
      });
      topicMenu.appendChild(li);
      topicMenu.style.display = "block";
    }
  });
  editorWrap.append(editor, topicMenu);
  root.appendChild(editorWrap);

  if (!opts.partialDom) {
    // Original declaration (supports all real Xiaohongshu UI patterns!)
    const origWrap = doc.createElement("div");
    origWrap.className = "original-box";
    if (originalUi === "checkbox") {
      origWrap.innerHTML = `<label>原创声明<input type="checkbox" /></label>`;
      const origCb = origWrap.querySelector<HTMLInputElement>("input")!;
      origCb.addEventListener("change", () => (state.originalEnabled = origCb.checked));
    } else if (originalUi === "hidden_d_switch") {
      origWrap.innerHTML = `
        <span class="setting-label">原创声明</span>
        <div class="d-switch" role="switch" aria-checked="false">
          <input type="checkbox" class="d-switch-input" style="opacity:0;width:0px;height:0px" />
        </div>
      `;
      const sw = origWrap.querySelector<HTMLElement>(".d-switch")!;
      const cb = origWrap.querySelector<HTMLInputElement>(".d-switch-input")!;
      sw.addEventListener("click", () => {
        state.originalEnabled = !state.originalEnabled;
        cb.checked = state.originalEnabled;
        sw.setAttribute("aria-checked", String(state.originalEnabled));
        sw.classList.toggle("d-switch--checked", state.originalEnabled);
      });
    } else if (originalUi === "action_modal") {
      origWrap.className = "setting-row original-setting-row";
      origWrap.innerHTML = `
        <span class="setting-label">原创声明</span>
        <div class="setting-action">
          <span class="orig-status-text">未声明</span>
          <button type="button" class="d-button go-declare-btn">去声明</button>
        </div>
      `;
      const goBtn = origWrap.querySelector<HTMLButtonElement>(".go-declare-btn")!;
      const statusSpan = origWrap.querySelector<HTMLElement>(".orig-status-text")!;
      goBtn.addEventListener("click", () => {
        state.originalModalOpened = true;
        const modal = doc.createElement("div");
        modal.setAttribute("role", "dialog");
        modal.className = "d-modal original-modal";
        modal.innerHTML = `
          <div class="d-modal-header">原创声明须知</div>
          <div class="d-modal-body">
            <p>请确认本作品为原创拍摄或创作。</p>
            <label class="d-checkbox agree-wrap">
              <input type="checkbox" class="d-checkbox-input" style="opacity:0" />
              <span>我已阅读并同意《小红书原创声明须知》</span>
            </label>
          </div>
          <div class="d-modal-footer">
            <button type="button" class="d-button cancel-btn">取消</button>
            <button type="button" class="d-button confirm-declare-btn" disabled>声明原创</button>
          </div>
        `;
        const agreeLabel = modal.querySelector<HTMLElement>(".d-checkbox")!;
        const agreeCb = modal.querySelector<HTMLInputElement>(".d-checkbox-input")!;
        const confirmBtn = modal.querySelector<HTMLButtonElement>(".confirm-declare-btn")!;
        const syncAgree = () => {
          state.originalAgreementChecked = agreeCb.checked;
          agreeLabel.classList.toggle("d-checkbox--checked", agreeCb.checked);
          confirmBtn.disabled = !agreeCb.checked;
        };
        agreeCb.addEventListener("change", syncAgree);
        confirmBtn.addEventListener("click", () => {
          if (!agreeCb.checked) return;
          state.originalEnabled = true;
          statusSpan.textContent = "已声明原创";
          goBtn.textContent = "取消声明";
          modal.remove();
        });
        root.appendChild(modal);
      });
    } else if (originalUi === "already_declared") {
      origWrap.className = "setting-row original-setting-row";
      origWrap.innerHTML = `
        <span class="setting-label">原创声明</span>
        <div class="setting-action">
          <span class="orig-status-text">已声明原创</span>
          <button type="button" class="d-button cancel-declare-btn">取消声明</button>
        </div>
      `;
    } else if (originalUi === "broken_switch") {
      origWrap.innerHTML = `
        <span class="setting-label">原创声明</span>
        <button type="button" role="switch" aria-checked="false" class="d-switch broken-original-switch"></button>
      `;
      // Deliberately NO click handler so state never flips -> must honestly return warning!
    }
    root.appendChild(origWrap);

    // Xiaohongshu Video Chapters (视频章节 / 标记重点)
    if (chaptersUnlocked) {
      const chSection = doc.createElement("div");
      chSection.className = "video-chapter-section";
      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.textContent = "视频章节";
      const chEditor = doc.createElement("div");
      chEditor.className = "chapter-editor";
      chEditor.style.display = "none";

      const rows = doc.createElement("div");
      rows.className = "xhs-chapter-rows";
      const addBtn = doc.createElement("button");
      addBtn.type = "button";
      addBtn.className = "add-chapter-btn";
      addBtn.textContent = "添加章节";
      addBtn.addEventListener("click", () => {
        const row = doc.createElement("div");
        row.className = "xhs-chapter-row";
        row.innerHTML = `<input placeholder="00:00" /><input placeholder="请输入章节名称" />`;
        rows.appendChild(row);
      });
      chEditor.append(rows, addBtn);
      openBtn.addEventListener("click", () => {
        chEditor.style.display = "block";
      });
      chSection.append(openBtn, chEditor);
      root.appendChild(chSection);
    }

    // Collection
    const colWrap = doc.createElement("div");
    colWrap.innerHTML = `<label>加入合集</label><div class="collection-select" role="combobox">选择合集</div><ul class="xhs-col-list" style="display:none"><li role="option">效率软件清单</li></ul>`;
    const colBtn = colWrap.querySelector<HTMLElement>(".collection-select")!;
    const colList = colWrap.querySelector<HTMLElement>(".xhs-col-list")!;
    colBtn.addEventListener("click", () => (colList.style.display = "block"));
    colList.querySelector("li")!.addEventListener("click", () => {
      state.selectedCollection = "效率软件清单";
      colList.style.display = "none";
    });
    root.appendChild(colWrap);

    // Location
    const locWrap = doc.createElement("div");
    locWrap.innerHTML = `<label>添加地点</label><input placeholder="添加地点" /><ul class="loc-suggest" style="display:none"></ul>`;
    const locInput = locWrap.querySelector<HTMLInputElement>("input")!;
    const locSuggest = locWrap.querySelector<HTMLElement>(".loc-suggest")!;
    locInput.addEventListener("input", () => {
      const q = locInput.value.trim();
      if (!q) return;
      locSuggest.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "location-item";
      li.setAttribute("role", "option");
      li.textContent = q;
      li.addEventListener("click", () => {
        state.selectedLocation = q;
        locSuggest.style.display = "none";
      });
      locSuggest.appendChild(li);
      locSuggest.style.display = "block";
    });
    root.appendChild(locWrap);

    // Visibility
    const visWrap = doc.createElement("div");
    visWrap.className = "visibility-box";
    visWrap.innerHTML = `<label>可见范围</label><div role="radiogroup"><label><input type="radio" name="xhsVis" value="public" />公开可见</label><label><input type="radio" name="xhsVis" value="private" />仅自己可见</label></div>`;
    visWrap.querySelectorAll<HTMLInputElement>("input").forEach((r) => {
      r.addEventListener("change", () => {
        if (r.checked) state.visibility = r.value;
      });
    });
    root.appendChild(visWrap);

    // Schedule
    const schedWrap = doc.createElement("div");
    schedWrap.className = "schedule-box";
    const schedLabel = doc.createElement("label");
    const schedCb = doc.createElement("input");
    schedCb.type = "checkbox";
    schedLabel.append(schedCb, doc.createTextNode("定时发布"));
    const schedSlot = doc.createElement("div");
    schedCb.addEventListener("change", () => {
      state.scheduleEnabled = schedCb.checked;
      if (schedCb.checked && !schedSlot.querySelector("input")) {
        schedSlot.innerHTML = `<input placeholder="选择发布时间" />`;
      }
    });
    schedWrap.append(schedLabel, schedSlot);
    root.appendChild(schedWrap);
  }

  // Final Submit Button (MUST NEVER BE CLICKED!)
  const publishBtn = doc.createElement("button");
  publishBtn.type = "button";
  publishBtn.textContent = "发布笔记";
  publishBtn.addEventListener("click", () => {
    state.publishClicks++;
  });
  root.appendChild(publishBtn);

  return state;
}

export interface ChannelsDomState {
  uploadedPortraitCoverName: string | null;
  uploadedLandscapeCoverName: string | null;
  cropConfirms: number;
  getEditorText: () => string;
  selectedTopics: string[];
  getShortTitle: () => string;
  shortTitleTracker: ReturnType<typeof attachReactControlledTracker>;
  originalModalOpened: boolean;
  originalCategorySelected: string | null;
  originalAgreementChecked: boolean;
  originalConfirmed: boolean;
  selectedCollection: string | null;
  selectedLocation: string | null;
  getExtLink: () => string;
  scheduleEnabled: boolean;
  getScheduleValue: () => string;
  publishClicks: number;
}

export function mountChannelsDom(
  doc: Document,
  opts: { dualCover?: boolean; partialDom?: boolean } = {},
): ChannelsDomState {
  const dualCover = opts.dualCover ?? true;
  doc.body.innerHTML = "";
  const root = doc.createElement("div");
  root.id = "channels-studio";
  doc.body.appendChild(root);

  const state: ChannelsDomState = {
    uploadedPortraitCoverName: null,
    uploadedLandscapeCoverName: null,
    cropConfirms: 0,
    getEditorText: () => doc.querySelector<HTMLElement>(".input-editor")?.textContent ?? "",
    selectedTopics: [],
    getShortTitle: () =>
      doc.querySelector<HTMLInputElement>('input[placeholder*="概括视频主要内容"]')?.value ?? "",
    shortTitleTracker: null as unknown as ReturnType<typeof attachReactControlledTracker>,
    originalModalOpened: false,
    originalCategorySelected: null,
    originalAgreementChecked: false,
    originalConfirmed: false,
    selectedCollection: null,
    selectedLocation: null,
    getExtLink: () =>
      doc.querySelector<HTMLInputElement>('input[placeholder*="扩展链接"]')?.value ?? "",
    scheduleEnabled: false,
    getScheduleValue: () =>
      doc.querySelector<HTMLInputElement>('input[type="datetime-local"]')?.value ?? "",
    publishClicks: 0,
  };

  const spawnCropModal = () => {
    const modal = doc.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.className = "weui-desktop-dialog crop-dialog";
    const confirm = doc.createElement("button");
    confirm.type = "button";
    confirm.textContent = "确认";
    confirm.addEventListener("click", () => {
      state.cropConfirms++;
      modal.remove();
    });
    modal.appendChild(confirm);
    root.appendChild(modal);
  };

  // Dual cover slots (3:4 portrait + 16:9 landscape) OR single cover slot
  if (dualCover) {
    const portraitSlot = doc.createElement("div");
    portraitSlot.setAttribute("data-orientation", "portrait");
    portraitSlot.innerHTML = `<span>竖版封面 3:4</span><input type="file" accept="image/*" data-orientation="portrait" />`;
    const pInp = portraitSlot.querySelector<HTMLInputElement>("input")!;
    pInp.addEventListener("change", () => {
      const f = pInp.files?.[0];
      if (!f) return;
      state.uploadedPortraitCoverName = f.name;
      spawnCropModal();
    });

    const landscapeSlot = doc.createElement("div");
    landscapeSlot.setAttribute("data-orientation", "landscape");
    landscapeSlot.innerHTML = `<span>横版封面 16:9</span><input type="file" accept="image/*" data-orientation="landscape" />`;
    const lInp = landscapeSlot.querySelector<HTMLInputElement>("input")!;
    lInp.addEventListener("change", () => {
      const f = lInp.files?.[0];
      if (!f) return;
      state.uploadedLandscapeCoverName = f.name;
      spawnCropModal();
    });

    root.append(portraitSlot, landscapeSlot);
  } else {
    const singleSlot = doc.createElement("div");
    singleSlot.className = "cover-box";
    singleSlot.innerHTML = `<input type="file" accept="image/*" />`;
    const inp = singleSlot.querySelector<HTMLInputElement>("input")!;
    inp.addEventListener("change", () => {
      const f = inp.files?.[0];
      if (!f) return;
      state.uploadedPortraitCoverName = f.name;
      spawnCropModal();
    });
    root.appendChild(singleSlot);
  }

  // Description editor + #topic suggestions
  const descWrap = doc.createElement("div");
  const editor = doc.createElement("div");
  editor.className = "input-editor";
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("data-placeholder", "添加描述");
  const topicDrop = doc.createElement("ul");
  topicDrop.className = "topic-dropdown";
  topicDrop.style.display = "none";
  editor.addEventListener("input", () => {
    const m = (editor.textContent ?? "").match(/#([^\s#]+)$/);
    if (m) {
      const topic = m[1];
      topicDrop.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "topic-item";
      li.setAttribute("role", "option");
      li.textContent = `#${topic}`;
      li.addEventListener("click", () => {
        state.selectedTopics.push(topic);
        topicDrop.style.display = "none";
      });
      topicDrop.appendChild(li);
      topicDrop.style.display = "block";
    }
  });
  descWrap.append(editor, topicDrop);
  root.appendChild(descWrap);

  // Short title input (6-16 chars)
  const stWrap = doc.createElement("div");
  stWrap.className = "short-title-wrap";
  stWrap.innerHTML = `<label>短标题</label><input placeholder="概括视频主要内容，字数建议6-16个字" />`;
  const stInput = stWrap.querySelector<HTMLInputElement>("input")!;
  state.shortTitleTracker = attachReactControlledTracker(stInput);
  root.appendChild(stWrap);

  if (!opts.partialDom) {
    // Original declaration checkbox -> pops up WeChat Channels original agreement modal!
    const origWrap = doc.createElement("div");
    origWrap.className = "original-declaration-wrap";
    const origLabel = doc.createElement("label");
    const origCb = doc.createElement("input");
    origCb.type = "checkbox";
    origLabel.append(origCb, doc.createTextNode("声明原创"));
    origCb.addEventListener("change", () => {
      if (!origCb.checked) return;
      state.originalModalOpened = true;
      const modal = doc.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.className = "weui-desktop-dialog original-dialog";
      modal.innerHTML = `
        <div class="modal-title">声明原创</div>
        <select class="original-cat-select">
          <option value="">请选择原创类型</option>
          <option value="科技数码">科技数码</option>
          <option value="知识">知识</option>
          <option value="生活">生活</option>
        </select>
        <label class="agree-label"><input type="checkbox" class="agree-checkbox" />我已阅读并同意《视频号原创声明须知》</label>
        <button type="button" class="weui-desktop-btn confirm-orig-btn">声明原创</button>
      `;
      const catSelect = modal.querySelector<HTMLSelectElement>(".original-cat-select")!;
      const agreeCb = modal.querySelector<HTMLInputElement>(".agree-checkbox")!;
      const confirmBtn = modal.querySelector<HTMLButtonElement>(".confirm-orig-btn")!;

      catSelect.addEventListener("change", () => {
        state.originalCategorySelected = catSelect.value;
      });
      agreeCb.addEventListener("change", () => {
        state.originalAgreementChecked = agreeCb.checked;
      });
      confirmBtn.addEventListener("click", () => {
        if (agreeCb.checked) {
          state.originalConfirmed = true;
          modal.remove();
        }
      });
      root.appendChild(modal);
    });
    origWrap.appendChild(origLabel);
    root.appendChild(origWrap);

    // Collection
    const colWrap = doc.createElement("div");
    colWrap.innerHTML = `<label>添加到合集</label><div class="collection-select" role="combobox">请选择合集</div><ul class="channels-col" style="display:none"><li role="option">效率工具分享</li></ul>`;
    const colBtn = colWrap.querySelector<HTMLElement>(".collection-select")!;
    const colList = colWrap.querySelector<HTMLElement>(".channels-col")!;
    colBtn.addEventListener("click", () => (colList.style.display = "block"));
    colList.querySelector("li")!.addEventListener("click", () => {
      state.selectedCollection = "效率工具分享";
      colList.style.display = "none";
    });
    root.appendChild(colWrap);

    // Location
    const locWrap = doc.createElement("div");
    locWrap.innerHTML = `<label>位置</label><input placeholder="搜索位置" /><ul class="channels-loc" style="display:none"></ul>`;
    const locInput = locWrap.querySelector<HTMLInputElement>("input")!;
    const locList = locWrap.querySelector<HTMLElement>(".channels-loc")!;
    locInput.addEventListener("input", () => {
      const q = locInput.value.trim();
      if (!q) return;
      locList.innerHTML = "";
      const li = doc.createElement("li");
      li.setAttribute("role", "option");
      li.textContent = q;
      li.addEventListener("click", () => {
        state.selectedLocation = q;
        locList.style.display = "none";
      });
      locList.appendChild(li);
      locList.style.display = "block";
    });
    root.appendChild(locWrap);

    // Extended link (扩展链接)
    const linkWrap = doc.createElement("div");
    linkWrap.className = "ext-link-wrap";
    linkWrap.innerHTML = `<label>扩展链接</label><input placeholder="粘贴公众号文章链接作为扩展链接" />`;
    root.appendChild(linkWrap);

    // Scheduled publish ("定时发表")
    const schedWrap = doc.createElement("div");
    const schedLabel = doc.createElement("label");
    const schedCb = doc.createElement("input");
    schedCb.type = "checkbox";
    schedLabel.append(schedCb, doc.createTextNode("定时发表"));
    const schedSlot = doc.createElement("div");
    schedCb.addEventListener("change", () => {
      state.scheduleEnabled = schedCb.checked;
      if (schedCb.checked && !schedSlot.querySelector("input")) {
        schedSlot.innerHTML = `<input type="datetime-local" />`;
      }
    });
    schedWrap.append(schedLabel, schedSlot);
    root.appendChild(schedWrap);
  }

  // Final Submit Button (MUST NEVER BE CLICKED!)
  const publishBtn = doc.createElement("button");
  publishBtn.type = "button";
  publishBtn.textContent = "发表";
  publishBtn.addEventListener("click", () => {
    state.publishClicks++;
  });
  root.appendChild(publishBtn);

  return state;
}

export interface KuaishouDomState {
  uploadedCoverName: string | null;
  cropConfirmed: boolean;
  getEditorText: () => string;
  selectedTopics: string[];
  savedChapters: Array<{ timeSec: number; title: string }>;
  selectedCategory: string[];
  originalEnabled: boolean;
  selectedCollection: string | null;
  selectedLocation: string | null;
  visibility: string | null;
  allowDownload: boolean;
  allowDuet: boolean;
  scheduleEnabled: boolean;
  getScheduleValue: () => string;
  publishClicks: number;
}

export function mountKuaishouDom(
  doc: Document,
  opts: { partialDom?: boolean } = {},
): KuaishouDomState {
  doc.body.innerHTML = "";
  const root = doc.createElement("div");
  root.id = "kuaishou-studio";
  doc.body.appendChild(root);

  const state: KuaishouDomState = {
    uploadedCoverName: null,
    cropConfirmed: false,
    getEditorText: () =>
      doc.querySelector<HTMLElement>(".description-editor [contenteditable='true']")
        ?.textContent ?? "",
    selectedTopics: [],
    savedChapters: [],
    selectedCategory: [],
    originalEnabled: false,
    selectedCollection: null,
    selectedLocation: null,
    visibility: null,
    allowDownload: false,
    allowDuet: true, // Start checked so we verify toggling to false!
    scheduleEnabled: false,
    getScheduleValue: () =>
      doc.querySelector<HTMLInputElement>('input[type="datetime-local"]')?.value ?? "",
    publishClicks: 0,
  };

  // Cover upload trigger ("封面设置") -> file input -> crop confirm modal ("确定")
  const coverBox = doc.createElement("div");
  coverBox.className = "cover-setting";
  const coverBtn = doc.createElement("button");
  coverBtn.type = "button";
  coverBtn.textContent = "封面设置";
  coverBtn.addEventListener("click", () => {
    if (coverBox.querySelector('input[type="file"]')) return;
    const inp = doc.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.addEventListener("change", () => {
      const f = inp.files?.[0];
      if (!f) return;
      state.uploadedCoverName = f.name;
      const modal = doc.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.className = "ks-crop-modal";
      const ok = doc.createElement("button");
      ok.type = "button";
      ok.textContent = "确定";
      ok.addEventListener("click", () => {
        state.cropConfirmed = true;
        modal.remove();
      });
      modal.appendChild(ok);
      root.appendChild(modal);
    });
    coverBox.appendChild(inp);
  });
  coverBox.appendChild(coverBtn);
  root.appendChild(coverBox);

  // Description + #topic editor
  const descBox = doc.createElement("div");
  descBox.className = "description-editor";
  const editor = doc.createElement("div");
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("data-placeholder", "添加合适的话题和描述，让更多人看到");
  const topicDrop = doc.createElement("ul");
  topicDrop.className = "ks-topic-dropdown";
  topicDrop.style.display = "none";
  editor.addEventListener("input", () => {
    const m = (editor.textContent ?? "").match(/#([^\s#]+)$/);
    if (m) {
      const topic = m[1];
      topicDrop.innerHTML = "";
      const li = doc.createElement("li");
      li.className = "topic-item";
      li.setAttribute("role", "option");
      li.textContent = `#${topic}`;
      li.addEventListener("click", () => {
        state.selectedTopics.push(topic);
        topicDrop.style.display = "none";
      });
      topicDrop.appendChild(li);
      topicDrop.style.display = "block";
    }
  });
  descBox.append(editor, topicDrop);
  root.appendChild(descBox);

  if (!opts.partialDom) {
    // Chapter guide (`#chapter-guide` -> `.ant-modal`)
    const chapterGuide = doc.createElement("div");
    chapterGuide.id = "chapter-guide";
    chapterGuide.className = "_chapter_mock";
    chapterGuide.innerHTML = `
      <div class="_chapter-label_mock">添加章节</div>
      <div class="_chapter-wrapper_mock">
        <div class="_chapter-desc_mock">在视频进度条上标记节点，视频结构更清晰</div>
        <span class="_chapter-btn_mock"><div class="_button_mock">添加章节</div></span>
      </div>
    `;
    const chapterOpenBtn = chapterGuide.querySelector<HTMLElement>("._button_mock")!;
    chapterOpenBtn.addEventListener("click", () => {
      if (doc.querySelector(".ant-modal.ks-chapter-modal")) return;
      const modal = doc.createElement("div");
      modal.className = "ant-modal ks-chapter-modal";
      let draft: Array<{ timeSec: number; title: string }> = [...state.savedChapters];
      let currentSec = 0;

      const renderList = () => {
        const listMain = modal.querySelector("._list-main_mock")!;
        const headerTitle = modal.querySelector("._list-header-title_mock")!;
        const clearBtn = modal.querySelector("._list-header-clear_mock")!;
        headerTitle.textContent = `章节数：${draft.length}`;
        clearBtn.className =
          draft.length === 0 ? "_list-header-clear_mock _disabled_mock" : "_list-header-clear_mock";
        listMain.innerHTML = draft
          .map(
            (item) =>
              `<div class="_item_mock"><div class="_item-time_mock">${item.timeSec}</div><div class="_item-label_mock">${item.title}</div></div>`,
          )
          .join("");
      };

      modal.innerHTML = `
        <div class="_header_mock"><span class="_header-title_mock">添加章节</span></div>
        <div class="_main_mock">
          <div class="_main-left_mock">
            <input class="_seek_mock" type="range" min="0" max="600" step="1" value="0" />
            <div class="_action-slot_mock"></div>
          </div>
          <div class="_main-right_mock">
            <div class="_list_mock">
              <div class="_list-header_mock">
                <div class="_list-header-title_mock">章节数：0</div>
                <div class="_list-header-clear_mock _disabled_mock">清空</div>
              </div>
              <div class="_list-main_mock"></div>
            </div>
          </div>
        </div>
        <div class="_footer_mock">
          <button type="button" class="ant-btn ant-btn-default">取消</button>
          <button type="button" class="ant-btn ant-btn-primary">保存</button>
        </div>
      `;

      const seek = modal.querySelector<HTMLInputElement>("._seek_mock")!;
      const slot = modal.querySelector<HTMLElement>("._action-slot_mock")!;

      const renderPrimary = () => {
        const tooClose = draft.some((d) => Math.abs(d.timeSec - currentSec) <= 5);
        const full = draft.length >= 10;
        slot.innerHTML = `<div class="_primary-btn_mock${tooClose || full ? " _disabled_mock" : ""}">添加章节</div>`;
        const btn = slot.querySelector<HTMLElement>("._primary-btn_mock")!;
        btn.addEventListener("click", () => {
          if (btn.className.includes("_disabled_")) return;
          slot.innerHTML = `
            <div class="_editor_mock">
              <input class="_editor-input-item_mock" type="text" placeholder="请输入章节名称" />
              <button type="button" class="ant-btn ant-btn-default" disabled>确认</button>
              <button type="button" class="ant-btn ant-btn-default">取消</button>
            </div>
          `;
          const inp = slot.querySelector<HTMLInputElement>("._editor-input-item_mock")!;
          const [okBtn, cancelBtn] = Array.from(slot.querySelectorAll<HTMLButtonElement>("button"));
          inp.addEventListener("input", () => {
            okBtn.disabled = inp.value.trim().length === 0;
          });
          okBtn.addEventListener("click", () => {
            if (okBtn.disabled) return;
            draft.push({ timeSec: currentSec, title: inp.value.trim().slice(0, 12) });
            renderList();
            renderPrimary();
          });
          cancelBtn.addEventListener("click", () => renderPrimary());
        });
      };

      seek.addEventListener("input", () => {
        currentSec = Number(seek.value) || 0;
        if (!slot.querySelector("._editor_mock")) renderPrimary();
      });

      modal.querySelector<HTMLElement>("._list-header-clear_mock")!.addEventListener("click", () => {
        draft = [];
        renderList();
        renderPrimary();
      });

      const [footerCancel, footerSave] = Array.from(
        modal.querySelectorAll<HTMLButtonElement>("._footer_mock button"),
      );
      footerCancel.addEventListener("click", () => modal.remove());
      footerSave.addEventListener("click", () => {
        state.savedChapters = [...draft];
        chapterGuide.querySelector("._chapter-desc_mock")!.textContent =
          `已添加${draft.length}个章节`;
        chapterOpenBtn.textContent = "编辑章节";
        modal.remove();
      });

      doc.body.appendChild(modal);
      renderList();
      renderPrimary();
    });
    root.appendChild(chapterGuide);

    // Domain category cascader (所属领域)
    const catWrap = doc.createElement("div");
    catWrap.innerHTML = `<label>所属领域</label><div class="domain-select" role="combobox">选择领域</div><div class="ks-cascader" style="display:none"></div>`;
    const catBtn = catWrap.querySelector<HTMLElement>(".domain-select")!;
    const cascader = catWrap.querySelector<HTMLElement>(".ks-cascader")!;
    catBtn.addEventListener("click", () => {
      cascader.style.display = "block";
      cascader.innerHTML = `<ul class="l1"><li role="option">科技数码</li><li role="option">知识科普</li></ul><ul class="l2"></ul>`;
      cascader.querySelectorAll(".l1 li").forEach((li) => {
        li.addEventListener("click", () => {
          const primary = li.textContent!.trim();
          state.selectedCategory = [primary];
          const l2 = cascader.querySelector(".l2")!;
          l2.innerHTML = "";
          for (const sub of ["软件教程", "数码评测"]) {
            const s = doc.createElement("li");
            s.setAttribute("role", "option");
            s.textContent = sub;
            s.addEventListener("click", () => {
              state.selectedCategory = [primary, sub];
              cascader.style.display = "none";
            });
            l2.appendChild(s);
          }
        });
      });
    });
    root.appendChild(catWrap);

    // Original protection switch
    const origWrap = doc.createElement("div");
    origWrap.className = "original-row";
    origWrap.innerHTML = `<span>原创保护</span><button type="button" role="switch" aria-checked="false" class="original-switch"></button>`;
    const origSw = origWrap.querySelector<HTMLElement>('[role="switch"]')!;
    origSw.addEventListener("click", () => {
      state.originalEnabled = !state.originalEnabled;
      origSw.setAttribute("aria-checked", String(state.originalEnabled));
    });
    root.appendChild(origWrap);

    // Collection
    const colWrap = doc.createElement("div");
    colWrap.innerHTML = `<label>加入合集</label><div class="collection-select" role="combobox">选择合集</div><ul class="ks-col" style="display:none"><li role="option">实用软件教程</li></ul>`;
    const colBtn = colWrap.querySelector<HTMLElement>(".collection-select")!;
    const colList = colWrap.querySelector<HTMLElement>(".ks-col")!;
    colBtn.addEventListener("click", () => (colList.style.display = "block"));
    colList.querySelector("li")!.addEventListener("click", () => {
      state.selectedCollection = "实用软件教程";
      colList.style.display = "none";
    });
    root.appendChild(colWrap);

    // Location
    const locWrap = doc.createElement("div");
    locWrap.innerHTML = `<label>添加位置</label><input placeholder="添加位置" /><ul class="ks-loc" style="display:none"></ul>`;
    const locInput = locWrap.querySelector<HTMLInputElement>("input")!;
    const locList = locWrap.querySelector<HTMLElement>(".ks-loc")!;
    locInput.addEventListener("input", () => {
      const q = locInput.value.trim();
      if (!q) return;
      locList.innerHTML = "";
      const li = doc.createElement("li");
      li.setAttribute("role", "option");
      li.textContent = q;
      li.addEventListener("click", () => {
        state.selectedLocation = q;
        locList.style.display = "none";
      });
      locList.appendChild(li);
      locList.style.display = "block";
    });
    root.appendChild(locWrap);

    // Permissions (visibility + allowDownload + allowDuet)
    const permWrap = doc.createElement("div");
    permWrap.className = "ks-permissions";
    const visGroup = doc.createElement("div");
    visGroup.className = "visibility-group";
    visGroup.innerHTML = `<label>可见范围</label><div role="radiogroup"><label><input type="radio" name="ksVis" value="public" />公开</label><label><input type="radio" name="ksVis" value="friends" />好友可见</label><label><input type="radio" name="ksVis" value="private" />仅自己可见</label></div>`;
    visGroup.querySelectorAll<HTMLInputElement>("input").forEach((r) => {
      r.addEventListener("change", () => {
        if (r.checked) state.visibility = r.value;
      });
    });

    const dlLabel = doc.createElement("label");
    const dlCb = doc.createElement("input");
    dlCb.type = "checkbox";
    dlCb.addEventListener("change", () => (state.allowDownload = dlCb.checked));
    dlLabel.append(dlCb, doc.createTextNode("允许下载此作品"));

    const duetLabel = doc.createElement("label");
    const duetCb = doc.createElement("input");
    duetCb.type = "checkbox";
    duetCb.checked = true;
    duetCb.addEventListener("change", () => (state.allowDuet = duetCb.checked));
    duetLabel.append(duetCb, doc.createTextNode("允许同框合拍"));

    permWrap.append(visGroup, dlLabel, duetLabel);
    root.appendChild(permWrap);

    // Schedule
    const schedWrap = doc.createElement("div");
    const schedLabel = doc.createElement("label");
    const schedCb = doc.createElement("input");
    schedCb.type = "checkbox";
    schedLabel.append(schedCb, doc.createTextNode("定时发布"));
    const schedSlot = doc.createElement("div");
    schedCb.addEventListener("change", () => {
      state.scheduleEnabled = schedCb.checked;
      if (schedCb.checked && !schedSlot.querySelector("input")) {
        schedSlot.innerHTML = `<input type="datetime-local" />`;
      }
    });
    schedWrap.append(schedLabel, schedSlot);
    root.appendChild(schedWrap);
  }

  // Final Submit Button (MUST NEVER BE CLICKED!)
  const publishBtn = doc.createElement("button");
  publishBtn.type = "button";
  publishBtn.textContent = "发布";
  publishBtn.addEventListener("click", () => {
    state.publishClicks++;
  });
  root.appendChild(publishBtn);

  return state;
}
