/**
 * 把插件包裹放进输入框（草案 §4）：示例卡「引入」、插件界面 `chat.insertChip`、拖拽三个入口共用。
 *
 * - 插入复用 `insertChipAtCaret`（不另写插入逻辑）：先把选区摆到要插的位置，再交给它；
 * - 落点在已有包裹里面或正贴着包裹边上时，统一挪到那个包裹（连同它带来的附件）后面；
 * - 附件进本输入框的 `attachedFiles`（见 `pluginChipAttachments`），附件 chip 紧跟在包裹后面；
 * - 只能在用户手势链路里调用；不发送。
 */
import { CommandError } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { tChat } from "../../../i18n/t";
import { createFileChip } from "../../../components/Chat/chatInput/chipFactory";
import {
  caretRange,
  insertChipAtCaret,
  rangeFromPoint,
} from "../../../components/Chat/chatInput/caretInsert";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import { composerRootOf } from "../composerRoots";
import {
  CHAT_CHIP_DRAFT_THREAD_ID,
  PLUGIN_CHIP_ERROR_BODY_KEY,
  PLUGIN_CHIP_I18N,
  PLUGIN_CHIP_KEY_ATTR,
  PLUGIN_CHIP_LOG_TAG,
  PLUGIN_CHIP_NOTICE_ID,
  PLUGIN_CHIP_NOTICE_MS,
  PLUGIN_CHIP_OWNER_ATTR,
} from "./constants";
import type { PluginChatChip, PluginChipRequest } from "./hostTypes";
import { attachedFilesOf, deliverChipAttachments, newPluginChipKey } from "./pluginChipAttachments";
import { draftComposerRoot } from "./pluginChipDraftRoots";
import { createPluginChipElement } from "./pluginChipElement";
import { resolvePluginChip } from "./pluginChipHost";

export interface PluginChipTarget {
  threadId: string;
  editable: HTMLElement;
}

const NON_EDITABLE_SELECTOR = '[contenteditable="false"]';
const SEPARATOR = " ";

function isChipNode(node: Node | null | undefined, el: HTMLElement): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    node !== el &&
    node.getAttribute("contenteditable") === "false" &&
    el.contains(node)
  );
}

/** 光标所在 / 紧贴着的包裹；都不是时为 null。 */
function chipAround(el: HTMLElement, range: Range): HTMLElement | null {
  const container = range.startContainer;
  const host = container instanceof Element ? container : container.parentElement;
  const inside = host?.closest<HTMLElement>(NON_EDITABLE_SELECTOR);
  if (isChipNode(inside, el)) return inside;
  if (!range.collapsed) return null;
  const offset = range.startOffset;
  if (container.nodeType === Node.TEXT_NODE) {
    const before = container.previousSibling;
    if (offset === 0 && isChipNode(before, el)) return before;
    const after = container.nextSibling;
    const length = container.textContent?.length ?? 0;
    return offset >= length && isChipNode(after, el) ? after : null;
  }
  const prev = container.childNodes[offset - 1];
  if (isChipNode(prev, el)) return prev;
  const next = container.childNodes[offset];
  return isChipNode(next, el) ? next : null;
}

/** 插件包裹（或它带来的附件）所在的一组的最后一个节点：包裹 + 紧跟的同 key 附件。 */
function groupEnd(chip: HTMLElement): Node {
  const key = chip.getAttribute(PLUGIN_CHIP_KEY_ATTR) ?? chip.getAttribute(PLUGIN_CHIP_OWNER_ATTR);
  if (!key) return chip;
  let last: Node = chip;
  for (let node = chip.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType === Node.TEXT_NODE && !(node.textContent ?? "").trim()) continue;
    if (!(node instanceof HTMLElement) || node.getAttribute(PLUGIN_CHIP_OWNER_ATTR) !== key) break;
    last = node;
  }
  return last;
}

