import { TOOL_OUTPUT_TRUNCATE_LENGTH } from "../constants";

/** 工具卡里展开的输入 / 输出文本统一截断长度。 */
export function truncateToolOutput(text: string): string {
  return text.length > TOOL_OUTPUT_TRUNCATE_LENGTH
    ? `${text.slice(0, TOOL_OUTPUT_TRUNCATE_LENGTH)}...`
    : text;
}
