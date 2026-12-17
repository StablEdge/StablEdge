/**
 * `mcp__<server>__<tool>` 的工具卡：标题写明服务器与工具；结果是 `LOCAL_MCP_*` 错误时标题
 * 换成固定说明（不拼接服务器内容），并在能靠设置解决的错误下给「去设置」，跳到能力中心 ›
 * MCP 并打开该服务器详情。展开仍是通用的入参 / 结果。
 *
 * 调用进行中显示 `mcp_tool_progress` 的进度，结束后显示耗时；`mcp_tool_finished` 带错误码
 * 而结果还没到时也按错误码给说明；宿主截断过结果时标「结果已截断」；对话安全档关、宿主没弹卡
 * 直接放行时标「未开安全确认，自动放行」。
 *
 * 结果里有「图片已附上」行时，卡片下方直接显示缩略图（见 `McpImageThumb`）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ExpandableToolCallCard,
  type ToolCallStatus,
} from "../../../../components/Chat/chatCards/ToolCallCards";
import {
  TOOL_STATUS_FAILED,
  TOOL_STATUS_NOT_EXECUTED,
  TOOL_STATUS_SUCCESS,
} from "../../../../components/Chat/constants";
import { StatusTag } from "../../../../shared/ui/StatusTag";
import { NO_SETTINGS_LINK_CODES } from "../constantsErrors";
import { requestMcpServerFocus } from "../mcpFocusRequestStore";
import { parseMcpToolName } from "../mcpView";
import { MCP_CALL_PHASE, MCP_FINISH_STATUS } from "./mcpCallConstants";
import { useMcpCallState, type McpCallState } from "./mcpCallState";
import { McpImageThumb } from "./McpImageThumb";
import { extractMcpImagePaths } from "./mcpImagePaths";
import {
  mcpDurationText,
  mcpErrorReason,
  mcpProgressText,
  resolveMcpError,
} from "./mcpToolCardView";

function effectiveStatus(
  status: ToolCallStatus,
  call: McpCallState | null,
  failed: boolean,
): ToolCallStatus {
  // 未执行的调用没有 MCP 进度，回执里的拒绝文字也不该把它改写成「失败」。
  if (status === TOOL_STATUS_NOT_EXECUTED) return status;
  if (failed) return TOOL_STATUS_FAILED;
  if (call?.phase !== MCP_CALL_PHASE.FINISHED) return status;
  return call.status === MCP_FINISH_STATUS.OK ? status : TOOL_STATUS_FAILED;
}

export function McpToolCallCard({
  icon,
  toolName,
  toolCallId,
  input,
  output,
  failed = false,
  status,
}: {
  icon: ReactNode;
  toolName: string;
  /** 用于关联 `mcp_tool_*` 帧；历史回放时这些帧已不在，卡片只按结果文本展示。 */
  toolCallId?: string;
  input: string;
  output?: string;
  /** 工具结果段已标失败（如通用工具层的异常）。 */
  failed?: boolean;
  status: ToolCallStatus;
}) {
  const { t } = useTranslation(["chat", "skills"]);
  const call = useMcpCallState(toolCallId);
  const parsed = parseMcpToolName(toolName);
  if (!parsed) return null;
  const name = `${parsed.server} · ${parsed.tool}`;
  const error = resolveMcpError(output, call);
  const label = error ? t("mcp.toolCard.failed", { name, reason: mcpErrorReason(error, t) }) : name;
  const shown = effectiveStatus(status, call, failed || error !== null);
  const running = call?.phase === MCP_CALL_PHASE.RUNNING && !output;
  const detail = running
    ? mcpProgressText(call.progress, t)
    : mcpDurationText(call?.durationMs ?? null, t);
  const truncated = call?.truncated === true && shown === TOOL_STATUS_SUCCESS;
  const autoAllowed = call?.safetyAutoAllowed === true;
  const byServer = call?.serverRuleAllowed === true;
  const showSettings = error !== null && !NO_SETTINGS_LINK_CODES.has(error.code);
  const imagePaths = error ? [] : extractMcpImagePaths(output, toolCallId);
  return (
    <div data-testid="mcp-tool-card" data-mcp-code={error?.code}>
      <ExpandableToolCallCard
        icon={icon}
        label={label}
        resultTool={toolName}
        input={input}
        output={output}
        status={shown}
        detail={detail || undefined}
        badge={
          truncated || autoAllowed || byServer ? (
            <>
              {autoAllowed && (
                <StatusTag tone="off" className="shrink-0">
                  {t("mcp.toolCard.safetyAutoAllowed")}
                </StatusTag>
              )}
              {byServer && (
                <StatusTag tone="off" className="shrink-0">
                  {t("mcp.toolCard.serverRuleAllowed")}
                </StatusTag>
              )}
              {truncated && (
                <StatusTag tone="wait" className="shrink-0">
                  {t("mcp.toolCard.truncated")}
                </StatusTag>
              )}
            </>
          ) : undefined
        }
      />
      <McpImageThumb server={parsed.server} paths={imagePaths} />
      {showSettings && (
        <div className="flex items-center gap-2 px-3 pb-1 text-caption text-fg-subtle">
          <span className="min-w-0 truncate">{t("mcp.toolCard.settingsHint")}</span>
          <button
            type="button"
            className="shrink-0 text-fg-secondary hover:underline"
            onClick={() => requestMcpServerFocus(parsed.server)}
          >
            {t("mcp.toolCard.openSettings")}
          </button>
        </div>
      )}
    </div>
  );
}