/** 落在包裹里面或包裹边上时挪到那个包裹后面；其余原样返回（折叠的副本）。 */
export function normalizeChipRange(el: HTMLElement, range: Range): Range {
  const chip = chipAround(el, range);
  if (!chip) return range;
  const next = document.createRange();
  next.setStartAfter(groupEnd(chip));
  next.collapse(true);
  return next;
}

function placeSelection(range: Range): void {
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 编辑区末尾的折叠光标。 */
function endRange(el: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  return range;
}

/**
 * 按 threadId 找当前挂着的输入框（分屏时按栏）；{@link CHAT_CHIP_DRAFT_THREAD_ID}（新对话草稿）
 * 取草稿输入框。
 */
export function composerForThread(threadId: string): HTMLElement | null {
  if (threadId === CHAT_CHIP_DRAFT_THREAD_ID) return draftComposerRoot();
  return composerRootOf(threadId);
}

/**
 * 放进输入框：at 缺省 = 光标处（编辑区失焦时用失焦前最后一次光标；都没有就末尾）。
 * 只能在用户手势链路里调用；不发送。
 */
export function insertPluginChip(target: PluginChipTarget, chip: PluginChatChip, at?: Range): void {
  const el = target.editable;
  const key = newPluginChipKey();
  const node = createPluginChipElement(chip);
  node.setAttribute(PLUGIN_CHIP_KEY_ATTR, key);
  const files = attachedFilesOf(chip, key);
  const fragment = document.createDocumentFragment();
  fragment.append(node);
  for (const file of files) {
    const fileChip = createFileChip(file);
    fileChip.setAttribute(PLUGIN_CHIP_OWNER_ATTR, key);
    fragment.append(document.createTextNode(SEPARATOR), fileChip);
  }
  const base = at && el.contains(at.startContainer) ? at : caretRange(el);
  // 没有落点时不动选区：insertChipAtCaret 自己也取不到光标，会追加到末尾。
  if (base) placeSelection(normalizeChipRange(el, base));
  insertChipAtCaret(el, fragment);
  if (!deliverChipAttachments(el, key, files) && files.length > 0) {
    logger.warn(`${PLUGIN_CHIP_LOG_TAG} composer has no attachment sink`, {
      pluginId: chip.pluginId,
      chipId: chip.chipId,
    });
  }
}

/** 宿主拒绝时的提示（同插件示例卡失败提示一条通道）。 */
export function notifyPluginChipFailed(error: unknown): void {
  const code = CommandError.is(error) ? error.code : "";
  useSystemReminderStore.getState().upsert({
    id: PLUGIN_CHIP_NOTICE_ID,
    tone: "warning",
    title: tChat(PLUGIN_CHIP_I18N.ERROR_TITLE),
    message: tChat(PLUGIN_CHIP_ERROR_BODY_KEY[code] ?? PLUGIN_CHIP_I18N.ERROR_FAILED),
    autoDismissMs: PLUGIN_CHIP_NOTICE_MS,
  });
}

/**
 * 一步到位：resolve + 按视口坐标定光标（rangeFromPoint，取不到就末尾）+ 插入。
 * 宿主拒绝时弹现有错误提示并返回 false；不发送。
 */
export async function insertPluginChipRequest(
  target: PluginChipTarget,
  req: PluginChipRequest,
  point?: { x: number; y: number },
): Promise<boolean> {
  let chip: PluginChatChip;
  try {
    chip = await resolvePluginChip(req, target.threadId);
  } catch (error: unknown) {
    logger.warn(`${PLUGIN_CHIP_LOG_TAG} resolve failed`, {
      pluginId: req.pluginId,
      chipId: req.chipId,
      error: String(error),
    });
    notifyPluginChipFailed(error);
    return false;
  }
  const el = target.editable;
  if (!el.isConnected) return false;
  const at = point ? (rangeFromPoint(el, point.x, point.y) ?? endRange(el)) : undefined;
  insertPluginChip(target, chip, at);
  return true;
}
