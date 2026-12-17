import { useChatStore } from "../../stores/chatStore";
import { THREAD_VIEW_ID_ATTR } from "../chat/composerInsert";
import { collapseWhitespace, type ExcerptReference } from "./excerptReference";

/** 复用编辑态定位行的渐变；那边是挂在编辑框旁的 absolute，这里跟视口走所以改 fixed。 */
const FLASH_CLASS = "sd-caretLineFlash !fixed z-50";
/** 渐变动画 1200ms，峰值在 22% 处；过了峰值再选中，渐变在选区底下收尾。 */
const SELECT_AFTER_MS = 360;
const FLASH_MAX_MS = 1500;

interface TextPos {
  node: Text;
  offset: number;
}

/** 分段 ID → 原对话视图里对应的回合 DOM（按文档顺序）。 */
function turnElements(view: Element, ref: ExcerptReference): Element[] {
  const state = useChatStore.getState();
  const segments =
    state.segmentsByThread[ref.threadId] ?? state.renderPagesByThread[ref.threadId]?.segments ?? [];
  const wanted = segments.filter((s) => ref.segmentIds.includes(s.id));
  return Array.from(view.querySelectorAll("[data-turn-id]")).filter((el) => {
    const isUser = el.getAttribute("data-anchor-role") === "user";
    return wanted.some(
      (s) =>
        s.turnId === el.getAttribute("data-turn-id") &&
        (isUser ? s.segType === "user" : s.segType === "assistant_final"),
    );
  });
}

/** 把回合文本按「连续空白折成一个空格」建索引，与取前后文时的折叠口径一致。 */
function indexText(els: Element[]): { text: string; map: TextPos[] } {
  let text = "";
  const map: TextPos[] = [];
  let lastSpace = true;
  for (const el of els) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      for (let i = 0; i < node.data.length; i += 1) {
        const space = /\s/.test(node.data[i]);
        if (space && lastSpace) continue;
        text += space ? " " : node.data[i];
        map.push({ node, offset: i });
        lastSpace = space;
      }
    }
  }
  return { text, map };
}

/** 用前后文夹出当初选中的那段；前文找不到时退回整段回合。 */
export function locateExcerpt(els: Element[], ref: ExcerptReference): Range | null {
  const { text, map } = indexText(els);
  if (!map.length) return null;
  const before = collapseWhitespace(ref.before);
  const after = collapseWhitespace(ref.after);
  let start = 0;
  if (before) {
    const at = text.indexOf(before);
    if (at >= 0) start = at + before.length;
  }
  let end = text.length;
  if (after) {
    const at = text.indexOf(after, start);
    if (at >= 0) end = at;
  }
  while (start < end && text[start] === " ") start += 1;
  while (end > start && text[end - 1] === " ") end -= 1;
  if (start >= end) return null;
  const range = document.createRange();
  range.setStart(map[start].node, map[start].offset);
  const last = map[end - 1];
  range.setEnd(last.node, last.offset + 1);
  return range;
}

function select(range: Range): void {
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

interface LineBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 选区的逐段矩形 → 按行合并，每行一条。 */
function lineBoxes(range: Range): LineBox[] {
  const lines: LineBox[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (!r.width || !r.height) continue;
    const line = lines.find((l) => r.top < l.bottom - 2 && r.bottom > l.top + 2);
    if (line) {
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
    } else {
      lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
  }
  return lines;
}

/**
 * 与气泡进入编辑态时的定位行提示同一款渐变（`sd-caretLineFlash`）：逐行淡入后慢慢收掉，
 * 亮到峰值后就把这段换成真正的选中，渐变在选区底下继续淡出。
 */
function flash(range: Range, select: () => void): void {
  const lines = lineBoxes(range);
  if (!lines.length) {
    select();
    return;
  }
  for (const line of lines) {
    const el = document.createElement("div");
    el.className = FLASH_CLASS;
    el.setAttribute("aria-hidden", "true");
    Object.assign(el.style, {
      top: `${line.top}px`,
      left: `${line.left}px`,
      width: `${line.right - line.left}px`,
      height: `${line.bottom - line.top}px`,
    });
    el.addEventListener("animationend", () => el.remove(), { once: true });
    window.setTimeout(() => el.remove(), FLASH_MAX_MS);
    document.body.appendChild(el);
  }
  window.setTimeout(select, SELECT_AFTER_MS);
}

/**
 * 在旁边仍开着的原对话里，把引用的那段滚到视野中央、渐变提示一下后选中。
 * 原对话已不在任何分屏里时才切过去。
 */
export function revealExcerptSource(ref: ExcerptReference): void {
  const view = document.querySelector(`[${THREAD_VIEW_ID_ATTR}="${CSS.escape(ref.threadId)}"]`);
  if (!view) {
    useChatStore.getState().switchThread(ref.threadId);
    return;
  }
  const els = turnElements(view, ref);
  const range = locateExcerpt(els, ref);
  if (!range) {
    els[0]?.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const anchor = range.startContainer.parentElement;
  anchor?.scrollIntoView({ block: "center" });
  window.requestAnimationFrame(() => flash(range, () => select(range)));
}
