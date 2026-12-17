/**
 * 脚本预览 iframe 与宿主之间的 postMessage 协议，页面侧实现在
 * `src-tauri/src/html_preview/bridge.js`（文件头有完整列表）。
 *
 * 收到的一切都是**页面数据，不可信**：页面自己的脚本也能发同名消息。所以
 * - 只收来自会话 origin、且 `event.source` 就是当前预览 iframe 的消息；
 * - 逐字段校验类型并截断长度，不把内容当指令执行，只用来更新滚动位置、状态点和冻结快照。
 */
import { BRIDGE_CHANNEL } from "./constants";

/** 页面上报的 URL / 报错文本最多保留这么多字符（状态点悬停提示用）。 */
const TEXT_LIMIT = 300;
/** 冻结快照最大字符数，与 bridge.js 的 `SNAPSHOT_MAX_CHARS` 一致。 */
export const SNAPSHOT_MAX_CHARS = 32 * 1024 * 1024;
/** 选区文字最多保留这么多字符，与 bridge.js 的 `SELECTION_TEXT_MAX_CHARS` 一致。 */
export const SELECTION_TEXT_MAX_CHARS = 4000;
/** 选区公共祖先选择器最多保留这么多字符，与 bridge.js 的 `SELECTION_SELECTOR_MAX_CHARS` 一致。 */
export const SELECTION_SELECTOR_MAX_CHARS = 500;

export interface ScrollPoint {
  x: number;
  y: number;
}

/** iframe 视口内的矩形，CSS 像素。 */
export interface FrameRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type BridgeInbound =
  | { type: "ready"; scroll: ScrollPoint; title: string }
  | { type: "scroll"; scroll: ScrollPoint }
  | { type: "resource-error"; tag: string; url: string }
  | { type: "csp-blocked"; directive: string; url: string }
  | { type: "script-error"; message: string }
  | {
      type: "snapshot";
      requestId: string;
      html: string;
      scroll: ScrollPoint;
      blankCanvases: number;
    }
  | { type: "snapshot-error"; requestId: string; reason: string }
  | {
      type: "selection";
      text: string;
      rect: FrameRect | null;
      anchorSelector: string;
      scroll: ScrollPoint;
    };

export type BridgeOutbound =
  | { type: "restore-scroll"; scrollX: number; scrollY: number }
  | { type: "snapshot-request"; requestId: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, TEXT_LIMIT) : "";
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function scrollOf(data: Record<string, unknown>): ScrollPoint {
  return { x: finite(data.scrollX), y: finite(data.scrollY) };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 字符串且不超过上限才算；不是字符串当 ""，超限返回 null（整条消息丢掉，不截断）。 */
function bounded(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return "";
  return value.length <= limit ? value : null;
}

function pointOf(value: unknown): ScrollPoint {
  if (!value || typeof value !== "object") return { x: 0, y: 0 };
  const point = value as Record<string, unknown>;
  return { x: finite(point.x), y: finite(point.y) };
}

/** 四个数都是有限数且 right ≥ left、bottom ≥ top 才算，否则 null。 */
function rectOf(value: unknown): FrameRect | null {
  if (!value || typeof value !== "object") return null;
  const { left, top, right, bottom } = value as Record<string, unknown>;
  if (!isFiniteNumber(left) || !isFiniteNumber(top)) return null;
  if (!isFiniteNumber(right) || !isFiniteNumber(bottom)) return null;
  if (right < left || bottom < top) return null;
  return { left, top, right, bottom };
}

/** 校验并归一一条桥消息；不是本协议的返回 null。 */
export function parseBridgeData(raw: unknown): BridgeInbound | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (data.channel !== BRIDGE_CHANNEL) return null;
  switch (data.type) {
    case "ready":
      return { type: "ready", scroll: scrollOf(data), title: text(data.title) };
    case "scroll":
      return { type: "scroll", scroll: scrollOf(data) };
    case "resource-error":
      return { type: "resource-error", tag: text(data.tag), url: text(data.url) };
    case "csp-blocked":
      return { type: "csp-blocked", directive: text(data.directive), url: text(data.url) };
    case "script-error":
      return { type: "script-error", message: text(data.message) };
    case "snapshot":
      if (typeof data.html !== "string" || data.html.length > SNAPSHOT_MAX_CHARS) return null;
      return {
        type: "snapshot",
        requestId: text(data.requestId),
        html: data.html,
        scroll: scrollOf(data),
        blankCanvases: Math.max(0, Math.floor(finite(data.blankCanvases))),
      };
    case "snapshot-error":
      return { type: "snapshot-error", requestId: text(data.requestId), reason: text(data.reason) };
    case "selection": {
      const selected = bounded(data.text, SELECTION_TEXT_MAX_CHARS);
      const anchorSelector = bounded(data.anchorSelector, SELECTION_SELECTOR_MAX_CHARS);
      if (selected === null || anchorSelector === null) return null;
      return {
        type: "selection",
        text: selected,
        rect: rectOf(data.rect),
        anchorSelector,
        scroll: pointOf(data.scroll),
      };
    }
    default:
      return null;
  }
}

/** 消息来自当前预览 iframe（源与窗口都对上）才收。 */
export function acceptBridgeEvent(
  event: Pick<MessageEvent, "origin" | "source" | "data">,
  expectedOrigin: string | null,
  frameWindow: Window | null | undefined,
): BridgeInbound | null {
  if (!expectedOrigin || !frameWindow) return null;
  if (event.origin !== expectedOrigin || event.source !== frameWindow) return null;
  return parseBridgeData(event.data);
}

/** 发给预览页；targetOrigin 固定为会话 origin，iframe 被导航到别处时浏览器会丢弃。 */
export function postToPreview(
  frameWindow: Window | null | undefined,
  origin: string,
  message: BridgeOutbound,
): void {
  frameWindow?.postMessage({ channel: BRIDGE_CHANNEL, ...message }, origin);
}
