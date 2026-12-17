/**
 * 编辑区「行」的底层判断：换行（`<br>` / 文本里的 `\n` / 块级行）与 chip 光标锚点。
 *
 * 只依赖常量，不引编辑区的其它模块：`caretInsert`、`serializeEditable` 这类被到处引用的
 * 底层文件也要用它，放在叶子位置才不会形成循环引用。
 */
import {
  BLOCK_LINE_TAGS,
  CHIP_CARET_ANCHOR,
  COMPOSER_LINE_BREAK,
  LINE_BREAK_TAG,
} from "./constants";

const ANCHOR_RUN = new RegExp(CHIP_CARET_ANCHOR, "g");

export function isTextNode(node: Node | null | undefined): node is Text {
  return node?.nodeType === Node.TEXT_NODE;
}

export function isLineBreakElement(node: Node | null | undefined): boolean {
  return node?.nodeName === LINE_BREAK_TAG;
}

export function isBlockLine(node: Node | null | undefined): boolean {
  return !!node && BLOCK_LINE_TAGS.includes(node.nodeName);
}

/** 去掉文本里的光标锚点（序列化、对外取文本时用）。 */
export function stripCaretAnchors(text: string): string {
  return text.includes(CHIP_CARET_ANCHOR) ? text.replace(ANCHOR_RUN, "") : text;
}

/** 文本节点为空或只剩光标锚点：对用户来说什么都没有。 */
export function isBlankText(node: Node | null | undefined): node is Text {
  return isTextNode(node) && stripCaretAnchors(node.data) === "";
}

/** 文本节点里 `offset` 起连续的锚点个数（`dir` 为 -1 时向前数）。 */
export function anchorRun(text: Text, offset: number, dir: 1 | -1): number {
  let count = 0;
  for (let i = dir === 1 ? offset : offset - 1; i >= 0 && i < text.length; i += dir) {
    if (text.data[i] !== CHIP_CARET_ANCHOR) break;
    count += 1;
  }
  return count;
}

/** 去掉锚点后，文本是否以换行开头 / 结尾。 */
export function textStartsLine(text: Text): boolean {
  return stripCaretAnchors(text.data).startsWith(COMPOSER_LINE_BREAK);
}

export function textEndsLine(text: Text): boolean {
  return stripCaretAnchors(text.data).endsWith(COMPOSER_LINE_BREAK);
}

/** 末尾第一个「有东西」的子节点（跳过空文本与只有锚点的文本）。 */
function lastSolidChild(el: Node): ChildNode | null {
  let node = el.lastChild;
  while (node && isBlankText(node)) node = node.previousSibling;
  return node;
}

/**
 * 去掉编辑区末尾的那个 `<br>`。块的最后一个 `<br>` 本身不占一行（Chromium 删空编辑区后留下的
 * 占位 `<br>` 就是它），往它后面追加内容会让它变成真换行，凭空多出一行空行。返回是否去掉了。
 */
export function dropTrailingBreak(el: HTMLElement): boolean {
  const last = lastSolidChild(el);
  if (!isLineBreakElement(last)) return false;
  last?.remove();
  return true;
}

/** 编辑区内容是否已经以换行结尾（追加新段落时不必再补一个换行）。 */
export function endsWithLineBreak(el: HTMLElement): boolean {
  const last = lastSolidChild(el);
  if (isLineBreakElement(last)) return true;
  return isTextNode(last) && textEndsLine(last);
}
