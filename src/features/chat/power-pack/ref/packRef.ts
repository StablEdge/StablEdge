/**
 * 功力包引用的纯逻辑：chip data 属性 JSON、消息文本 marker `<pack:["名字","pack-id"]>` 的编解码、
 * 去重、回填键与用户段 metadata。清洗口径复用 `contextReference` 的
 * {@link sanitizeMarkerField} / {@link clampMarkerTitle}。不依赖 React / DOM / store。
 */
import type { PowerPackRef } from "../../../../entities/chat";
import {
  clampMarkerTitle,
  sanitizeMarkerField,
} from "../../../../components/Chat/chatInput/contextReference";
import {
  META_EXPLICIT_PACKS,
  PACK_HINT_KEY_PREFIX,
  PACK_MARKER_RE,
  PACK_MARKER_TAG,
  PACKS_PER_MESSAGE_MAX,
} from "../constants";

const MARKER_HEAD = `<${PACK_MARKER_TAG}:`;
const MARKER_TAIL = ">";
/** marker 数组字段数（name, id）。 */
const MARKER_FIELD_COUNT = 2;

/** 构造引用：id 为空返回 null；名字为空时用 id。 */
export function buildPackRef(input: { id: string; name: string }): PowerPackRef | null {
  const id = sanitizeMarkerField(input.id);
  if (!id) return null;
  return { id, name: clampMarkerTitle(input.name) || id };
}

/** `ChipHints.capabilities` 里的键：`pack:<id>`。 */
export function packHintKey(ref: Pick<PowerPackRef, "id">): string {
  return `${PACK_HINT_KEY_PREFIX}${ref.id}`;
}

export function serializePackRef(ref: PowerPackRef): string {
  return JSON.stringify({ id: ref.id, name: ref.name });
}

function refFromRecord(value: unknown): PowerPackRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string") return null;
  return buildPackRef({ id: record.id, name: typeof record.name === "string" ? record.name : "" });
}

/** chip data 属性 JSON → 引用；结构不合法返回 null。 */
export function parsePackRef(raw: string): PowerPackRef | null {
  if (!raw) return null;
  try {
    return refFromRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function serializePackMarker(ref: PowerPackRef): string {
  const id = sanitizeMarkerField(ref.id);
  return `${MARKER_HEAD}${JSON.stringify([clampMarkerTitle(ref.name) || id, id])}${MARKER_TAIL}`;
}

/** 消息文本 marker → 引用；不是包 marker 或结构不合法返回 null。 */
export function parsePackMarker(marker: string): PowerPackRef | null {
  if (!PACK_MARKER_RE.test(marker)) return null;
  let fields: unknown;
  try {
    fields = JSON.parse(marker.slice(MARKER_HEAD.length, -MARKER_TAIL.length));
  } catch {
    return null;
  }
  if (!Array.isArray(fields) || fields.length !== MARKER_FIELD_COUNT) return null;
  const [name, id] = fields.map((v: unknown) => (typeof v === "string" ? v : ""));
  return buildPackRef({ id, name });
}

/** 按 id 去重、保留首次出现顺序，最多 {@link PACKS_PER_MESSAGE_MAX} 个。 */
export function dedupePackRefs(refs: readonly PowerPackRef[]): PowerPackRef[] {
  const seen = new Set<string>();
  const out: PowerPackRef[] = [];
  for (const ref of refs) {
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
    if (out.length >= PACKS_PER_MESSAGE_MAX) break;
  }
  return out;
}

/** 外部数据（metadata / 草稿 JSON）里的包引用；非法条目丢弃。 */
export function packRefsFromUnknown(value: unknown): PowerPackRef[] {
  if (!Array.isArray(value)) return [];
  return dedupePackRefs(
    value.flatMap((item) => {
      const ref = refFromRecord(item);
      return ref ? [ref] : [];
    }),
  );
}

/** 用户段 metadata 片段：有包时 `{ explicitPacks: [...] }`，否则 `{}`。 */
export function packMetadata(
  refs: readonly PowerPackRef[] | undefined,
): Record<string, PowerPackRef[]> {
  const list = dedupePackRefs(refs ?? []);
  return list.length > 0 ? { [META_EXPLICIT_PACKS]: list } : {};
}
