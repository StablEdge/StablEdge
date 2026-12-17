import { useEffect, useState } from "react";
import { logger } from "../../platform/log";
import { listWorkerPermissionGrants, type WorkerPluginRecord } from "../../platform/pluginWorkers";
import { workerPermissionKey } from "./workerKeys";

const NONE: ReadonlySet<string> = new Set();

/**
 * Q-169：7c 之前授予、现在不生效、需要用户重新确认的 Worker 权限（`agent.context` /
 * `agent.events`），键见 {@link workerPermissionKey}。随 `plugins` 刷新重读：Worker 页每次授予 /
 * 撤销后都会刷新插件列表。读不到时不标记，放行与否只由宿主判定。
 */
export function useWorkerPermissionReconfirm(plugins: WorkerPluginRecord[]): ReadonlySet<string> {
  const [keys, setKeys] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    if (plugins.length === 0) {
      setKeys(NONE);
      return;
    }
    let cancelled = false;
    listWorkerPermissionGrants()
      .then((grants) => {
        if (cancelled) return;
        const stale = grants.filter((grant) => grant.needs_reconfirm);
        setKeys(
          new Set(
            stale.map((grant) =>
              workerPermissionKey(grant.plugin_id, grant.worker_id, grant.permission),
            ),
          ),
        );
      })
      .catch((reason) => logger.warn("[plugin-workers] list permission grants failed", reason));
    return () => {
      cancelled = true;
    };
  }, [plugins]);
  return keys;
}
