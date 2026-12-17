import type { TFunction } from "i18next";
import { CommandError } from "../../../../platform/invoke";
import { REJECTION_PARAMS, type MemoryRejection } from "./memoryRules";

/** 宿主校验错误代码 → 设置页提示键（与本地校验共用文案）。 */
const ERROR_REJECTIONS: Record<string, MemoryRejection> = {
  MEMORY_DEEP_TOO_LONG: "deepTooLong",
  MEMORY_DEEP_BUDGET_EXCEEDED: "deepBudget",
  MEMORY_EXPERIENCE_TOO_LONG: "experienceTooLong",
  MEMORY_TITLE_TOO_LONG: "titleTooLong",
};

/**
 * 长期记忆命令失败时给用户看的提示：冲突、已删、缺标题和超限各有文案，其余原样显示。
 * `t` 取 `settings` 命名空间。
 */
export function describeMemoryError(e: unknown, t: TFunction): string {
  if (!CommandError.is(e)) return String(e);
  if (e.code === "MEMORY_REVISION_CONFLICT") return t("memoryPrompts.memory.conflict");
  if (e.code === "MEMORY_NOT_FOUND") return t("memoryPrompts.memory.gone");
  if (e.code === "MEMORY_TITLE_REQUIRED") return t("memoryPrompts.memory.titleRequired");
  const rejection = ERROR_REJECTIONS[e.code];
  return rejection ? t(`memoryPrompts.memory.reject.${rejection}`, REJECTION_PARAMS) : String(e);
}
