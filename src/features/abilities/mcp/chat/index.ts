/** 对话侧引用 MCP 卡片的唯一入口。 */
import { APPROVAL_KIND_MCP_TOOL } from "../constants";
import { parseMcpApproval, type McpApprovalPayload } from "./mcpApprovalPayload";

export { McpApprovalCard } from "./McpApprovalCard";
export { McpToolCallCard } from "./McpToolCallCard";
export { McpInstallFollowUp } from "./McpInstallFollowUp";
export { isMcpToolName } from "../mcpView";
export { mcpEditsSurviveDeny } from "./mcpEdits";
export { handleMcpCallEvent } from "./mcpCallState";
export type { McpApprovalPayload };

/** 确认卡是 MCP 工具卡且载荷完整时返回载荷；否则 null（走通用确认卡）。 */
export function mcpApprovalOf(kind: string | undefined, mcp: unknown): McpApprovalPayload | null {
  return kind === APPROVAL_KIND_MCP_TOOL ? parseMcpApproval(mcp) : null;
}
