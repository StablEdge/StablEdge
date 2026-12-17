/**
 * 工具自报注解的展示归类（勾选表「标注」列）。只用于展示：服务器级「始终允许」覆盖全部工具，
 * 不看注解（宿主 `rules_eval` 硬规则 1）。
 */
import {
  TOOL_HINT_DESTRUCTIVE,
  TOOL_HINT_READ_ONLY,
  TOOL_HINT_TAG,
  type ToolHintTag,
} from "./constantsAllow";

function hintRecord(annotations: unknown): Record<string, unknown> {
  return annotations && typeof annotations === "object" && !Array.isArray(annotations)
    ? (annotations as Record<string, unknown>)
    : {};
}

/** 勾选表「标注」列：只读 / 只新增（destructiveHint=false）/ 会改动 / 未声明。 */
export function toolHintTag(annotations: unknown): ToolHintTag {
  const record = hintRecord(annotations);
  if (record[TOOL_HINT_READ_ONLY] === true) return TOOL_HINT_TAG.READ_ONLY;
  if (record[TOOL_HINT_DESTRUCTIVE] === false) return TOOL_HINT_TAG.ADDITIVE;
  if (record[TOOL_HINT_DESTRUCTIVE] === true) return TOOL_HINT_TAG.DESTRUCTIVE;
  return TOOL_HINT_TAG.UNDECLARED;
}
