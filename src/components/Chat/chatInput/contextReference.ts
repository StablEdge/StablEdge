/**
 * 工作区对象引用（对话 / 网页 / 子代理）的纯逻辑：id 生成、marker 编解码。
 *
 * 与 `codeReference.ts` 同族：marker 内联在消息文本里，正文是 JSON 数组
 * `[title, target]`，marker 前缀按种类区分（`<conversation:...>` / `<page:...>` /
 * `<subagent:...>`），模型无需额外结构就能读懂"用户指的是哪一条对话 / 哪个网页"。
 *
 * 本模块不依赖 React / DOM / store：拖拽源、chip 工厂、气泡渲染、hydrate 都从这里取。
 */
import type { ContextReference, ContextReferenceKind } from "../../../entities/chat";

/** 种类 → marker 前缀（不含冒号）。 */
const MARKER_TAG_BY_KIND: Record<ContextReferenceKind, string> = {
  conversation: "conversation",
  web_page: "page",
  sub_agent: "subagent",
};

const KIND_BY_MARKER_TAG: Record<string, ContextReferenceKind> = Object.fromEntries(
  Object.entries(MARKER_TAG_BY_KIND).map(([kind, tag]) => [tag, kind as ContextReferenceKind]),
);

const MARKER_SUFFIX = ">";
/** marker 数组字段数（title, target）。 */
const MARKER_FIELD_COUNT = 2;

/** 消息文本拆分用的 marker 正则（与 renderUserContent / hydrateEditable 的 split 复用）。 */
export const CONTEXT_REF_MARKER_RE = /<(?:conversation|page|subagent):[^>]+>/;

/** 引用 chip 上承载完整 `ContextReference` JSON 的属性。 */
export const CONTEXT_REF_DATA_ATTR = "data-context-ref";
/** 引用 chip 标识属性。 */
export const CONTEXT_REF_ATTR = "data-context-ref-id";
/** 引用 chip 关闭按钮标识属性。 */
export const CONTEXT_REF_CLOSE_ATTR = "data-context-ref-close";

/** 展示名上限：拖进来的对话标题 / 网页标题可能很长，marker 与 chip 只保留前缀。 */
export const CONTEXT_REF_TITLE_MAX_CHARS = 120;

function genContextReferenceId(): string {
  return `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * marker 字段清洗：`<` / `>` 会破坏 `[^>]+` 边界，换成 `_`；换行折成空格。
 * URL 里合法字符不含 `<>`，thread / worker id 更不含，所以只有标题真正会被改写。
 * 能力引用（`capability-mention`）的 marker 同一族、同一清洗口径。
 */
export function sanitizeMarkerField(value: string): string {
  return value.replace(/[<>]/g, "_").replace(/\s+/g, " ").trim();
}

/** 清洗后按 {@link CONTEXT_REF_TITLE_MAX_CHARS} 截断，超长时补省略号。 */
export function clampMarkerTitle(title: string): string {
  const clean = sanitizeMarkerField(title);
  return clean.length > CONTEXT_REF_TITLE_MAX_CHARS
    ? `${clean.slice(0, CONTEXT_REF_TITLE_MAX_CHARS)}…`
    : clean;
}

export function isContextReferenceKind(value: unknown): value is ContextReferenceKind {
  return typeof value === "string" && value in MARKER_TAG_BY_KIND;
}

/** 从拖拽源参数构造完整引用（生成 id、清洗展示名）。`target` 为空时返回 null。 */
export function buildContextReference(input: {
  kind: ContextReferenceKind;
  title: string;
  target: string;
  icon?: string | null;
}): ContextReference | null {
  const target = sanitizeMarkerField(input.target);
  if (!target) return null;
  const title = clampMarkerTitle(input.title) || target;
  return {
    id: genContextReferenceId(),
    kind: input.kind,
    title,
    target,
    ...(input.icon ? { icon: input.icon } : {}),
  };
}

/** 引用 → chip data 属性 JSON。 */
export function serializeContextRef(ref: ContextReference): string {
  return JSON.stringify(ref);
}

/** chip data 属性 JSON → 引用；结构不合法返回 null。 */
export function parseContextRef(raw: string): ContextReference | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  if (!isContextReferenceKind(r.kind) || typeof r.target !== "string" || !r.target) return null;
  return {
    id: typeof r.id === "string" && r.id ? r.id : genContextReferenceId(),
    kind: r.kind,
    title: typeof r.title === "string" && r.title ? r.title : r.target,
    target: r.target,
    ...(typeof r.icon === "string" && r.icon ? { icon: r.icon } : {}),
  };
}

/** 引用 → 消息文本内联 marker：`<conversation:["标题","thread-id"]>`。 */
export function serializeContextRefMarker(ref: ContextReference): string {
  const tag = MARKER_TAG_BY_KIND[ref.kind];
  const fields = [clampMarkerTitle(ref.title), sanitizeMarkerField(ref.target)];
  return `<${tag}:${JSON.stringify(fields)}${MARKER_SUFFIX}`;
}

/** 消息文本 marker → 引用（重新生成 id，不含 icon）；非法返回 null。 */
export function parseContextRefMarker(marker: string): ContextReference | null {
  const colon = marker.indexOf(":");
  if (!marker.startsWith("<") || !marker.endsWith(MARKER_SUFFIX) || colon < 0) return null;
  const kind = KIND_BY_MARKER_TAG[marker.slice(1, colon)];
  if (!kind) return null;
  const body = marker.slice(colon + 1, -MARKER_SUFFIX.length);
  let arr: unknown;
  try {
    arr = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(arr) || arr.length !== MARKER_FIELD_COUNT) return null;
  const [title, target] = arr.map((v) => (v == null ? "" : String(v)));
  if (!target) return null;
  return { id: genContextReferenceId(), kind, title: title || target, target };
}
