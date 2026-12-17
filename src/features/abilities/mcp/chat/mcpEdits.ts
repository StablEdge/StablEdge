import { EDIT_KEY_DECISION } from "../constants";

/**
 * 审批 `edits` 一般只随批准回传；MCP 卡的拒绝也要带上 `mcp_decision`（和备注），
 * sidecar 据此把用户备注写进 `LOCAL_MCP_APPROVAL_DENIED` 结果。
 */
export function mcpEditsSurviveDeny(edits: Record<string, string> | undefined): boolean {
  return !!edits && EDIT_KEY_DECISION in edits;
}
