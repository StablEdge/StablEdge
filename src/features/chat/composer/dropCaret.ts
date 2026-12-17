/**
 * 输入框拖放的落点插入光标：chip 拖动换位与选中文字拖动共用。
 *
 * 光标是一个不可编辑的品牌色竖线 span，临时插进编辑区 DOM；放大镜窗孔克隆编辑区时
 * 会把它一起放大，形成「鸿蒙|开源」那样的插入竖线。松手或取消时一律移除。
 */
import { rangeFromPoint } from "../../../components/Chat/chatInput";

export const CHIP_SELECTOR = '[contenteditable="false"]';
const DROP_CARET_CLASS =
  "inline-block h-[1.2em] w-0.5 mx-px rounded-sm bg-brand-400 align-middle animate-pulse";
export const DROP_CARET_ATTR = "data-chip-drop-caret";

export function createDropCaret(): HTMLSpanElement {
  const caret = document.createElement("span");
  caret.contentEditable = "false";
  caret.setAttribute(DROP_CARET_ATTR, "");
  caret.className = DROP_CARET_CLASS;
  return caret;
}

/**
 * 把插入光标放到指针处；指针离开编辑区时收起（松手即取消）。
 * `skip` 是正在被拖动的 chip：指针落在它身上时光标保持不动。
 */
export function placeDropCaret(
  el: HTMLElement,
  caret: HTMLElement,
  skip: Element | null,
  x: number,
  y: number,
): void {
  const hit = document.elementFromPoint(x, y);
  const overChip = hit?.closest(CHIP_SELECTOR);
  if ((skip && overChip === skip) || overChip === caret) return;
  if (overChip && overChip !== el && el.contains(overChip)) {
    const box = overChip.getBoundingClientRect();
    if (x < box.left + box.width / 2) overChip.before(caret);
    else overChip.after(caret);
    return;
  }
  const range = rangeFromPoint(el, x, y);
  if (range) range.insertNode(caret);
  else caret.remove();
}
