/**
 * 插件包裹引用的纯逻辑：chip data 属性 JSON、消息文本 marker
 * `<plugin-chip:["label","pluginId","chipId","ref"]>` 的编解码、去重、用户段 metadata 与
 * 回填匹配。清洗口径复用 `contextReference` 的 {@link sanitizeMarkerField} / {@link clampMarkerTitle}，
 * 照功力包 `power-pack/ref/packRef` 的写法。不依赖 React / DOM / store。
 */
import type { CapabilityRefKey, PluginChipRef } from "../../../entities/chat";
import {
  clampMarkerTitle,
  sanitizeMarkerField,
} from "../../../components/Chat/chatInput/contextReference";
import { CAPABILITY_KIND } from "../capability-mention/ref/constants";
import {
  META_PLUGIN_CHIPS,
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_MARKER_FIELD_COUNT,
  PLUGIN_CHIP_MARKER_RE,
  PLUGIN_CHIP_FILES_MAX,
  PLUGIN_CHIP_MARKER_TAG,
  PLUGIN_CHIP_PATH_MAX_CHARS,
  PLUGIN_CHIP_PLUGIN_NAME_MAX_CHARS,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
  PLUGIN_CHIPS_PER_MESSAGE_MAX,
} from "./constants";

const MARKER_HEAD = `<${PLUGIN_CHIP_MARKER_TAG}:`;
const MARKER_TAIL = ">";
/** 同一个包裹的身份键分隔符（pluginId 含 `.`，chipId 只含 `[a-z0-9_-]`）。 */
const IDENTITY_SEPARATOR = "\n";

function clampChars(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

/** 附件路径：只收非空、不超长的字符串，去重，最多 {@link PLUGIN_CHIP_FILES_MAX} 个。 */
function cleanPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths = value.filter(
    (item): item is string =>
      typeof item === "string" && item.length > 0 && item.length <= PLUGIN_CHIP_PATH_MAX_CHARS,
  );
  return Array.from(new Set(paths)).slice(0, PLUGIN_CHIP_FILES_MAX);
}

