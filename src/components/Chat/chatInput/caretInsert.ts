/**
 * 输入框里"插在哪"的唯一实现：粘贴 / 选附件 / 拖入 / 拖动换位都按光标或指针位置落 chip，
 * 而不是一律追加到末尾（追加到末尾时，用户在句中插附件会看到 chip 跳到最后一行）。
 */
import {
  dropTrailingBreak,
  isLineBreakElement,
  stripCaretAnchors,
} from "../../../features/chat/composer/composerLines";

/** 编辑区失焦（点了附件按钮、文件树）后仍要插回原处：记住每个编辑区最后一次的光标。 */
const lastRanges = new WeakMap<HTMLElement, Range>();

/** 选区变化时记录落在 `el` 内的光标；返回注销函数。 */
export function trackEditableCaret(el: HTMLElement): () => void {
  const onChange = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (el.contains(range.startContainer)) lastRanges.set(el, range.cloneRange());
  };
  document.addEventListener("selectionchange", onChange);
  return () => document.removeEventListener("selectionchange", onChange);
}

/** 不可编辑的 chip 内部不是合法插入点：落在 chip 里时挪到 chip 之后。 */
function outsideChip(el: HTMLElement, range: Range): Range {
  const host =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
  const chip = host?.closest('[contenteditable="false"]');
  if (!chip || chip === el || !el.contains(chip)) return range;
  const next = document.createRange();
  next.setStartAfter(chip);
  next.collapse(true);
  return next;
}

/** 视口坐标 → 编辑区内的折叠光标；不在编辑区内返回 null。 */
export function rangeFromPoint(el: HTMLElement, x: number, y: number): Range | null {
  let range: Range | null = null;
  if (typeof document.caretRangeFromPoint === "function") {
    range = document.caretRangeFromPoint(x, y);
  } else if (typeof document.caretPositionFromPoint === "function") {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
    }
  }
  if (!range || !el.contains(range.startContainer)) return null;
  range.collapse(true);
  return outsideChip(el, range);
}

/** 编辑区里当前（或失焦前最后一次）的合法插入位置；都没有时为 null。 */
export function caretRange(el: HTMLElement): Range | null {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const live = sel.getRangeAt(0);
    if (el.contains(live.startContainer)) return outsideChip(el, live);
  }
  const last = lastRanges.get(el);
  if (last && el.contains(last.startContainer)) return outsideChip(el, last.cloneRange());
  return null;
}

/** 编辑区里只剩 Chromium 删空后留下的占位 `<br>`。 */
function onlyPlaceholderBreak(el: HTMLElement): boolean {
  return (
    el.children.length === 1 &&
    isLineBreakElement(el.firstElementChild) &&
    stripCaretAnchors(el.textContent ?? "") === ""
  );
}

/**
 * 要插到编辑区末尾（没有光标、光标在末尾）或编辑区只剩占位 `<br>` 时，先去掉末尾那个 `<br>`：
 * 往它后面插内容会让它变成真换行，chip 上方凭空多出一行空行。Range 是活的，删节点后自己会校正偏移。
 */
function dropBreakBeforeInsert(el: HTMLElement, range: Range | null): void {
  const atEnd =
    !range ||
    (range.collapsed && range.startContainer === el && range.startOffset >= el.childNodes.length);
  if (atEnd || (range?.collapsed === true && onlyPlaceholderBreak(el))) dropTrailingBreak(el);
}

/** 用一组节点替换当前选区（没有合法位置时追加到末尾），光标放到最后一个节点之后。 */
export function insertNodesAtCaret(el: HTMLElement, nodes: Node[]): void {
  if (nodes.length === 0) return;
  const range = caretRange(el);
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes);
  const last = nodes[nodes.length - 1];
  dropBreakBeforeInsert(el, range);
  if (range) {
    range.deleteContents();
    range.insertNode(fragment);
  } else {
    el.append(fragment);
  }
  const sel = window.getSelection();
  if (!sel) return;
  const after = document.createRange();
  after.setStartAfter(last);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
  lastRanges.set(el, after.cloneRange());
}

/**
 * 在光标（或给定视口坐标）处插入 chip，后面补一个空格并把光标放到空格后。
 * 找不到合法位置时追加到末尾。返回补上的空格节点。
 */
export function insertChipAtCaret(
  el: HTMLElement,
  chip: Node,
  point?: { x: number; y: number } | null,
): Text {
  const space = document.createTextNode(" ");
  const range = (point && rangeFromPoint(el, point.x, point.y)) || caretRange(el);
  dropBreakBeforeInsert(el, range);
  if (range) {
    range.deleteContents();
    range.insertNode(space);
    range.insertNode(chip);
  } else {
    el.append(chip, space);
  }
  const sel = window.getSelection();
  if (sel) {
    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    lastRanges.set(el, after.cloneRange());
  }
  return space;
}
