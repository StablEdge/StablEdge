import { AlertTriangle, CheckCircle2, ShieldCheck } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { resolvePluginDisplayName } from "../../entities/knowledge-plugin/i18n";
import { formatPluginPermissionLabel } from "../../entities/knowledge-plugin/permissionLabels";
import type {
  WorkerExecutionPolicy,
  WorkerPluginRecord,
  WorkerRuntimeRecord,
} from "../../platform/pluginWorkers";
import type { PendingPermission, PendingPolicy } from "./PluginWorkerDialogs";
import { EmptyState } from "./PluginWorkerUi";
import { useWorkerPermissionReconfirm } from "./useWorkerPermissionReconfirm";
import { workerPermissionKey } from "./workerKeys";

const POLICIES: WorkerExecutionPolicy[] = ["sandbox", "trusted", "unrestricted"];

/**
 * 插件 ↔ worker 绑定面：依赖服务是否齐备、已声明权限、执行策略。
 * 授予/撤销只上抛意图，是否需要二次确认由调用方决定。
 */
export function WorkerBindingList({
  plugins,
  runtime,
  installedServiceIds,
  busy,
  onPermissionGrant,
  onPermissionRevoke,
  onPolicyGrant,
  onPolicyRevoke,
}: {
  plugins: WorkerPluginRecord[];
  runtime: WorkerRuntimeRecord[];
  installedServiceIds: Set<string>;
  busy: string | null;
  onPermissionGrant: (pending: PendingPermission) => void;
  onPermissionRevoke: (pending: PendingPermission) => void;
  onPolicyGrant: (pending: PendingPolicy) => void;
  onPolicyRevoke: (pending: PendingPolicy) => void;
}) {
  const { t } = useTranslation("workspace");
  // 权限可读名在 kb 命名空间，与能力中心共用同一套宿主词汇表。
  const { t: tKb, i18n } = useTranslation("kb");
  const reconfirm = useWorkerPermissionReconfirm(plugins);

  if (plugins.length === 0) return <EmptyState text={t("pluginWorkers.bindings.empty")} />;

  return (
    <>
      {plugins.map((plugin) => (
        <article
          key={`${plugin.plugin_id}@${plugin.version}`}
          className="rounded-xl border border-line bg-surface-elevated p-4"
        >
          <div className="font-medium text-fg">
            {resolvePluginDisplayName(plugin.manifest, i18n.language)}{" "}
            <span className="text-caption text-fg-muted">v{plugin.version}</span>
          </div>
          {(plugin.manifest.workers ?? []).map((worker) => {
            const requirements = (plugin.manifest.required_services ?? []).filter(
              (item) => item.worker === worker.id,
            );
            const permissions = (plugin.manifest.requested_permissions ?? []).filter(
              (item) => item.worker === worker.id,
            );
            const runtimeState = runtime.find(
              (item) => item.plugin_id === plugin.plugin_id && item.worker_id === worker.id,
            );
            return (
              <div key={worker.id} className="mt-3 rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-caption text-fg">{worker.id}</span>
                    <span className="ml-2 text-micro text-fg-muted">
                      {worker.isolation} · {worker.activation}
                      {runtimeState ? ` · ${runtimeState.state}` : ""}
                    </span>
                  </div>
                  <span className="text-micro text-fg-muted">{plugin.status}</span>
                </div>
                <div className="mt-2 text-caption text-fg-muted">
                  {t("pluginWorkers.dependencies")}:{" "}
                  {requirements.length === 0
                    ? t("pluginWorkers.none")
                    : requirements.map((requirement) => {
                        const available = installedServiceIds.has(requirement.service_id);
                        return (
                          <span
                            key={`${worker.id}:${requirement.service_id}`}
                            className={`mr-2 inline-flex items-center gap-1 ${
                              available ? "text-success" : "text-warning"
                            }`}
                          >
                            {available ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                            {requirement.service_id} {requirement.version}
                          </span>
                        );
                      })}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-fg-muted">
                  <span>{t("pluginWorkers.permissions")}:</span>
                  {permissions.length ? (
                    permissions.map((item) => {
                      const pending: PendingPermission = {
                        pluginId: plugin.plugin_id,
                        workerId: worker.id,
                        permission: item.permission,
                        scope: item.scope,
                      };
                      return (
                        <span
                          key={item.permission}
                          className="inline-flex overflow-hidden rounded-lg border border-line"
                        >
                          <button
                            type="button"
                            className="px-2 py-1 text-fg hover:bg-surface-hover"
                            disabled={busy !== null}
                            onClick={() => onPermissionGrant(pending)}
                            title={item.permission}
                          >
                            {formatPluginPermissionLabel(item.permission, tKb)}
                            {reconfirm.has(
                              workerPermissionKey(plugin.plugin_id, worker.id, item.permission),
                            ) && (
                              <span
                                className="ml-1.5 inline-flex items-center gap-0.5 text-warning"
                                title={t("pluginWorkers.permission.needsReconfirmHint")}
                              >
                                <AlertTriangle size={12} />
                                {t("pluginWorkers.permission.needsReconfirm")}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="border-l border-line px-2 py-1 hover:bg-danger/10 hover:text-danger"
                            disabled={busy !== null}
                            onClick={() => onPermissionRevoke(pending)}
                          >
                            {t("pluginWorkers.disable")}
                          </button>
                        </span>
                      );
                    })
                  ) : (
                    <span>{t("pluginWorkers.none")}</span>
                  )}
                </div>
                <div
                  className="mt-3 flex flex-wrap gap-2"
                  aria-label={t("pluginWorkers.policy.title")}
                >
                  {POLICIES.map((policy) => {
                    const pending: PendingPolicy = {
                      pluginId: plugin.plugin_id,
                      workerId: worker.id,
                      policy,
                    };
                    return (
                      <span
                        key={policy}
                        className="inline-flex overflow-hidden rounded-lg border border-line"
                      >
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-caption text-fg hover:bg-surface-hover disabled:opacity-50"
                          disabled={busy !== null}
                          onClick={() => onPolicyGrant(pending)}
                        >
                          <ShieldCheck size={14} />
                          {t(`pluginWorkers.policy.${policy}`)}
                        </button>
                        <button
                          type="button"
                          className="border-l border-line px-2 py-1.5 text-micro text-fg-muted hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                          disabled={busy !== null}
                          onClick={() => onPolicyRevoke(pending)}
                          aria-label={`${t("pluginWorkers.disable")} ${t(`pluginWorkers.policy.${policy}`)}`}
                        >
                          {t("pluginWorkers.disable")}
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </article>
      ))}
    </>
  );
}
