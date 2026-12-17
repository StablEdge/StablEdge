/**
 * 选中文字拖放松手后的落地：输入框内换位、从消息拖入输入框。
 *
 * 两种都只跑**一条**原生编辑命令，进浏览器撤销栈、Ctrl+Z 一步撤回：
 * - 换位：把「选中段 + 它与落点之间那段」整体替换成调换后的内容，而不是先删再插（两步撤销）。
 *   撤销后浏览器只会选中被替换的整段，这里在 `historyUndo` 时把选区改回移动前的那段字。
 * - 拖入：在落点 `insertText`，与粘贴同一出口（超长文本不走原生命令，见 `pasteText`）。
 * execCommand 不可用时（测试环境）直接改 DOM 兜底。
 */
import { stripNul } from "../../../shared/format/nulChar";
import { insertPlainTextNode, isLargePasteText } from "./pasteText";
import {
  rangeAtTextOffset,
  rangeBetweenTextOffsets,
  runEditCommand,
  selectRange,
} from "./textOffsets";

const INSERT_TEXT = "insertText";
const INSERT_HTML = "insertHTML";
const HISTORY_UNDO = "historyUndo";
const INPUT_TYPE_DROP = "insertFromDrop";

/** 最近一次换位的撤销记录：撤回到这份原文时恢复当时的选区。 */
interface MoveRecord {
  text: string;
  start: number;
  end: number;
}

const lastMoves = new WeakMap<HTMLElement, MoveRecord>();

function holderOf(...ranges: Range[]): HTMLDivElement {
  const holder = document.createElement("div");
  for (const range of ranges) holder.append(range.cloneContents());
  return holder;
}

function notifyInput(el: HTMLElement): void {
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: INPUT_TYPE_DROP }));
}

/** 用 `holder` 的内容替换 `range`；纯文字走 insertText，含 chip / 换行元素时走 insertHTML。 */
function replaceRange(el: HTMLElement, range: Range, holder: HTMLElement): void {
  el.focus({ preventScroll: true });
  selectRange(range);
  const plain = !holder.querySelector("*");
  const done = plain
    ? runEditCommand(INSERT_TEXT, holder.textContent ?? "")
    : runEditCommand(INSERT_HTML, holder.innerHTML);
  if (done) return;
  range.deleteContents();
  range.insertNode(document.createRange().createContextualFragment(holder.innerHTML));
  el.normalize();
  notifyInput(el);
}

/**
 * 把编辑区第 `start`~`end` 个字移到第 `drop` 个字处。落点在选中段内部（含两端）不算移动，
 * 返回 false。移动后选中挪过去的那段字。
 */
export function moveTextWithin(el: HTMLElement, start: number, end: number, drop: number): boolean {
  if (drop >= start && drop <= end) return false;
  const record: MoveRecord = { text: el.textContent ?? "", start, end };
  const length = end - start;
  const picked = rangeBetweenTextOffsets(el, start, end);
  let span: Range;
  let holder: HTMLDivElement;
  let movedStart: number;
  if (drop > end) {
    span = rangeBetweenTextOffsets(el, start, drop);
    holder = holderOf(rangeBetweenTextOffsets(el, end, drop), picked);
    movedStart = drop - length;
  } else {
    span = rangeBetweenTextOffsets(el, drop, end);
    holder = holderOf(picked, rangeBetweenTextOffsets(el, drop, start));
    movedStart = drop;
  }
  replaceRange(el, span, holder);
  lastMoves.set(el, record);
  selectRange(rangeBetweenTextOffsets(el, movedStart, movedStart + length));
  return true;
}

/** 撤回换位（`historyUndo` 把原文恢复成移动前）时，把选区改回移动前选中的那段字。 */
export function restoreSelectionAfterUndo(el: HTMLElement, event: Event): void {
  if ((event as InputEvent).inputType !== HISTORY_UNDO) return;
  const record = lastMoves.get(el);
  if (!record || (el.textContent ?? "") !== record.text) return;
  lastMoves.delete(el);
  selectRange(rangeBetweenTextOffsets(el, record.start, record.end));
}

/** 在编辑区第 `drop` 个字处插入拖进来的纯文字，光标停在插入内容之后。 */
export function insertDroppedText(el: HTMLElement, drop: number, raw: string): boolean {
  const text = stripNul(raw);
  if (!text) return false;
  el.focus({ preventScroll: true });
  selectRange(rangeAtTextOffset(el, drop));
  if (!isLargePasteText(text) && runEditCommand(INSERT_TEXT, text)) return true;
  insertPlainTextNode(el, text);
  notifyInput(el);
  return true;
}
