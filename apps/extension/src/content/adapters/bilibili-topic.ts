import {
  isDomEngineFastMode, isElementVisible, isForbiddenPublishText, normalizeText, setNativeInputValue, sleep,
  type StepCallbackReturn,
} from "../core/dom-engine";
import { inspectPlatformPageState } from "../core/automation-probes";

type TopicResult = Exclude<StepCallbackReturn, string>;

const RECOMMENDATION = ".tag-topic-list .hot-tag-item";
const LEGACY = ".activity-list button, .activity-list li, .activity-list > span, .topic-item";
const SELECTED = '.active, .selected, .is-active, .is-selected, [aria-pressed="true"], [aria-selected="true"], [aria-checked="true"]';
const CHECKED = ".check-radio-v2-box-checked, [role=radio][aria-checked=true], input[type=radio]:checked";
const RESULT = ".dialog-item .topic-tag-name";
const DIALOG = '.bcc-dialog, [role="dialog"]';
const RESULT_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 600;
const SEARCH_BLOCKED = /请先登录|登录失效|未登录|验证码|安全验证|身份验证|滑块验证|访问受限|访问异常|风控|请求过多|频繁|稍后再试|账号异常|操作过快/;
const BLOCK_CODE = /(?:^|\D)(?:-352|-412|429)(?!\d)/;
const OPT_IN = /报名|授权|付费|大赛|征稿|挑战赛|签约|同意|协议|条款|参加活动|参与活动/;
const inProgress = new WeakSet<Document>();
const legacyClicks = new WeakMap<HTMLElement, string>();

function visible<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T[] {
  return Array.from(root.querySelectorAll<T>(selector)).filter(isElementVisible);
}

