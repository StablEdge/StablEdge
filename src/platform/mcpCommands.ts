/**
 * 本地 MCP 设置页（能力中心 › MCP）的命令 args / result 契约。
 *
 * 与 `subagentBranchCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface McpCommandContracts {
  // ---- 服务器 ----
  mcp_list_servers: { result: R<"mcpListServers"> };
  mcp_get_server: { args: { serverId: P<"mcpGetServer">[0] }; result: R<"mcpGetServer"> };
  mcp_upsert_server: {
    args: {
      serverId: P<"mcpUpsertServer">[0];
      draft: P<"mcpUpsertServer">[1];
      scopeToken: P<"mcpUpsertServer">[2];
    };
    result: R<"mcpUpsertServer">;
  };
  mcp_delete_server: {
    args: { serverId: P<"mcpDeleteServer">[0]; scopeToken: P<"mcpDeleteServer">[1] };
    result: R<"mcpDeleteServer">;
  };
  mcp_set_enabled: {
    args: {
      serverId: P<"mcpSetEnabled">[0];
      enabled: P<"mcpSetEnabled">[1];
      scopeToken: P<"mcpSetEnabled">[2];
    };
    result: R<"mcpSetEnabled">;
  };

  // ---- 导入 ----
  mcp_preview_import: {
    args: { text: P<"mcpPreviewImport">[0]; scopeToken: P<"mcpPreviewImport">[1] };
    result: R<"mcpPreviewImport">;
  };
  mcp_commit_import: {
    args: {
      text: P<"mcpCommitImport">[0];
      names: P<"mcpCommitImport">[1];
      scopeToken: P<"mcpCommitImport">[2];
    };
    result: R<"mcpCommitImport">;
  };

  // ---- 信任 / 连接 ----
  mcp_trust_server: {
    args: {
      serverId: P<"mcpTrustServer">[0];
      expectedFingerprint: P<"mcpTrustServer">[1];
      scopeToken: P<"mcpTrustServer">[2];
    };
    result: R<"mcpTrustServer">;
  };
  mcp_revoke_trust: {
    args: { serverId: P<"mcpRevokeTrust">[0]; scopeToken: P<"mcpRevokeTrust">[1] };
    result: R<"mcpRevokeTrust">;
  };
  mcp_test_connection: {
    args: { serverId: P<"mcpTestConnection">[0]; scopeToken: P<"mcpTestConnection">[1] };
    result: R<"mcpTestConnection">;
  };
  mcp_restart: {
    args: { serverId: P<"mcpRestart">[0]; scopeToken: P<"mcpRestart">[1] };
    result: R<"mcpRestart">;
  };
  mcp_stop: {
    args: { serverId: P<"mcpStop">[0]; scopeToken: P<"mcpStop">[1] };
    result: R<"mcpStop">;
  };

  // ---- 工具 ----
  mcp_list_tools: {
    args: { serverId: P<"mcpListTools">[0]; refresh: P<"mcpListTools">[1] };
    result: R<"mcpListTools">;
  };
  mcp_set_tool_enabled: {
    args: {
      serverId: P<"mcpSetToolEnabled">[0];
      tool: P<"mcpSetToolEnabled">[1];
      enabled: P<"mcpSetToolEnabled">[2];
      scopeToken: P<"mcpSetToolEnabled">[3];
    };
    result: R<"mcpSetToolEnabled">;
  };
  mcp_accept_tool_changes: {
    args: {
      serverId: P<"mcpAcceptToolChanges">[0];
      tools: P<"mcpAcceptToolChanges">[1];
      scopeToken: P<"mcpAcceptToolChanges">[2];
    };
    result: R<"mcpAcceptToolChanges">;
  };
  mcp_allow_tools: {
    args: {
      serverId: P<"mcpAllowTools">[0];
      tools: P<"mcpAllowTools">[1];
      scopeToken: P<"mcpAllowTools">[2];
    };
    result: R<"mcpAllowTools">;
  };

  // ---- 审批规则 ----
  mcp_list_rules: { result: R<"mcpListRules"> };
  mcp_delete_rule: {
    args: { ruleId: P<"mcpDeleteRule">[0]; scopeToken: P<"mcpDeleteRule">[1] };
    result: R<"mcpDeleteRule">;
  };
  mcp_reset_choices: {
    args: { scopeToken: P<"mcpResetChoices">[0] };
    result: R<"mcpResetChoices">;
  };

  // ---- 密钥（只回状态，不回明文） ----
  mcp_set_secret: {
    args: {
      serverId: P<"mcpSetSecret">[0];
      key: P<"mcpSetSecret">[1];
      value: P<"mcpSetSecret">[2];
      scopeToken: P<"mcpSetSecret">[3];
    };
    result: R<"mcpSetSecret">;
  };
  mcp_delete_secret: {
    args: {
      serverId: P<"mcpDeleteSecret">[0];
      key: P<"mcpDeleteSecret">[1];
      scopeToken: P<"mcpDeleteSecret">[2];
    };
    result: R<"mcpDeleteSecret">;
  };
  mcp_save_credentials: {
    args: {
      serverId: P<"mcpSaveCredentials">[0];
      rows: P<"mcpSaveCredentials">[1];
      removed: P<"mcpSaveCredentials">[2];
      scopeToken: P<"mcpSaveCredentials">[3];
    };
    result: R<"mcpSaveCredentials">;
  };
  mcp_secret_status: {
    args: { serverId: P<"mcpSecretStatus">[0] };
    result: R<"mcpSecretStatus">;
  };

  // ---- 远程 OAuth（只回登录状态，不回令牌） ----
  mcp_oauth_login: {
    args: { serverId: P<"mcpOauthLogin">[0]; scopeToken: P<"mcpOauthLogin">[1] };
    result: R<"mcpOauthLogin">;
  };
  mcp_oauth_logout: {
    args: { serverId: P<"mcpOauthLogout">[0]; scopeToken: P<"mcpOauthLogout">[1] };
    result: R<"mcpOauthLogout">;
  };
  mcp_oauth_status: {
    args: { serverId: P<"mcpOauthStatus">[0] };
    result: R<"mcpOauthStatus">;
  };

  // ---- 日志 / 诊断 ----
  mcp_get_logs: { args: { serverId: P<"mcpGetLogs">[0] }; result: R<"mcpGetLogs"> };
  mcp_export_diagnostics: {
    args: { serverId: P<"mcpExportDiagnostics">[0] };
    result: R<"mcpExportDiagnostics">;
  };
}
