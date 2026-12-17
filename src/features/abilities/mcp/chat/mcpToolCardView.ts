/** MCP 工具卡的纯展示逻辑：错误码来源合并、进度与耗时文字。不含 React，便于单测。 */
import type { TFunction } from "i18next";
import { KNOWN_ERROR_CODES, LOCAL_MCP_ERROR_PREFIX } from "../constantsErrors";
import { parseMcpToolError, type McpToolError } from "../mcpView";
import { DURATION_FRACTION_DIGITS, MS_PER_SECOND } from "./mcpCallConstants";
import type { McpCallProgress, McpCallState } from "./mcpCallState";

const PERCENT = 100;

/** 错误优先取工具结果文本（带说明）；结果还没到或不是标准格式时用 finished 帧的错误码。 */
export function resolveMcpError(
  output: string | undefined,
  call: McpCallState | null,
): McpToolError | null {
  const fromOutput = parseMcpToolError(output);
  if (fromOutput) return fromOutput;
  const code = call?.code ?? "";
  if (!code.startsWith(LOCAL_MCP_ERROR_PREFIX)) return null;
  const known = (KNOWN_ERROR_CODES as readonly string[]).includes(code) ? code : null;
  return { code, known, detail: "" };
}

export function mcpErrorReason(error: McpToolError, t: TFunction): string {
  return error.known
    ? t(`skills:mcp.error.${error.known}`)
    : t("skills:mcp.error.unknown", { code: error.code });
}

/** `45% · 正在下载` / `3 / 10` / `3`；没有进度时空串。 */
export function mcpProgressText(progress: McpCallProgress | null, t: TFunction): string {
  if (!progress) return "";
  const value =
    progress.total !== null
      ? t("chat:mcp.toolCard.progressPercent", {
          percent: Math.min(PERCENT, Math.round((progress.progress / progress.total) * PERCENT)),
        })
      : t("chat:mcp.toolCard.progressValue", { progress: progress.progress });
  return progress.message ? `${value} · ${progress.message}` : value;
}

export function mcpDurationText(durationMs: number | null, t: TFunction): string {
  if (durationMs === null) return "";
  const seconds = (durationMs / MS_PER_SECOND).toFixed(DURATION_FRACTION_DIGITS);
  return t("chat:mcp.toolCard.duration", { seconds });
}
