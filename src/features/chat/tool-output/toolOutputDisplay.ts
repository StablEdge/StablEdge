/**
 * 工具结果的用户可见形态。
 *
 * 工具结果原文是写给模型的：多数是 `json.dumps(...)`，报错还带纠偏话术。工具卡不应原样摊给用户，
 * 统一在这里判定失败、取错误说明、给已知工具出一句摘要；其余结构化结果不显示正文。
 * 只改展示，不改落库与回放给模型的内容。
 */
import {
  ARGUMENT_ERROR_SUFFIX,
  GATE_DENIED_CODE_SEPARATOR,
  GATE_DENIED_CODES,
  MEMORY_NOT_FOUND,
  RESULT_FIELD_CODE,
  RESULT_FIELD_ERROR,
  RESULT_FIELD_MESSAGE,
  RESULT_FIELD_NOTE,
  RESULT_FIELD_OK,
  TOOL_ERROR_CODE_KEYS,
  TOOL_ERROR_PREFIX,
  TOOL_GATEWAY_ERROR_PREFIX,
  TOOL_RUN_ERROR_LEAD,
  WEB_RESEARCH_ERROR_PREFIXES,
} from "./constants";
import { tKb } from "../../../i18n/t";
import { servicePolicyErrorKey } from "../../plugin-workers/servicePolicy";
import { summarizeToolOutput, type ToolOutputTranslate } from "./toolOutputSummaries";
import { asRecord, nonEmptyString, parseJsonOutput } from "./toolOutputJson";

const FAILURE_PREFIXES: readonly string[] = [
  TOOL_ERROR_PREFIX,
  TOOL_GATEWAY_ERROR_PREFIX,
  ...WEB_RESEARCH_ERROR_PREFIXES,
  ...GATE_DENIED_CODES.map((code) => `${code}${GATE_DENIED_CODE_SEPARATOR}`),
];

/**
 * 结构化错误的说明：`{"error": {...}}`、`{"error": "..."}`、`{"ok": false, ...}`。
 * 不是结构化错误返回 null；是错误但没有说明时返回空串。
 */
export function structuredErrorMessage(output: string | undefined): string | null {
  const parsed = asRecord(parseJsonOutput(output));
  if (!parsed) return null;
  const error = parsed[RESULT_FIELD_ERROR];
  const direct = nonEmptyString(error);
  if (direct) return direct;
  const detail = asRecord(error);
  if (detail) {
    return (
      nonEmptyString(detail[RESULT_FIELD_MESSAGE]) || nonEmptyString(detail[RESULT_FIELD_CODE])
    );
  }
  if (parsed[RESULT_FIELD_OK] === false) {
    return (
      nonEmptyString(parsed[RESULT_FIELD_MESSAGE]) || nonEmptyString(parsed[RESULT_FIELD_NOTE])
    );
  }
  return null;
}

/** 工具结果是否表示失败。 */
export function isFailedToolOutput(output: string | undefined): boolean {
  if (!output) return false;
  const text = output.trimStart();
  return (
    FAILURE_PREFIXES.some((prefix) => text.startsWith(prefix)) ||
    text.trimEnd() === MEMORY_NOT_FOUND ||
    structuredErrorMessage(text) !== null
  );
}

/** 报错里带了已登记的 `[CODE]` 时换成界面文案的 key（见 `TOOL_ERROR_CODE_KEYS`），否则返回 null。 */
export function codedToolErrorKey(output: string): string | null {
  for (const [code, key] of Object.entries(TOOL_ERROR_CODE_KEYS)) {
    if (output.includes(`[${code}]`)) return key;
  }
  return null;
}

/** 去掉报错里只对模型有意义的部分：`Error running <工具>:` 前缀与参数错误的纠偏话术。 */
export function cleanToolErrorText(text: string): string {
  return text.replace(TOOL_RUN_ERROR_LEAD, "").replace(ARGUMENT_ERROR_SUFFIX, "").trim();
}

/**
 * 工具卡展开后显示的正文；空串表示没有值得显示的正文。
 * 顺序：已登记的带码错误 → 结构化错误 → 已知工具摘要 → 其余 JSON 不显示 → 纯文本（去掉给模型的话术）。
 * 插件调全局服务被「本电脑模式」档位拒绝的码（`PLUGIN_SERVICE_POLICY_*`）嵌在别的报错里也认，
 * 文案在 `kb` 命名空间（与插件详情共用）。
 */
export function displayToolOutput(
  toolName: string,
  input: string,
  output: string | undefined,
  t: ToolOutputTranslate,
): string {
  if (!output) return "";
  // 已登记的 `[CODE]` 方括号标签本身就足够明确，不再先判失败：有的工具把异常转成普通字符串返回、
  // 不带失败前缀（browser 已改为 `Error: 打开失败: …`），先判失败会让 `[EDGE_UPDATE_PENDING]` 等码漏掉。
  const codedKey = codedToolErrorKey(output);
  if (codedKey) return t(codedKey);
  const servicePolicyKey = isFailedToolOutput(output) ? servicePolicyErrorKey(output) : null;
  if (servicePolicyKey) return tKb(servicePolicyKey);
  const errorMessage = structuredErrorMessage(output);
  if (errorMessage !== null) return errorMessage || t("tool.output.failed");
  const summary = summarizeToolOutput(toolName, input, output, t);
  if (summary !== null) return summary;
  if (parseJsonOutput(output) !== undefined) return "";
  return cleanToolErrorText(output);
}
