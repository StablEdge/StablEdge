/**
 * 发送请求里的 `plugin_chips`（生成的 `SendMessageRequest.plugin_chips?: PluginChipNote[]`）：
 * 由输入框产出的 `pluginChips`（与用户段 metadata 同一份）映射成蛇形字段，模型本轮读到包裹的
 * 说明与引用值。纯函数，不依赖 React / DOM / store。
 *
 * - 只带有 text 或 ref 的包裹（只有标题的包裹对模型没有信息，正文 marker 已经够了）；
 * - `plugin_id`、`chip_id` 为空的跳过：宿主缺这两个字段会让整个请求反序列化失败；
 * - 最多 {@link PLUGIN_CHIP_NOTES_PER_REQUEST_MAX} 条，各字段按前端长度上限截断，空字段不带键。
 */
import type { PluginChipRef } from "../../../entities/chat";
import {
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_NOTES_PER_REQUEST_MAX,
  PLUGIN_CHIP_PLUGIN_NAME_MAX_CHARS,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
} from "./constants";
import type { PluginChipNote } from "./hostTypes";

/** 非空白的字符串原样返回，其余（空、只有空白、不是字符串）返回 undefined。 */
function nonBlank(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** 非空白时按字符（码点）截到 `max`。 */
function clipped(value: string | null | undefined, max: number): string | undefined {
  const text = nonBlank(value);
  if (!text) return undefined;
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") : text;
}

function noteOf(chip: PluginChipRef): PluginChipNote | null {
  const pluginId = nonBlank(chip.pluginId);
  const chipId = nonBlank(chip.chipId);
  if (!pluginId || !chipId) return null;
  const ref = clipped(chip.ref, PLUGIN_CHIP_REF_MAX_CHARS);
  const text = clipped(chip.text, PLUGIN_CHIP_TEXT_MAX_CHARS);
  if (!ref && !text) return null;
  const pluginName = clipped(chip.pluginName, PLUGIN_CHIP_PLUGIN_NAME_MAX_CHARS);
  const label = clipped(chip.label, PLUGIN_CHIP_LABEL_MAX_CHARS);
  return {
    plugin_id: pluginId,
    ...(pluginName ? { plugin_name: pluginName } : {}),
    chip_id: chipId,
    ...(label ? { label } : {}),
    ...(ref ? { ref } : {}),
    ...(text ? { text } : {}),
  };
}

/** 发送请求的 `plugin_chips`；一条可带的都没有时返回 undefined（不下发空数组）。 */
export function pluginChipNotesForSend(
  chips: readonly PluginChipRef[] | undefined,
): PluginChipNote[] | undefined {
  if (!chips?.length) return undefined;
  const notes: PluginChipNote[] = [];
  for (const chip of chips) {
    const note = noteOf(chip);
    if (note) notes.push(note);
    if (notes.length >= PLUGIN_CHIP_NOTES_PER_REQUEST_MAX) break;
  }
  return notes.length > 0 ? notes : undefined;
}