function nameOf(text: string | null): string {
  return normalizeText(text).replace(/^#(.*?)#?$/, "$1").trim();
}

function clickable(el: HTMLElement): boolean {
  const button = el.closest("button");
  return !el.closest('a[href], [disabled], [aria-disabled="true"], .disabled, .is-disabled, [inert]') &&
    !(button?.form && button.type !== "button") && !isForbiddenPublishText((button ?? el).textContent ?? "");
}

function assertOrdinary(row: HTMLElement): void {
  if (row.querySelector('.topic-activity-icon, input[type="checkbox"], [role="checkbox"]') ||
    OPT_IN.test(row.textContent ?? "")) throw new Error("涉及活动或条款，请手动核对");
}

function assertDialog(dialog: HTMLElement, selected?: HTMLElement): void {
  const other = visible(dialog, ".dialog-item").some(row =>
    row !== selected && (row.matches(SELECTED) || row.querySelector(CHECKED)));
  if (other) throw new Error("弹窗中已有其他选择，已停止操作");
  // Only ignore unrelated results and the exact informational eligibility tip.
  const frame = dialog.cloneNode(true) as HTMLElement;
  frame.querySelectorAll(".dialog-item").forEach(el => el.remove());
  const help = "提示：最多可选1个话题；如果稿件与所选活动话题要求不符合，可能会无法参加活动哦~";
  for (const hint of frame.querySelectorAll(".topic-dialog-head .bcc-popover")) {
    if (normalizeText(hint.textContent) === help && !hint.querySelector("button, a, input, [role=button], [role=checkbox]")) {
      hint.remove();
    }
  }
  assertOrdinary(frame);
}

async function waitFor<T>(read: () => T | undefined, timeout: number, reason: string): Promise<T> {
  const fast = isDomEngineFastMode();
  const deadline = Date.now() + (fast ? 180 : timeout);
  do {
    const value = read();
    if (value !== undefined) return value;
    await sleep(fast ? 5 : 70);
  } while (Date.now() < deadline);
  throw new Error(reason);
}

// A plain tag with the same text isn't a selected topic. Never remove either kind here.
function checkSelection(doc: Document, name: string): boolean {
  const chips = visible(doc, ".label-item-v2-container");
  const chipName = (chip: HTMLElement) => nameOf((chip.querySelector(".label-item-v2-content") ?? chip).textContent);
  const topics = chips.filter(chip => chip.querySelector(".topic-icon")).map(chipName);
  if (!doc.querySelector(".tag-topic-wrp, .tag-topic-list")) {
    topics.push(...visible(doc, LEGACY).filter(el => el.matches(SELECTED)).map(el => nameOf(el.textContent)));
  }
  const other = topics.find(topic => topic !== name);
  if (other !== undefined) throw new Error("保留已有话题「" + other + "」，未自动替换");
  if (topics.includes(name)) return true;
  if (chips.length >= 10) throw new Error("标签和话题已占满 10 个名额，请手动腾出 1 个名额");
  if (chips.some(chip => chipName(chip) === name)) {
    throw new Error("已有同名普通标签，请先手动核对，未将普通标签当作话题");
  }
  return false;
}

function dialogButton(dialog: HTMLElement, label: string): HTMLButtonElement | undefined {
  const candidates = visible<HTMLButtonElement>(dialog, label === "取消" ? "button.submit-cancel" : "button")
    .filter(button => button.closest(DIALOG) === dialog && normalizeText(button.textContent) === label && clickable(button));
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function searchAndSelect(doc: Document, name: string, onRetry: () => void): Promise<void> {
  const originalUrl = doc.location?.href;
  const triggers = visible(doc, ".tag-topic-wrp .tag-more")
    .filter(el => /^搜索更多话题\s*[>＞]?$/.test(normalizeText(el.textContent)));
  if (triggers.length !== 1 || !clickable(triggers[0])) throw new Error("未找到唯一可用的「搜索更多话题」入口");
  triggers[0].click();
  const dialog = await waitFor(() => {
    const heads = visible(doc, ".topic-dialog-head");
    return heads.length === 1 ? heads[0].closest<HTMLElement>(DIALOG) ?? undefined : undefined;
  }, 4000, "未找到本次打开的话题弹窗，请手动检查页面");
  try {
    const input = await waitFor(() => {
      const boxes = visible<HTMLInputElement>(dialog, ".topic-dialog-search input");
      return boxes.length === 1 && boxes[0].closest(DIALOG) === dialog ? boxes[0] : undefined;
    }, 3000, "未找到话题搜索框");
    if (!dialogButton(dialog, "取消")) throw new Error("取消按钮不可用");
    const results = () => visible(dialog, RESULT).filter(el => el.closest(DIALOG) === dialog);
    const signature = (items: HTMLElement[]) => JSON.stringify(items.map(el => nameOf(el.textContent)));
    let before = signature(results());
    const assertCurrent = (expected = name) => {
      if (doc.location?.href !== originalUrl || !isElementVisible(input) || input.value !== expected ||
        input.readOnly || !clickable(input) ||
        visible(doc, DIALOG).some(el => el !== dialog && !el.contains(dialog))) {
        throw new Error("话题弹窗或关键词已变化，已停止操作");
      }
      const indicators = visible(doc, '[role="alert"], .bcc-toast, .bcc-message, .bili-toast, .geetest_panel, .captcha_verify_container');
      const blocked = indicators.some(el => el.matches(".geetest_panel, .captcha_verify_container") ||
        SEARCH_BLOCKED.test(el.textContent ?? "") || BLOCK_CODE.test(el.textContent ?? ""));
      const notice = dialog.innerText ?? dialog.textContent ?? "";
      if (blocked || SEARCH_BLOCKED.test(notice) ||
        /(?:^|\D)-(?:352|412)\b|(?:HTTP|状态码|错误码|请求失败)\s*[:：]?\s*429\b/i.test(notice)) {
        throw new Error("页面提示登录、验证或访问限制，已停止话题查询，请在网页核对");
      }
      if (/没有找到相关话题|暂无相关话题|未搜索到相关话题/.test(notice)) {
        throw new Error("站内提示没有相关话题，未重试，请核对名称");
      }
    };
    assertCurrent("");
    assertDialog(dialog);
    setNativeInputValue(input, name, { blur: false });
    // Ignore previous/default results until a new list has settled after the debounced input.
    let last = "";
    let changedAt = 0;
    const fast = isDomEngineFastMode();
    const timeout = fast ? 180 : RESULT_TIMEOUT_MS;
    let deadline = Date.now() + timeout;
    let finalAttempt = false;
    let option: HTMLElement;
    while (true) {
      assertCurrent();
      const items = results();
      const current = signature(items);
      const fresh = items.length && current !== before &&
        !visible(dialog, '[aria-busy="true"], .loading, .is-loading, .bcc-loading').length;
      if (!fresh || last !== current) {
        last = fresh ? current : "";
        changedAt = Date.now();
      } else if (Date.now() - changedAt >= (fast ? 10 : 240)) {
        const exact = items.filter(el => nameOf(el.textContent) === name);
        if (exact.length > 1) throw new Error("搜索到多个同名话题，请手动选择");
        if (exact.length) {
          option = exact[0];
          break;
        }
      }
      if (Date.now() < deadline) {
        await sleep(fast ? 5 : 70);
        continue;
      }
      if (finalAttempt) throw new Error("未等到新的完全同名搜索结果，请手动核对");
      await sleep(fast ? 12 : RETRY_DELAY_MS);
      assertCurrent();
      assertDialog(dialog);
      if (checkSelection(doc, name)) return;
      const state = inspectPlatformPageState("bilibili", doc);
      if (state.needsLogin || state.hasCaptcha || state.uploadError || state.platform !== "bilibili") {
        throw new Error(state.reason ?? "投稿页状态已变化，已停止话题查询");
      }
      const candidates = results();
      const late = candidates.some(el => nameOf(el.textContent) === name) && signature(candidates) !== before;
      if (!late) {
        before = signature(candidates);
        // Vue ignores a second write of the same string. Clear the owned field
        // for one update cycle, then send exactly one more nonempty keyword.
        setNativeInputValue(input, "", { blur: false });
        await Promise.resolve();
        assertCurrent("");
        onRetry();
        setNativeInputValue(input, name, { blur: false });
      }
      finalAttempt = true;
      deadline = Date.now() + timeout;
    }
    const row = option.closest<HTMLElement>(".dialog-item")!;
    assertOrdinary(row);
    assertDialog(dialog);
    if (!clickable(option)) throw new Error("搜索结果不可选");
    if (checkSelection(doc, name)) return;
    option.click();
    await sleep(fast ? 5 : 180);
    if (isElementVisible(dialog)) {
      assertCurrent();
      assertOrdinary(row);
      assertDialog(dialog, row);
      if (!isElementVisible(option) || nameOf(option.textContent) !== name) throw new Error("所选话题已变化，未确认");
      if (row.querySelector(".check-radio-v2-box, [role=radio], input[type=radio]") && !row.querySelector(CHECKED)) {
        throw new Error("话题单选框未选中，未确认");
      }
      const confirm = dialogButton(dialog, "确定");
      if (!confirm) throw new Error("未找到话题弹窗内唯一可用的确定按钮");
      checkSelection(doc, name);
      confirm.click();
    }
    await waitFor(() => (!isElementVisible(dialog) && checkSelection(doc, name)) || undefined,
      3000, "未能验证话题已添加，请手动核对标签栏");
  } finally {
    if (isElementVisible(dialog)) {
      const cancel = dialogButton(dialog, "取消");
      if (!cancel) throw new Error("无法安全取消本次话题弹窗，请手动关闭");
      cancel.click();
      await waitFor(() => !isElementVisible(dialog) || undefined, 900, "取消后弹窗仍未关闭，请手动检查");
    }
  }
}

/** Select a single exact topic via the uploader UI. No enrollment, agreement or submission. */
export async function fillBilibiliTopic(doc: Document, rawName: string): Promise<TopicResult> {
  const name = nameOf(rawName);
  if (!name) return { status: "skipped", message: "未配置话题" };
  let prefix = "话题「" + name + "」";
  if (inProgress.has(doc)) return { status: "warning", message: prefix + "已有话题操作正在进行" };
  inProgress.add(doc);
  try {
    if (checkSelection(doc, name)) return { status: "success", message: prefix + "已选中，无需重复添加" };
    if (visible(doc, DIALOG + ", .topic-dialog-head").length) throw new Error("已有弹窗打开，请先手动关闭后重试");
    if (visible<HTMLInputElement>(doc, ".tag-input-wrp input").some(input => input.value.trim())) {
      throw new Error("标签框中仍有待处理的文字，请手动核对");
    }
    const modern = !!doc.querySelector(".tag-topic-wrp, .tag-topic-list");
    const selector = modern ? RECOMMENDATION : LEGACY;
    const matches = visible(doc, selector).filter(el => nameOf(el.textContent) === name ||
      (modern && visible(el, "span").some(span => nameOf(span.textContent) === name)));
    if (matches.length > 1) throw new Error("推荐列表中有多个同名话题，请手动选择");
    if (!matches.length) {
      await searchAndSelect(doc, name, () => { prefix += "已重试 1 次，"; });
      return { status: "success", message: prefix + "已搜索并验证选中", selectorUsed: RESULT };
    }
    const row = matches[0];
    assertOrdinary(row);
    const target = visible(row, "span").find(el => nameOf(el.textContent) === name) ?? row;
    if (!clickable(target)) throw new Error("推荐项不可用，请手动选择");
    if (!modern && legacyClicks.get(row) === name) throw new Error("旧版页面已点击过该话题，请手动核对，未重复点击");
    target.click();
    if (!modern && row.matches(".activity-list button") && !doc.querySelector(".tag-pre-wrp, .label-item-v2-container") &&
      !row.matches("[aria-pressed], [aria-selected], [aria-checked], " + SELECTED)) {
      legacyClicks.set(row, name);
      if (visible(doc, DIALOG).length) throw new Error("旧版页面弹出确认窗口，请手动核对");
      // Unverifiable, so not a success: a fully automatic publish must stop here.
      return { status: "warning", message: prefix + "已点击，旧版页面未提供选中状态，请复核", selectorUsed: selector };
    }
    await waitFor(() => checkSelection(doc, name) || undefined, 2800, "点击后未能验证话题已添加，请手动核对标签栏");
    return { status: "success", message: prefix + "已从推荐列表选中并验证", selectorUsed: selector };
  } catch (error) {
    return { status: "warning", message: prefix + (error instanceof Error ? error.message : "选择失败，请手动核对") };
  } finally {
    inProgress.delete(doc);
  }
}
