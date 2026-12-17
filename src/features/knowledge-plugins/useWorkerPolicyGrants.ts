import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginWorkerPolicyGrant } from "../../generated/commands";
import { logger } from "../../platform/log";
import {
  grantWorkerPolicy,
  listWorkerPolicyGrants,
  type WorkerExecutionPolicy,
} from "../../platform/pluginWorkers";
import { WORKER_ISOLATION_DEV_UNRESTRICTED } from "../plugin-workspace/workerPolicy";
import { pluginErrorMessage } from "./pluginError";
import { permissionFailureContext } from "./pluginPanelShared";

/** 声明了「可以操作这台电脑」（isolation = dev_unrestricted）的 Worker id。 */
export function localAccessWorkerIds(plugin: Pick<KnowledgePlugin, "workers">): string[] {
  return plugin.workers
    .filter((worker) => worker.isolation === WORKER_ISOLATION_DEV_UNRESTRICTED)
    .map((worker) => worker.id);
}

export function hasWorkerGrant(
  grants: readonly PluginWorkerPolicyGrant[],
  workerId: string,
  policy: WorkerExecutionPolicy,
): boolean {
  return grants.some((grant) => grant.worker_id === workerId && grant.policy === policy);
}

export interface WorkerPolicyGrantsState {
  grants: PluginWorkerPolicyGrant[];
  loadFailed: boolean;
  busy: boolean;
  error: string | null;
  /** 对多个 Worker 一起授予或撤销同一策略；界面上合成一条，授权时一起授。 */
  apply: (
    workerIds: readonly string[],
    policy: WorkerExecutionPolicy,
    granted: boolean,
  ) => Promise<boolean>;
}

/** 插件详情里读写 Worker 执行策略授权；没有 Worker 的插件不发请求。 */
export function useWorkerPolicyGrants(plugin: KnowledgePlugin): WorkerPolicyGrantsState {
  const { t } = useTranslation("kb");
  const [grants, setGrants] = useState<PluginWorkerPolicyGrant[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasWorkers = plugin.workers.length > 0;

  const refresh = useCallback(async () => {
    if (!hasWorkers) return;
    try {
      setGrants(await listWorkerPolicyGrants(plugin.pluginId));
      setLoadFailed(false);
    } catch (reason) {
      setLoadFailed(true);
      logger.error("plugin worker policy list failed", {
        pluginId: plugin.pluginId,
        ...permissionFailureContext(reason),
      });
    }
  }, [hasWorkers, plugin.pluginId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const apply = useCallback(
    async (workerIds: readonly string[], policy: WorkerExecutionPolicy, granted: boolean) => {
      setBusy(true);
      setError(null);
      let ok = true;
      for (const workerId of workerIds) {
        try {
          await grantWorkerPolicy(plugin.pluginId, workerId, policy, granted);
        } catch (reason) {
          ok = false;
          setError(pluginErrorMessage(reason, t));
          logger.error("plugin worker policy update failed", {
            pluginId: plugin.pluginId,
            workerId,
            policy,
            ...permissionFailureContext(reason),
          });
          break;
        }
      }
      await refresh();
      setBusy(false);
      return ok;
    },
    [plugin.pluginId, refresh, t],
  );

  return { grants, loadFailed, busy, error, apply };
}
