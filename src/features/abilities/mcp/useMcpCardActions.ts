import { useCallback, useState } from "react";
import type { McpServerSummary } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  DETAIL_TAB_LOGS,
  DETAIL_TAB_OVERVIEW,
  MCP_CARD_MENU,
  type McpDetailTab,
} from "./constants";
import { mcpApi, mcpErrorText } from "./mcpApi";
import type { McpCardMenuAction } from "./McpServerCard";

export interface McpDetailTarget {
  id: string;
  tab: McpDetailTab;
}

export interface McpCardActions {
  busyId: string | null;
  actionError: string | null;
  detail: McpDetailTarget | null;
  openDetail: (serverId: string, tab?: McpDetailTab) => void;
  closeDetail: () => void;
  trustId: string | null;
  requestTrust: (serverId: string) => void;
  closeTrust: () => void;
  toggle: (serverId: string, next: boolean) => Promise<void>;
  runMenu: (server: McpServerSummary, action: McpCardMenuAction) => void;
  deleteTarget: McpServerSummary | null;
  deleting: boolean;
  cancelDelete: () => void;
  confirmDelete: () => Promise<void>;
}

/**
 * MCP 卡片上的动作：开关（未信任先走确认卡）、更多菜单（编辑 / 重启 / 日志 / 删除）。
 * `onEnabled`：开关直接启用成功后回调（能力页用来后台预热，见 `useMcpWarmUp`）。
 */
export function useMcpCardActions(
  reload: () => Promise<void>,
  onEnabled?: (serverId: string) => void,
): McpCardActions {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detail, setDetail] = useState<McpDetailTarget | null>(null);
  const [trustId, setTrustId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<McpServerSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const openDetail = useCallback((serverId: string, tab: McpDetailTab = DETAIL_TAB_OVERVIEW) => {
    setDetail({ id: serverId, tab });
  }, []);

  /** 跑一个服务器动作：期间 busy，成功后重读列表，失败写进 actionError。 */
  const runBusy = async (serverId: string, label: string, action: () => Promise<boolean>) => {
    setBusyId(serverId);
    setActionError(null);
    try {
      if (await action()) await reload();
    } catch (e) {
      logger.error(`[mcp] ${label} failed:`, e);
      setActionError(mcpErrorText(e));
    } finally {
      setBusyId(null);
    }
  };

  const toggle = (serverId: string, next: boolean) =>
    runBusy(serverId, "toggle", async () => {
      if (!next) {
        await mcpApi.setEnabled(serverId, false);
        return true;
      }
      // 没信任过或启动配置变了（指纹不符）都要先过确认卡，不能直接打开。
      const info = await mcpApi.getServer(serverId);
      const trusted =
        info.trustedFingerprint !== null && info.trustedFingerprint === info.trustCard.fingerprint;
      if (!trusted) {
        setTrustId(serverId);
        return false;
      }
      await mcpApi.setEnabled(serverId, true);
      onEnabled?.(serverId);
      return true;
    });

  const runMenu = (server: McpServerSummary, action: McpCardMenuAction) => {
    if (action === MCP_CARD_MENU.EDIT) openDetail(server.id, DETAIL_TAB_OVERVIEW);
    else if (action === MCP_CARD_MENU.LOGS) openDetail(server.id, DETAIL_TAB_LOGS);
    else if (action === MCP_CARD_MENU.DELETE) setDeleteTarget(server);
    else {
      void runBusy(server.id, "restart", async () => {
        await mcpApi.restart(server.id);
        return true;
      });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    await runBusy(target.id, "delete", async () => {
      await mcpApi.deleteServer(target.id);
      setDetail((current) => (current?.id === target.id ? null : current));
      return true;
    });
    setDeleting(false);
    setDeleteTarget(null);
  };

  return {
    busyId,
    actionError,
    detail,
    openDetail,
    closeDetail: () => setDetail(null),
    trustId,
    requestTrust: setTrustId,
    closeTrust: () => setTrustId(null),
    toggle,
    runMenu,
    deleteTarget,
    deleting,
    cancelDelete: () => setDeleteTarget(null),
    confirmDelete,
  };
}
