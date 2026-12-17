/**
 * 总览页的取数：进页读一次，任务同步或接单设置变了（宿主广播）再读，代码托管账号列表变了
 * （向导里加了账号，宿主不广播，看前端的账号仓库）也再读；页面里做完操作后手动 `reload`。
 *
 * 状态留在页面里，不建全局仓库：总览是别处数据的只读汇总，页面关了就不需要了；主壳随账号作用域
 * 整体重建，不会把上一个账号的结果带过来。请求返回时账号已经换了、或者有更新的一次请求在后面，
 * 结果直接丢弃。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectHubOverview } from "../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useForgeStore } from "../git-actions/forgeStore";
import { loadConnectHubOverview } from "./connectHubApi";

export interface ConnectHubOverviewState {
  overview: ConnectHubOverview | null;
  /** 读取失败且手上没有可显示的旧结果。 */
  failed: boolean;
  reload: () => Promise<void>;
}

export function useConnectHubOverview(): ConnectHubOverviewState {
  const [overview, setOverview] = useState<ConnectHubOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    const generation = currentAccountScopeGeneration();
    const current = () =>
      mounted.current && request === latest.current && isCurrentAccountScopeGeneration(generation);
    try {
      const next = await loadConnectHubOverview();
      if (!current()) return;
      setOverview(next);
      setFailed(false);
    } catch (error) {
      if (!current()) return;
      logger.warn("[connect-hub] overview failed", error);
      // 已有结果时保留着：一次刷新失败不该把整页换成报错。
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const offSync = listenHostEvent(EVENT.HOST.ISSUE_SYNC_CHANGED, () => void reload());
    const offIntake = listenHostEvent(EVENT.HOST.ISSUE_INTAKE_CHANGED, () => void reload());
    const offAccounts = useForgeStore.subscribe((state, previous) => {
      if (state.accounts !== previous.accounts) void reload();
    });
    return () => {
      mounted.current = false;
      offAccounts();
      void offSync.then((unlisten) => unlisten());
      void offIntake.then((unlisten) => unlisten());
    };
  }, [reload]);

  return { overview, failed: failed && overview === null, reload };
}
