/**
 * 能力引用的纯逻辑：构造、chip data 属性 JSON、消息文本 marker 的编解码、去重与下发形态。
 *
 * marker 与工作区对象引用同族：`<plugin:["标题","plugin-id"]>`、`<mcp:[...]>`、
 * `<mcp-tool:[...]>`、`<cli:[...]>`，正文是 JSON 数组 `[title, target]`，清洗口径复用
 * `contextReference` 的 {@link sanitizeMarkerField} / {@link clampMarkerTitle}。
 *
 * 不依赖 React / DOM / store。
 */
import type { CapabilityKind, CapabilityRef, CapabilityRefKey } from "../../../../entities/chat";
import {
  clampMarkerTitle,
  sanitizeMarkerField,
} from "../../../../components/Chat/chatInput/contextReference";
import {
  CAPABILITY_KEY_SEPARATOR,
  CAPABILITY_KIND,
  CAPABILITY_KIND_BY_MARKER_TAG,
  CAPABILITY_MARKER_RE,
  CAPABILITY_MARKER_TAG,
  META_EXPLICIT_CAPABILITIES,
} from "./constants";

const MARKER_PREFIX = "<";
const MARKER_SUFFIX = ">";
const MARKER_TAG_END = ":";
/** marker 数组字段数（title, target）。 */
const MARKER_FIELD_COUNT = 2;

export function isCapabilityKind(value: unknown): value is CapabilityKind {
  return typeof value === "string" && value in CAPABILITY_MARKER_TAG;
}

/** 构造引用：清洗 target 与标题，target 为空返回 null；标题为空时用 target。 */
export function buildCapabilityRef(input: {
  kind: CapabilityKind;
  title: string;
  target: string;
}): CapabilityRef | null {
  const target = sanitizeMarkerField(input.target);
  if (!target) return null;
  return { kind: input.kind, title: clampMarkerTitle(input.title) || target, target };
}

/** 引用的身份键 `kind:target`：去重、回填 hints、关闭按钮都用它。 */
export function capabilityKey(ref: CapabilityRefKey): string {
  return `${ref.kind}${CAPABILITY_KEY_SEPARATOR}${ref.target}`;
}

/** 引用 → chip data 属性 JSON（只含 kind / title / target）。 */
export function serializeCapabilityRef(ref: CapabilityRef): string {
  return JSON.stringify({ kind: ref.kind, title: ref.title, target: ref.target });
}

function refFromRecord(value: unknown): CapabilityRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isCapabilityKind(record.kind) || typeof record.target !== "string") return null;
  const title = typeof record.title === "string" ? record.title : "";
  return buildCapabilityRef({ kind: record.kind, title, target: record.target });
}

/** chip data 属性 JSON → 引用；结构不合法返回 null。 */
export function parseCapabilityRef(raw: string): CapabilityRef | null {
  if (!raw) return null;
  try {
    return refFromRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 引用 → 消息文本内联 marker：`<plugin:["标题","plugin-id"]>`。 */
export function serializeCapabilityMarker(ref: CapabilityRef): string {
  const tag = CAPABILITY_MARKER_TAG[ref.kind];
  const target = sanitizeMarkerField(ref.target);
  const fields = [clampMarkerTitle(ref.title) || target, target];
  return `${MARKER_PREFIX}${tag}${MARKER_TAG_END}${JSON.stringify(fields)}${MARKER_SUFFIX}`;
}

/** 消息文本 marker → 引用；不是能力 marker 或结构不合法返回 null。 */
export function parseCapabilityMarker(marker: string): CapabilityRef | null {
  if (!CAPABILITY_MARKER_RE.test(marker)) return null;
  const colon = marker.indexOf(MARKER_TAG_END);
  const kind = CAPABILITY_KIND_BY_MARKER_TAG[marker.slice(MARKER_PREFIX.length, colon)];
  if (!kind) return null;
  let fields: unknown;
  try {
    fields = JSON.parse(marker.slice(colon + 1, -MARKER_SUFFIX.length));
  } catch {
    return null;
  }
  if (!Array.isArray(fields) || fields.length !== MARKER_FIELD_COUNT) return null;
  const [title, target] = fields.map((v: unknown) => (typeof v === "string" ? v : ""));
  return buildCapabilityRef({ kind, title, target });
}

/** 按 `kind:target` 去重，保留首次出现的顺序。 */
export function dedupeCapabilityRefs<T extends CapabilityRefKey>(refs: readonly T[]): T[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = capabilityKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 只留身份字段（发送选项 / metadata / 请求都不带标题）。 */
export function toCapabilityKeys(refs: readonly CapabilityRefKey[]): CapabilityRefKey[] {
  return dedupeCapabilityRefs(refs).map((ref) => ({ kind: ref.kind, target: ref.target }));
}

/** 请求字段 `explicit_capabilities`；没有时为 undefined（宿主按缺省处理、不下发）。 */
export function capabilityWire(
  refs: readonly CapabilityRefKey[] | undefined,
): CapabilityRefKey[] | undefined {
  const keys = toCapabilityKeys(refs ?? []);
  return keys.length > 0 ? keys : undefined;
}

/** 本轮点名的插件 id（发送时并入 `activated_plugin_ids`）。 */
export function capabilityPluginIds(refs: readonly CapabilityRefKey[] | undefined): string[] {
  return toCapabilityKeys(refs ?? [])
    .filter((ref) => ref.kind === CAPABILITY_KIND.PLUGIN)
    .map((ref) => ref.target);
}

/** 用户段 metadata 片段：有引用时 `{ explicitCapabilities: [...] }`，否则 `{}`。 */
export function capabilityMetadata(
  refs: readonly CapabilityRefKey[] | undefined,
): Record<string, CapabilityRefKey[]> {
  const keys = toCapabilityKeys(refs ?? []);
  return keys.length > 0 ? { [META_EXPLICIT_CAPABILITIES]: keys } : {};
}

/** 外部数据（metadata / 草稿 JSON）里的引用身份列表；非法条目丢弃。 */
export function capabilityKeysFromUnknown(value: unknown): CapabilityRefKey[] {
  if (!Array.isArray(value)) return [];
  return toCapabilityKeys(
    value.flatMap((item) => {
      const ref = refFromRecord(item);
      return ref ? [ref] : [];
    }),
  );
}
