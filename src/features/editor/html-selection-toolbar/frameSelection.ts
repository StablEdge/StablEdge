/**
 * iframe 里的文字选区 → 浮条快照。
 *
 * 快照的 `rect` 是主窗口视口坐标（浮条用 fixed 定位），夹在 iframe 可见范围内；
 * `anchor.region` 是 iframe 页面坐标（含滚动），「进行注释」拿它当框选区域与截图范围。
 */
import type { BoxRect } from "../html-annotations/geometry";
import { uniqueSelector } from "../html-annotations/selector";
import { frameScale, frameScroll } from "../html-annotations/shotRegion";
import type { TextCommentRequest } from "../html-annotations/useTextCommentRequest";
import type { BridgeSelection } from "../html-script-preview/useBridgeSelection";
import type { EditorSelectionSnapshot, SelectionRect } from "../selection-toolbar";
import { ELEMENT_NODE_TYPE, HTML_SELECTION_TEXT_MAX_CHARS } from "./constants";

/** 选区来自哪个 iframe：静态 frame 宿主能直接读，脚本 frame 靠 bridge 上报。 */
export type HtmlSelectionFrame = "static" | "script";

export interface HtmlTextAnchor {
  frame: HtmlSelectionFrame;
  /** 选区外框，iframe 页面坐标。 */
  region: BoxRect;
  /** 选区的公共祖先元素；脚本 frame 拿不到元素引用，为 null。 */
  hint: Element | null;
  /** 公共祖先元素的唯一选择器；脚本 frame 由页面报来，只当提示用。 */
  hintSelector: string;
}

export type HtmlSelectionSnapshot = EditorSelectionSnapshot<HtmlTextAnchor>;

/** iframe 视口里的矩形 → 主窗口视口坐标，夹在 iframe 可见范围内。 */
export function frameRectToViewport(rect: SelectionRect, iframe: HTMLIFrameElement): SelectionRect {
  const frame = iframe.getBoundingClientRect();
  const scale = frameScale(iframe);
  const clampX = (x: number) => Math.min(frame.right, Math.max(frame.left, frame.left + x * scale));
  const clampY = (y: number) => Math.min(frame.bottom, Math.max(frame.top, frame.top + y * scale));
  return {
    left: clampX(rect.left),
    right: clampX(rect.right),
    top: clampY(rect.top),
    bottom: clampY(rect.bottom),
  };
}

/** iframe 视口矩形 + 滚动量 → 页面坐标的框。 */
export function pageRegion(rect: SelectionRect, scroll: { x: number; y: number }): BoxRect {
  return {
    left: rect.left + scroll.x,
    top: rect.top + scroll.y,
    width: Math.max(0, rect.right - rect.left),
    height: Math.max(0, rect.bottom - rect.top),
  };
}

/** 浮条快照 → 注释层的「对选中文字写注释」请求。 */
export function textCommentRequestOf(
  snapshot: HtmlSelectionSnapshot,
  newChat: boolean,
): TextCommentRequest {
  const { region, hint, hintSelector } = snapshot.anchor;
  return { region, hint, hintSelector, text: snapshot.text, newChat };
}

const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

/** 按 UTF-16 截到浮条上限（与桥协议同一度量），末尾落在代理对中间时再退一位。 */
export function clipSelectionText(text: string): string {
  const out = text.slice(0, HTML_SELECTION_TEXT_MAX_CHARS);
  const last = out.charCodeAt(out.length - 1);
  const split =
    out.length < text.length && last >= HIGH_SURROGATE_MIN && last <= HIGH_SURROGATE_MAX;
  return split ? out.slice(0, -1) : out;
}

function commonElement(range: Range): Element | null {
  const node = range.commonAncestorContainer;
  return node.nodeType === ELEMENT_NODE_TYPE ? (node as Element) : node.parentElement;
}

function selectorOf(element: Element | null): string {
  try {
    return element ? uniqueSelector(element) : "";
  } catch {
    return "";
  }
}

/**
 * 脚本 frame 经 bridge 报来的选区 → 快照。内容是页面数据：坐标已在 `useBridgeSelection` 里夹进 iframe，
 * 这里再夹进主窗口里的 iframe 可见范围；选择器只用来在冻结快照里找提示元素。
 */
export function scriptFrameSnapshot(
  selection: BridgeSelection,
  iframe: HTMLIFrameElement,
): HtmlSelectionSnapshot | null {
  const text = selection.text.trim();
  if (!text) return null;
  return {
    rect: frameRectToViewport(selection.rect, iframe),
    text: clipSelectionText(text),
    ref: null,
    anchor: {
      frame: "script",
      region: pageRegion(selection.rect, selection.scroll),
      hint: null,
      hintSelector: selection.anchorSelector,
    },
  };
}

/** 读静态 frame 当前的文字选区；没有选区、选区为空白或读不到时返回 null。 */
export function staticFrameSnapshot(iframe: HTMLIFrameElement): HtmlSelectionSnapshot | null {
  let selection: Selection | null;
  try {
    selection = iframe.contentDocument?.getSelection() ?? null;
  } catch {
    return null;
  }
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const range = selection.getRangeAt(0);
  const box = range.getBoundingClientRect();
  const rect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  const hint = commonElement(range);
  return {
    rect: frameRectToViewport(rect, iframe),
    text: clipSelectionText(text),
    ref: null,
    anchor: {
      frame: "static",
      region: pageRegion(rect, frameScroll(iframe)),
      hint,
      hintSelector: selectorOf(hint),
    },
  };
}
