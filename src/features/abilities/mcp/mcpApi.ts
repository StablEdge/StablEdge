/**
 * 能力中心 › MCP 的宿主命令封装：写命令统一带账号作用域令牌，组件不直接拼 args。
 */
import type { TFunction } from "i18next";
import type { McpCredentialInput, McpServerDraft } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";

const scope = () => requireAccountScopeToken();

export const mcpApi = {
  listServers: () => invokeCmd(CMD.MCP_LIST_SERVERS),
  getServer: (serverId: string) => invokeCmd(CMD.MCP_GET_SERVER, { serverId }),
  upsertServer: (serverId: string | null, draft: McpServerDraft) =>
    invokeCmd(CMD.MCP_UPSERT_SERVER, { serverId, draft, scopeToken: scope() }),
  deleteServer: (serverId: string) =>
    invokeCmd(CMD.MCP_DELETE_SERVER, { serverId, scopeToken: scope() }),
  setEnabled: (serverId: string, enabled: boolean) =>
    invokeCmd(CMD.MCP_SET_ENABLED, { serverId, enabled, scopeToken: scope() }),
  previewImport: (text: string) => invokeCmd(CMD.MCP_PREVIEW_IMPORT, { text, scopeToken: scope() }),
  commitImport: (text: string, names: string[] | null) =>
    invokeCmd(CMD.MCP_COMMIT_IMPORT, { text, names, scopeToken: scope() }),
  trustServer: (serverId: string, expectedFingerprint: string | null) =>
    invokeCmd(CMD.MCP_TRUST_SERVER, { serverId, expectedFingerprint, scopeToken: scope() }),
  revokeTrust: (serverId: string) =>
    invokeCmd(CMD.MCP_REVOKE_TRUST, { serverId, scopeToken: scope() }),
  testConnection: (serverId: string) =>
    invokeCmd(CMD.MCP_TEST_CONNECTION, { serverId, scopeToken: scope() }),
  restart: (serverId: string) => invokeCmd(CMD.MCP_RESTART, { serverId, scopeToken: scope() }),
  stop: (serverId: string) => invokeCmd(CMD.MCP_STOP, { serverId, scopeToken: scope() }),
  listTools: (serverId: string, refresh: boolean) =>
    invokeCmd(CMD.MCP_LIST_TOOLS, { serverId, refresh }),
  setToolEnabled: (serverId: string, tool: string, enabled: boolean) =>
    invokeCmd(CMD.MCP_SET_TOOL_ENABLED, { serverId, tool, enabled, scopeToken: scope() }),
  acceptToolChanges: (serverId: string, tools: string[] | null) =>
    invokeCmd(CMD.MCP_ACCEPT_TOOL_CHANGES, { serverId, tools, scopeToken: scope() }),
  /** 给选中的工具各写一条工具级「始终允许」规则（不写服务器级，以后新增的工具仍要问）。 */
  allowTools: (serverId: string, tools: string[]) =>
    invokeCmd(CMD.MCP_ALLOW_TOOLS, { serverId, tools, scopeToken: scope() }),
  listRules: () => invokeCmd(CMD.MCP_LIST_RULES),
  deleteRule: (ruleId: string) => invokeCmd(CMD.MCP_DELETE_RULE, { ruleId, scopeToken: scope() }),
  resetChoices: () => invokeCmd(CMD.MCP_RESET_CHOICES, { scopeToken: scope() }),
  setSecret: (serverId: string, key: string, value: string) =>
    invokeCmd(CMD.MCP_SET_SECRET, { serverId, key, value, scopeToken: scope() }),
  deleteSecret: (serverId: string, key: string) =>
    invokeCmd(CMD.MCP_DELETE_SECRET, { serverId, key, scopeToken: scope() }),
  saveCredentials: (serverId: string, rows: McpCredentialInput[], removed: string[]) =>
    invokeCmd(CMD.MCP_SAVE_CREDENTIALS, { serverId, rows, removed, scopeToken: scope() }),
  secretStatus: (serverId: string) => invokeCmd(CMD.MCP_SECRET_STATUS, { serverId }),
  /** 远程 OAuth 登录 / 重新授权：宿主打开系统浏览器并等本机回调（最多 10 分钟），只回登录状态。 */
  oauthLogin: (serverId: string) =>
    invokeCmd(CMD.MCP_OAUTH_LOGIN, { serverId, scopeToken: scope() }),
  oauthLogout: (serverId: string) =>
    invokeCmd(CMD.MCP_OAUTH_LOGOUT, { serverId, scopeToken: scope() }),
  oauthStatus: (serverId: string) => invokeCmd(CMD.MCP_OAUTH_STATUS, { serverId }),
  getLogs: (serverId: string) => invokeCmd(CMD.MCP_GET_LOGS, { serverId }),
  exportDiagnostics: (serverId: string) => invokeCmd(CMD.MCP_EXPORT_DIAGNOSTICS, { serverId }),
};

/** 命令失败时给界面的一句话：优先宿主的 message，不回显参数。 */
export function mcpErrorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/** 带错误码的宿主错误（`lastError`、测试结果、命令错误）→ `mcp.error.<code>` 本地化文案，没有对应文案时退回宿主 message。 */
export function mcpCodedErrorText(t: TFunction, error: { code: string; message: string }): string {
  return t(`skills:mcp.error.${error.code}`, error.message);
}

/** 命令失败时给界面的一句话：带码的宿主错误走 {@link mcpCodedErrorText}，其余同 {@link mcpErrorText}。 */
export function mcpCommandErrorText(t: TFunction, error: unknown): string {
  return CommandError.is(error) ? mcpCodedErrorText(t, error) : mcpErrorText(error);
}