/** 放入时记下的展示事实（是否签名、插件名、附件路径）：只带有值的字段。 */
function refFacts(input: {
  verified?: boolean | null;
  pluginName?: string | null;
  files?: unknown;
}): Pick<PluginChipRef, "verified" | "pluginName" | "files"> {
  const pluginName = clampChars(
    clampMarkerTitle(input.pluginName ?? ""),
    PLUGIN_CHIP_PLUGIN_NAME_MAX_CHARS,
  );
  const files = cleanPaths(input.files);
  return {
    ...(typeof input.verified === "boolean" ? { verified: input.verified } : {}),
    ...(pluginName ? { pluginName } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}

/** 构造引用：pluginId / chipId 为空返回 null；label 为空用 title，title 为空用 label，再空用 chipId。 */
export function buildPluginChipRef(input: {
  pluginId: string;
  chipId: string;
  label?: string | null;
  ref?: string | null;
  text?: string | null;
  title?: string | null;
  verified?: boolean | null;
  pluginName?: string | null;
  files?: readonly string[] | null;
}): PluginChipRef | null {
  const pluginId = sanitizeMarkerField(input.pluginId);
  const chipId = sanitizeMarkerField(input.chipId);
  if (!pluginId || !chipId) return null;
  const title = clampChars(clampMarkerTitle(input.title ?? ""), PLUGIN_CHIP_LABEL_MAX_CHARS);
  const label =
    clampChars(clampMarkerTitle(input.label ?? ""), PLUGIN_CHIP_LABEL_MAX_CHARS) || title || chipId;
  const ref = clampChars(sanitizeMarkerField(input.ref ?? ""), PLUGIN_CHIP_REF_MAX_CHARS);
  const text = clampChars((input.text ?? "").trim(), PLUGIN_CHIP_TEXT_MAX_CHARS);
  return {
    pluginId,
    chipId,
    label,
    ref: ref || null,
    text: text || null,
    title: title || label,
    ...refFacts(input),
  };
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function refFromRecord(value: unknown): PluginChipRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const pluginId = str(record.pluginId);
  const chipId = str(record.chipId);
  if (pluginId === null || chipId === null) return null;
  return buildPluginChipRef({
    pluginId,
    chipId,
    label: str(record.label),
    ref: str(record.ref),
    text: str(record.text),
    title: str(record.title),
    verified: typeof record.verified === "boolean" ? record.verified : null,
    pluginName: str(record.pluginName),
    files: cleanPaths(record.files),
  });
}

export function serializePluginChipRef(ref: PluginChipRef): string {
  const { pluginId, chipId, label, ref: value, text, title, verified, pluginName, files } = ref;
  return JSON.stringify({
    pluginId,
    chipId,
    label,
    ref: value,
    text,
    title,
    ...refFacts({ verified, pluginName, files }),
  });
}

/** chip data 属性 JSON → 引用；结构不合法返回 null。 */
export function parsePluginChipRef(raw: string): PluginChipRef | null {
  if (!raw) return null;
  try {
    return refFromRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 引用 → 正文 marker（text / title 不进正文，在 metadata 里）。 */
export function serializePluginChipMarker(ref: PluginChipRef): string {
  const fields = [
    clampChars(clampMarkerTitle(ref.label), PLUGIN_CHIP_LABEL_MAX_CHARS) || ref.chipId,
    sanitizeMarkerField(ref.pluginId),
    sanitizeMarkerField(ref.chipId),
    clampChars(sanitizeMarkerField(ref.ref ?? ""), PLUGIN_CHIP_REF_MAX_CHARS),
  ];
  return `${MARKER_HEAD}${JSON.stringify(fields)}${MARKER_TAIL}`;
}

/** 正文 marker → 引用（title 先用 label、text 为空，回填时再按 metadata 补）；不合法返回 null。 */
export function parsePluginChipMarker(marker: string): PluginChipRef | null {
  if (!PLUGIN_CHIP_MARKER_RE.test(marker)) return null;
  let fields: unknown;
  try {
    fields = JSON.parse(marker.slice(MARKER_HEAD.length, -MARKER_TAIL.length));
  } catch {
    return null;
  }
  if (!Array.isArray(fields) || fields.length !== PLUGIN_CHIP_MARKER_FIELD_COUNT) return null;
  const [label, pluginId, chipId, ref] = fields.map((v: unknown) =>
    typeof v === "string" ? v : "",
  );
  return buildPluginChipRef({ pluginId, chipId, label, ref });
}

/** 一次放入的身份：插件 + 包裹 + ref + label（同一个包裹放两次、label 不同算两个）。 */
export function pluginChipIdentity(
  ref: Pick<PluginChipRef, "pluginId" | "chipId" | "ref" | "label">,
): string {
  return [ref.pluginId, ref.chipId, ref.ref ?? "", ref.label].join(IDENTITY_SEPARATOR);
}

/** 按身份去重、保序，最多 {@link PLUGIN_CHIPS_PER_MESSAGE_MAX} 个。 */
export function dedupePluginChipRefs(refs: readonly PluginChipRef[]): PluginChipRef[] {
  const seen = new Set<string>();
  const out: PluginChipRef[] = [];
  for (const ref of refs) {
    const key = pluginChipIdentity(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= PLUGIN_CHIPS_PER_MESSAGE_MAX) break;
  }
  return out;
}

/** 外部数据（metadata / 草稿 JSON）里的包裹引用；非法条目丢弃。 */
export function pluginChipRefsFromUnknown(value: unknown): PluginChipRef[] {
  if (!Array.isArray(value)) return [];
  return dedupePluginChipRefs(
    value.flatMap((item) => {
      const ref = refFromRecord(item);
      return ref ? [ref] : [];
    }),
  );
}

/** 用户段 metadata 片段：有包裹时 `{ pluginChips: [...] }`，否则 `{}`。 */
export function pluginChipMetadata(
  refs: readonly PluginChipRef[] | undefined,
): Record<string, PluginChipRef[]> {
  const list = dedupePluginChipRefs(refs ?? []);
  return list.length > 0 ? { [META_PLUGIN_CHIPS]: list } : {};
}

/**
 * 回填：marker 解析出的引用在发送时记下的列表里能找到（同一身份）才还原成 chip，
 * 并补上 title / text；找不到返回 null（手打 / 粘贴的 marker 保持文本）。
 */
export function matchPluginChipHint(
  parsed: PluginChipRef,
  hints: readonly PluginChipRef[] | undefined,
): PluginChipRef | null {
  const key = pluginChipIdentity(parsed);
  return hints?.find((hint) => pluginChipIdentity(hint) === key) ?? null;
}

/** 本轮点亮的插件（并进 `explicit_capabilities`，同插件小球）。 */
export function pluginChipCapabilityKeys(refs: readonly PluginChipRef[]): CapabilityRefKey[] {
  const ids = Array.from(new Set(refs.map((ref) => ref.pluginId)));
  return ids.map((target) => ({ kind: CAPABILITY_KIND.PLUGIN, target }));
}
