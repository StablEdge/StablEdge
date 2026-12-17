/**
 * 输入框里的复制 / 剪切 / 粘贴保留 chip。
 *
 * 浏览器默认只按 DOM 文本复制：chip 变成「文件名 + 换行 + ×」的纯文本（inline-flex 的子元素
 * 被当成块，关闭按钮的 × 也被带上），粘回来就不再是附件。这里复制时额外写一份带 marker 的
 * 原文（{@link COMPOSER_CLIPBOARD_MIME}），粘贴时按 marker 还原 chip；text/plain 只放可读文本。
 *
 * `#技能` / `@提及` 与编辑历史消息同一规则（见 `hydrateEditable`）：只有复制时就是 chip、
 * 名字记在 {@link COMPOSER_CLIPBOARD_HINTS_MIME} 里的才还原；只有 marker 原文、没有这份记录
 * 时保持纯文本，不把剪贴板里任意的 `#xxx` 静默变成可执行的 chip。
 */
import type React from "react";
import {
  chipHintsFromEditable,
  chipHintsFromUnknown,
  compactChipHints,
  hydrateEditable,
  type ChipHints,
} from "../../../components/Chat/chatInput/hydrateEditable";
import {
  FILE_ATTR,
  MENTION_ATTR,
  SKILL_ATTR,
  serializeEditable,
} from "../../../components/Chat/chatInput/serializeEditable";
import { FILE_CLOSE_ATTR, type AttachedFile } from "../../../components/Chat/chatInput/chipFactory";
import { COMPOSER_CLIPBOARD_HINTS_MIME, COMPOSER_CLIPBOARD_MIME } from "./constants";
import { pasteNodesAtCaret } from "./pasteUndo";

const CHIP_SELECTOR = '[contenteditable="false"]';
const PLAIN_MIME = "text/plain";
const CLOSE_GLYPH = /×/g;

/** 选区落在 chip 内部时扩到整个 chip，chip 只能整块复制。 */
function selectionInside(el: HTMLElement): Range | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0).cloneRange();
  if (range.collapsed || !el.contains(range.commonAncestorContainer)) return null;
  const chipOf = (node: Node) =>
    (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest(
      CHIP_SELECTOR,
    );
  const startChip = chipOf(range.startContainer);
  if (startChip && startChip !== el && el.contains(startChip)) range.setStartBefore(startChip);
  const endChip = chipOf(range.endContainer);
  if (endChip && endChip !== el && el.contains(endChip)) range.setEndAfter(endChip);
  return range;
}

function chipLabel(chip: Element): string {
  const skill = chip.getAttribute(SKILL_ATTR);
  if (skill) return `#${skill}`;
  const mention = chip.getAttribute(MENTION_ATTR);
  if (mention) return `@${mention}`;
  if (chip.hasAttribute(FILE_ATTR)) return chip.getAttribute("data-file-name") ?? "";
  return (chip.textContent ?? "").replace(CLOSE_GLYPH, "").trim();
}

/** 选区内容的两种文本：带 marker 的原文与给其它应用看的可读文本。 */
export function serializeSelection(range: Range): { markers: string; plain: string } {
  const holder = document.createElement("div");
  holder.append(range.cloneContents());
  const markers = serializeEditable(holder);
  for (const chip of Array.from(holder.querySelectorAll(CHIP_SELECTOR))) {
    chip.replaceWith(document.createTextNode(chipLabel(chip)));
  }
  return { markers, plain: serializeEditable(holder) };
}

/**
 * 处理 copy / cut。选区里没有 chip 时交给浏览器默认行为（纯文字复制不必接管）。
 * 返回是否改动了编辑区内容（剪切）。
 */
export function handleComposerCopy(
  event: React.ClipboardEvent,
  el: HTMLElement,
  cut: boolean,
): boolean {
  const range = selectionInside(el);
  if (!range || !event.clipboardData) return false;
  const holder = document.createElement("div");
  holder.append(range.cloneContents());
  if (!holder.querySelector(CHIP_SELECTOR)) return false;
  const { markers, plain } = serializeSelection(range);
  event.preventDefault();
  event.clipboardData.setData(COMPOSER_CLIPBOARD_MIME, markers);
  const hints = compactChipHints(chipHintsFromEditable(holder));
  if (hints) event.clipboardData.setData(COMPOSER_CLIPBOARD_HINTS_MIME, JSON.stringify(hints));
  event.clipboardData.setData(PLAIN_MIME, plain);
  if (!cut) return false;
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  // 走 execCommand 进撤销栈；不可用时直接删。
  const deleted = typeof document.execCommand === "function" && document.execCommand("delete");
  if (!deleted) range.deleteContents();
  return true;
}

function readClipboardHints(data: DataTransfer | null | undefined): ChipHints | undefined {
  const raw = data?.getData(COMPOSER_CLIPBOARD_HINTS_MIME);
  if (!raw) return undefined;
  try {
    return compactChipHints(chipHintsFromUnknown(JSON.parse(raw)));
  } catch {
    return undefined;
  }
}

/** 同一个文件粘贴多次也是各自独立的附件：换新 id，移除其中一个不会连带另一个。 */
function withFreshIds(holder: HTMLElement, files: AttachedFile[]): AttachedFile[] {
  return files.map((file) => {
    const id = crypto.randomUUID();
    const chip = holder.querySelector(`[${FILE_ATTR}="${CSS.escape(file.id)}"]:not([data-fresh])`);
    chip?.setAttribute(FILE_ATTR, id);
    chip?.setAttribute("data-fresh", "");
    chip?.querySelector(`[${FILE_CLOSE_ATTR}]`)?.setAttribute(FILE_CLOSE_ATTR, id);
    return { ...file, id };
  });
}

/**
 * 粘贴本应用复制出的内容：按 marker 还原 chip 插到光标处。
 * 剪贴板里没有该格式时返回 null，交给原有粘贴流程；否则返回新增的文件附件。
 */
export function pasteComposerClipboard(
  event: Pick<React.ClipboardEvent, "clipboardData" | "preventDefault">,
  el: HTMLElement,
): AttachedFile[] | null {
  const raw = event.clipboardData?.getData(COMPOSER_CLIPBOARD_MIME);
  if (!raw) return null;
  event.preventDefault();
  const holder = document.createElement("div");
  const hints = readClipboardHints(event.clipboardData);
  const files = withFreshIds(holder, hydrateEditable(holder, raw, hints));
  for (const chip of Array.from(holder.querySelectorAll("[data-fresh]"))) {
    chip.removeAttribute("data-fresh");
  }
  pasteNodesAtCaret(el, Array.from(holder.childNodes));
  return files;
}
