/**
 * 输入框里 chip（`contenteditable="false"` 的整块，各类引用 / 附件 / 技能 / 能力都算）前后的
 * 光标边界规则，所有 chip 共用这一份：
 *
 * 1. 行首 / 行尾的 chip 旁边必须有同一行的文本节点，缺了就补一个只含 {@link CHIP_CARET_ANCHOR}
 *    的文本节点（{@link ensureChipAnchors}）。Chromium 在「行尾 chip 之后」没有文本可落时，
 *    输入法组字会把光标挪进 chip 内部并吞掉组字结果，点在 chip 右侧也落不到可输入的位置；
 *    「行首 chip 之前」同理，点击会落到上一行末尾。
 * 2. 折叠光标不能停在 chip 内部，也不停在紧挨 chip 的元素级位置，一律挪进 chip 旁边的文本节点
 *    （{@link snapCaretToChipBoundary}）。
 *
 * 两条都只在不组字时调用（见 `useChipCaretBoundary`）：组字期间不改 DOM、不重设选区。
 */
import { CHIP_CARET_ANCHOR } from "./constants";
import { CHIP_SELECTOR, DROP_CARET_ATTR } from "./dropCaret";
import {
  anchorRun,
  isBlockLine,
  isLineBreakElement,
  isTextNode,
  textEndsLine,
  textStartsLine,
} from "./composerLines";

/** `node` 是不是 `root` 里的一个 chip（最外层的不可编辑块；拖放落点竖线不算）。 */
export function isBoundaryChip(
  root: HTMLElement,
  node: Node | null | undefined,
): node is HTMLElement {
  if (!(node instanceof HTMLElement) || node === root || !root.contains(node)) return false;
  if (!node.matches(CHIP_SELECTOR) || node.hasAttribute(DROP_CARET_ATTR)) return false;
  const outer = node.parentElement?.closest(CHIP_SELECTOR);
  return !outer || outer === root || !root.contains(outer);
}

/** 包住 `node` 的 chip（`node` 本身是 chip 时为它自己）；不在 chip 里时为 null。 */
export function chipContaining(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  let found: HTMLElement | null = null;
  while (current && current !== root) {
    if (isBoundaryChip(root, current)) found = current;
    current = current.parentNode;
  }
  return found;
}

function solidSibling(node: Node, dir: 1 | -1): ChildNode | null {
  let sibling = dir === 1 ? node.nextSibling : node.previousSibling;
  while (isTextNode(sibling) && sibling.length === 0) {
    sibling = dir === 1 ? sibling.nextSibling : sibling.previousSibling;
  }
  return sibling;
}

/** chip 的这一侧在同一行内是否缺一个文本节点。 */
function missesTextSide(root: HTMLElement, chip: HTMLElement, dir: 1 | -1): boolean {
  const sibling = solidSibling(chip, dir);
  if (!sibling) return dir === 1 || chip.parentNode !== root;
  if (isTextNode(sibling)) return dir === 1 ? textStartsLine(sibling) : textEndsLine(sibling);
  if (isBoundaryChip(root, sibling)) return false;
  return isLineBreakElement(sibling) || isBlockLine(sibling);
}

function placeAnchor(chip: HTMLElement, dir: 1 | -1): void {
  // 紧挨着的空文本节点直接复用：光标可能正落在里面。
  const adjacent = dir === 1 ? chip.nextSibling : chip.previousSibling;
  if (isTextNode(adjacent) && adjacent.length === 0) {
    adjacent.data = CHIP_CARET_ANCHOR;
    return;
  }
  const anchor = document.createTextNode(CHIP_CARET_ANCHOR);
  if (dir === 1) chip.after(anchor);
  else chip.before(anchor);
}

/** 给缺文本节点的行首 / 行尾 chip 补锚点；返回是否改了 DOM。幂等。 */
export function ensureChipAnchors(root: HTMLElement): boolean {
  let changed = false;
  for (const node of Array.from(root.querySelectorAll(CHIP_SELECTOR))) {
    if (!isBoundaryChip(root, node)) continue;
    for (const dir of [1, -1] as const) {
      if (!missesTextSide(root, node, dir)) continue;
      placeAnchor(node, dir);
      changed = true;
    }
  }
  return changed;
}

/** chip 旁边的文本位置：之后取后一个文本节点的开头（越过锚点），之前取前一个文本节点的末尾。 */
function textSideOf(chip: HTMLElement, dir: 1 | -1): [Text, number] | null {
  const sibling = dir === 1 ? chip.nextSibling : chip.previousSibling;
  if (!isTextNode(sibling)) return null;
  return dir === 1 ? [sibling, anchorRun(sibling, 0, 1)] : [sibling, sibling.length];
}

/** 光标在 chip 内部时，按它离 chip 开头是否为零决定挪到 chip 之前还是之后。 */
function sideInsideChip(chip: HTMLElement, node: Node, offset: number): 1 | -1 {
  const probe = document.createRange();
  probe.setStart(chip, 0);
  probe.setEnd(node, offset);
  return probe.toString() === "" ? -1 : 1;
}

function collapseTo(node: Node, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 折叠光标该挪到的文本位置；已经合法时为 null。 */
function snapTarget(root: HTMLElement, node: Node, offset: number): [Node, number] | null {
  const chip = chipContaining(root, node);
  if (chip) {
    const dir = sideInsideChip(chip, node, offset);
    const parent = chip.parentNode;
    if (!parent) return null;
    const index = Array.prototype.indexOf.call(parent.childNodes, chip) as number;
    return textSideOf(chip, dir) ?? [parent, dir === 1 ? index + 1 : index];
  }
  if (isTextNode(node)) return null;
  const before = node.childNodes[offset - 1];
  const after = node.childNodes[offset];
  if (isBoundaryChip(root, before) && isTextNode(after)) return textSideOf(before, 1);
  if (isBoundaryChip(root, after) && isTextNode(before)) return textSideOf(after, -1);
  return null;
}

/** 把落在 chip 内部或紧挨 chip 的元素级位置上的折叠光标挪进旁边的文本节点；返回是否挪了。 */
export function snapCaretToChipBoundary(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return false;
  const target = snapTarget(root, range.startContainer, range.startOffset);
  if (!target) return false;
  const [node, offset] = target;
  if (node === range.startContainer && offset === range.startOffset) return false;
  collapseTo(node, offset);
  return true;
}

/** 补锚点再校正光标：不组字时的统一入口。 */
export function normalizeChipBoundaries(root: HTMLElement): void {
  ensureChipAnchors(root);
  snapCaretToChipBoundary(root);
}
