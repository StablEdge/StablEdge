import { useEffect, useState } from "react";
import type {
  McpServerDetail,
  McpServerSummary,
  McpToolView,
} from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { FOLLOW_UP_PHASE, NEEDS_TRUST_STATUSES, type FollowUpPhase } from "../constantsAllow";
import { mcpApi, mcpErrorText } from "../mcpApi";
import { trustAndEnable } from "../mcpTrust";
import { useMcpServers } from "../useMcpServers";

export interface InstallFollowUpState {
  server: McpServerSummary | null;
  /** null：不用跟进（没找到服务器，或打开历史时它早已信任过）。 */
  phase: FollowUpPhase | null;
  detail: McpServerDetail | null;
  tools: McpToolView[] | null;
  error: string | null;
  busy: boolean;
  trust: () => Promise<void>;
  dismiss: () => void;
  /** 工具列表变了（B2 保存规则后）重读一次。 */
  setTools: (tools: McpToolView[]) => void;
}

/** 同名服务器（项目级与账号级）可能不止一个：优先还没信任的那个，就是刚写入的。 */
export function pickInstalledServer(
  servers: readonly McpServerSummary[],
  name: string,
): McpServerSummary | null {
  const same = servers.filter((server) => server.name === name);
  return same.find((server) => NEEDS_TRUST_STATUSES.has(server.status)) ?? same[0] ?? null;
}

/**
 * 安装卡批准后的跟进（设计稿 ② / ③）：服务器写入后还没信任就给「信任并启用」；信任成功马上
 * 启动一次拉工具列表。服务器列表跟随宿主事件刷新，所以批准后写入稍晚也能接上。
 */
export function useInstallFollowUp(serverName: string): InstallFollowUpState {
  const { servers } = useMcpServers();
  const server = pickInstalledServer(servers, serverName);
  const serverId = server?.id ?? null;
  const needsTrust = !!server && NEEDS_TRUST_STATUSES.has(server.status);
  const [chosen, setChosen] = useState<FollowUpPhase | null>(null);
  const [detail, setDetail] = useState<McpServerDetail | null>(null);
  const [tools, setTools] = useState<McpToolView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const phase = chosen ?? (needsTrust ? FOLLOW_UP_PHASE.TRUST : null);

  useEffect(() => {
    if (phase !== FOLLOW_UP_PHASE.TRUST || !serverId) return;
    let cancelled = false;
    void (async () => {
      try {
        const value = await mcpApi.getServer(serverId);
        if (!cancelled) setDetail(value);
      } catch (e) {
        if (!cancelled) setError(mcpErrorText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, serverId]);

  const trust = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await trustAndEnable(detail);
    } catch (e) {
      logger.error("[mcp] trust from install card failed:", e);
      setError(mcpErrorText(e));
      setBusy(false);
      return;
    }
    setChosen(FOLLOW_UP_PHASE.FETCHING);
    try {
      setTools(await mcpApi.listTools(detail.record.id, true));
      setChosen(FOLLOW_UP_PHASE.READY);
    } catch (e) {
      // 停在「正在获取」这一步，显示原因和去日志看的入口；信任已经生效，不回退。
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return {
    server,
    phase,
    detail,
    tools,
    error,
    busy,
    trust,
    dismiss: () => setChosen(FOLLOW_UP_PHASE.DISMISSED),
    setTools,
  };
}
