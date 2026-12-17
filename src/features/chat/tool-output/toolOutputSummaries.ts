/** 已知工具结果的一句话摘要（给用户看），替代写给模型的结构化原文。 */
import {
  CLI_PARTIAL_INSTALL_HINT_MARKER,
  I18N_CLI_CANCELLED_HINT,
  MEMORY_FORGOTTEN,
  MEMORY_NOT_FOUND,
  MEMORY_SAVED_PREFIX,
  MEMORY_TITLE_MAX_CHARS,
  OUTPUT_ACTION_UPDATE,
  OUTPUT_TOOL_CLI_INSTALL,
  OUTPUT_TOOL_MEMORY,
  OUTPUT_TOOL_MEMORY_APPEND,
  OUTPUT_TOOL_MEMORY_FORGET,
  OUTPUT_TOOL_MEMORY_UPDATE,
  OUTPUT_TOOL_SEARCH,
  OUTPUT_TOOL_SLEEP,
  RESULT_FIELD_NAME,
  RESULT_FIELD_REASON,
  RESULT_FIELD_TEXT,
  RESULT_FIELD_TITLE,
  RESULT_FIELD_WAKE_AT_MS,
  SUMMARY_LIST_SEPARATOR,
  TOOL_SEARCH_NAMES_MAX,
} from "./constants";
import { asRecord, nonEmptyString, parseJsonOutput } from "./toolOutputJson";
import { memoryTierLabelKey, resolveMemoryTier } from "../memory-card/memoryTier";
import { sleepWakeLabel } from "../../background-subagents/sleepWake";

export type ToolOutputTranslate = (key: string, options?: Record<string, unknown>) => string;

type Summarizer = (input: string, output: string, t: ToolOutputTranslate) => string | null;

const ELLIPSIS = "…";

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${ELLIPSIS}` : text;
}

/** 记忆的可读名：标题优先，没有标题取正文开头。 */
function memoryName(record: Record<string, unknown> | null): string {
  if (!record) return "";
  const name =
    nonEmptyString(record[RESULT_FIELD_TITLE]) || nonEmptyString(record[RESULT_FIELD_TEXT]);
  return clip(name.replace(/\s+/g, " "), MEMORY_TITLE_MAX_CHARS);
}

/** 认得出档位时用带档位的文案（「已保存 · 项目 · 深刻记忆」），认不出时退回通用文案。 */
function withName(t: ToolOutputTranslate, keys: MemoryKeys, name: string, tier: string): string {
  if (tier) return name ? t(keys[3], { tier, name }) : t(keys[2], { tier });
  return name ? t(keys[1], { name }) : t(keys[0]);
}

type MemoryKeys = [string, string, string, string];

const MEMORY_SAVED_KEYS: MemoryKeys = [
  "tool.output.memorySaved",
  "tool.output.memorySavedNamed",
  "tool.output.memorySavedTier",
  "tool.output.memorySavedTierNamed",
];
const MEMORY_UPDATED_KEYS: MemoryKeys = [
  "tool.output.memoryUpdated",
  "tool.output.memoryUpdatedNamed",
  "tool.output.memoryUpdatedTier",
  "tool.output.memoryUpdatedTierNamed",
];
const MEMORY_FORGOTTEN_KEYS: MemoryKeys = [
  "tool.output.memoryForgotten",
  "tool.output.memoryForgottenNamed",
  "tool.output.memoryForgottenTier",
  "tool.output.memoryForgottenTierNamed",
];

function summarizeMemory(
  input: string,
  output: string,
  t: ToolOutputTranslate,
  forceUpdate = false,
): string | null {
  const text = output.trim();
  const args = asRecord(parseJsonOutput(input));
  if (text === MEMORY_NOT_FOUND) return t("tool.output.memoryNotFound");
  const found = resolveMemoryTier(input, output);
  const tier = found ? t(memoryTierLabelKey(found)) : "";
  if (text.startsWith(MEMORY_FORGOTTEN)) {
    const forgotten = asRecord(parseJsonOutput(text.slice(MEMORY_FORGOTTEN.length)));
    return withName(t, MEMORY_FORGOTTEN_KEYS, memoryName(forgotten), tier);
  }
  if (text.startsWith(MEMORY_SAVED_PREFIX)) {
    return withName(t, MEMORY_SAVED_KEYS, memoryName(args), tier);
  }
  const entry = asRecord(parseJsonOutput(text));
  if (entry && (forceUpdate || nonEmptyString(args?.action) === OUTPUT_ACTION_UPDATE)) {
    return withName(t, MEMORY_UPDATED_KEYS, memoryName(entry) || memoryName(args), tier);
  }
  return null;
}

function summarizeToolSearch(_input: string, output: string, t: ToolOutputTranslate) {
  const found = parseJsonOutput(output);
  if (!Array.isArray(found)) return null;
  const names = found.map((item) => nonEmptyString(asRecord(item)?.[RESULT_FIELD_NAME]));
  const shown = names.filter(Boolean).slice(0, TOOL_SEARCH_NAMES_MAX);
  return t("tool.output.toolsFound", {
    count: found.length,
    names: shown.join(SUMMARY_LIST_SEPARATOR),
  });
}

/** cli_install 可能没装完：保留标记行之前的报错，把写给模型的标记行换成给用户的提示。 */
function summarizeCliInstall(_input: string, output: string, t: ToolOutputTranslate) {
  const lines = output.split("\n");
  const marker = lines.findIndex((line) =>
    line.trimStart().startsWith(CLI_PARTIAL_INSTALL_HINT_MARKER),
  );
  if (marker < 0) return null;
  const error = lines.slice(0, marker).join("\n").trim();
  const hint = t(I18N_CLI_CANCELLED_HINT);
  return error ? `${error}\n${hint}` : hint;
}

/** sleep 回执：「将在 HH:MM 唤醒：原因」。 */
function summarizeSleep(_input: string, output: string, t: ToolOutputTranslate) {
  const receipt = asRecord(parseJsonOutput(output));
  const wakeAt = Number(receipt?.[RESULT_FIELD_WAKE_AT_MS]);
  if (!receipt || !Number.isFinite(wakeAt)) return null;
  return sleepWakeLabel(t, wakeAt, nonEmptyString(receipt[RESULT_FIELD_REASON]));
}

const SUMMARIZERS: Readonly<Record<string, Summarizer>> = {
  [OUTPUT_TOOL_MEMORY]: (input, output, t) => summarizeMemory(input, output, t),
  [OUTPUT_TOOL_MEMORY_APPEND]: (input, output, t) => summarizeMemory(input, output, t),
  [OUTPUT_TOOL_MEMORY_FORGET]: (input, output, t) => summarizeMemory(input, output, t),
  [OUTPUT_TOOL_MEMORY_UPDATE]: (input, output, t) => summarizeMemory(input, output, t, true),
  [OUTPUT_TOOL_SEARCH]: summarizeToolSearch,
  [OUTPUT_TOOL_CLI_INSTALL]: summarizeCliInstall,
  [OUTPUT_TOOL_SLEEP]: summarizeSleep,
};

/** 有摘要的工具返回摘要；没有登记或认不出结果形状时返回 null，交回通用规则。 */
export function summarizeToolOutput(
  toolName: string,
  input: string,
  output: string,
  t: ToolOutputTranslate,
): string | null {
  const summarize = SUMMARIZERS[toolName];
  return summarize ? summarize(input, output, t) : null;
}
