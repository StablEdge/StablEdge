/**
 * 用户中止一轮时被打断的工具调用：工具拿不到返回值，卡片按工具名补一句取消提示。
 * 只登记中断后可能留下残留的工具（如安装类）；没登记的工具保持原样，不显示任何提示。
 */
import { I18N_CLI_CANCELLED_HINT, OUTPUT_TOOL_CLI_INSTALL } from "./constants";

/** tool_call 段 metadata 上的取消标记键（`streamEnd` 在用户中止的一轮里写入）。 */
export const TOOL_CALL_CANCELLED_META = "cancelled";

/** 工具名 → 取消提示的 i18n key（chat 命名空间）。以后 mcp_install 等在这里加一行即可。 */
export const TOOL_CANCELLED_HINT_KEYS: Readonly<Record<string, string>> = {
  [OUTPUT_TOOL_CLI_INSTALL]: I18N_CLI_CANCELLED_HINT,
};

type CancellableToolCall = { toolName: string; output?: string; cancelled?: boolean };

/** 被用户取消、没有结果、且登记过提示的工具返回提示 key；其余返回 null。 */
export function toolCancelledHintKey(call: CancellableToolCall): string | null {
  if (!call.cancelled || call.output) return null;
  return TOOL_CANCELLED_HINT_KEYS[call.toolName] ?? null;
}

/** 同上，返回翻译后的提示文案；不需要提示时返回 undefined（调用方回落到原结果）。 */
export function toolCancelledHint(
  call: CancellableToolCall,
  t: (key: string) => string,
): string | undefined {
  const key = toolCancelledHintKey(call);
  return key ? t(key) : undefined;
}
