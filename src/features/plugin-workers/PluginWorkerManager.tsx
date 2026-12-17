import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { PackagePlus, RefreshCw, ToggleLeft, ToggleRight } from "../../shared/ui/icons";
import { RingSpinner } from "../../shared/ui/RingSpinner";
import { ACTION_BTN_CLASS } from "../../components/Skills/SkillCatalogCard";
import { pickFilePath } from "../../platform/dialog";
import { logger } from "../../platform/log";
import {
  grantWorkerPolicy,
  grantWorkerPermission,
  installGlobalWorker,
  listGlobalWorkers,
  listWorkerAudits,
  listWorkerPluginRecords,
  listPluginWorkerRuntime,
  previewGlobalWorker,
  setGlobalWorkerEnabled,
  uninstallGlobalWorker,
  type GlobalWorkerServiceRecord,
  type WorkerAuditRecord,
  type WorkerPluginRecord,
  type WorkerRuntimeRecord,
} from "../../platform/pluginWorkers";
import {
  PluginWorkerDialogs,
  type PendingPermission,
  type PendingPolicy,
  type PendingWorkerInstall,
} from "./PluginWorkerDialogs";
import { EmptyState, StatusBadge } from "./PluginWorkerUi";
import { WorkerAuditSection, listStudioPreviewConfirmations } from "./WorkerAuditSection";
import { WorkerBindingList } from "./WorkerBindingList";
import { serviceKey } from "./workerKeys";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";

export function PluginWorkerManager() {
  const { t } = useTranslation("workspace");
  const [services, setServices] = useState<GlobalWorkerServiceRecord[]>([]);
  const [plugins, setPlugins] = useState<WorkerPluginRecord[]>([]);
  const [audits, setAudits] = useState<WorkerAuditRecord[]>([]);
  const [confirmations, setConfirmations] = useState<WorkerAuditRecord[]>([]);
  const [runtime, setRuntime] = useState<WorkerRuntimeRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installPreview, setInstallPreview] = useState<PendingWorkerInstall | null>(null);
  const [publisherKey, setPublisherKey] = useState("");
  const [developerMode, setDeveloperMode] = useState(false);
  const [pendingPolicy, setPendingPolicy] = useState<PendingPolicy | null>(null);
  const [pendingPermission, setPendingPermission] = useState<PendingPermission | null>(null);
  // 卸载不可逆，必须先过危险确认对话框，不能点击即删。
  const [pendingUninstall, setPendingUninstall] = useState<
    GlobalWorkerServiceRecord["manifest"] | null
  >(null);

  const refresh = useCallback(async () => {
    try {
      const [nextServices, nextPlugins, nextAudits, nextRuntime, nextConfirmations] =
        await Promise.all([
          listGlobalWorkers(),
          listWorkerPluginRecords(),
          listWorkerAudits(null, 50),
          listPluginWorkerRuntime(),
          listStudioPreviewConfirmations(),
        ]);
      setServices(nextServices);
      setPlugins(nextPlugins.filter((record) => (record.manifest.workers?.length ?? 0) > 0));
      setAudits(nextAudits);
      setRuntime(nextRuntime);
      setConfirmations(nextConfirmations);
      setError(null);
    } catch (reason) {
      logger.error("[plugin-workers] refresh failed", reason);
      setError(t("pluginWorkers.error.refresh"));
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (key: string, operation: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      logger.error("[plugin-workers] operation failed", reason);
      setError(reason instanceof Error ? reason.message : t("pluginWorkers.error.operation"));
    } finally {
      setBusy(null);
    }
  };

  const pickWorkerPackage = async () => {
    const packagePath = await pickFilePath({
      title: t("pluginWorkers.install.pick"),
      filters: [{ name: "StablEdge Worker", extensions: ["zip", "seworker"] }],
    });
    if (!packagePath) return;
    await run("preview", async () => {
      const manifest = await previewGlobalWorker(packagePath);
      setPublisherKey("");
      setDeveloperMode(false);
      setInstallPreview({ packagePath, manifest });
    });
  };

  const confirmInstall = async () => {
    if (!installPreview) return;
    await run("install", async () => {
      await installGlobalWorker(
        installPreview.packagePath,
        publisherKey.trim() || null,
        developerMode,
      );
      setInstallPreview(null);
      await refresh();
    });
  };

  const toggleService = async ({ manifest: service, status }: GlobalWorkerServiceRecord) => {
    const key = serviceKey(service);
    const nextEnabled = status !== "enabled";
    await run(`toggle:${key}`, async () => {
      await setGlobalWorkerEnabled(service.service_id, service.version, nextEnabled);
      await refresh();
    });
  };

  const applyPolicy = async (pending: PendingPolicy, granted: boolean) => {
    const key = `policy:${pending.pluginId}:${pending.workerId}:${pending.policy}`;
    await run(key, async () => {
      await grantWorkerPolicy(pending.pluginId, pending.workerId, pending.policy, granted);
      setPendingPolicy(null);
      await refresh();
    });
  };

  const applyPermission = async (pending: PendingPermission, granted: boolean) => {
    const key = `permission:${pending.pluginId}:${pending.workerId}:${pending.permission}`;
    await run(key, async () => {
      await grantWorkerPermission(
        pending.pluginId,
        pending.workerId,
        pending.permission,
        pending.scope,
        granted,
      );
      setPendingPermission(null);
      await refresh();
    });
  };

  const installedServiceIds = useMemo(
    () => new Set(services.map((service) => service.manifest.service_id)),
    [services],
  );

  return (
    <section
      aria-labelledby="plugin-worker-manager-title"
      className="space-y-4 rounded-chat-block bg-chat-block p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="plugin-worker-manager-title" className="text-body font-medium text-fg-secondary">
            {t("pluginWorkers.title")}
          </h2>
          <p className="text-caption text-fg-muted">{t("pluginWorkers.subtitle")}</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className={ACTION_BTN_CLASS}
            onClick={() => void refresh()}
            disabled={busy !== null}
            aria-label={t("pluginWorkers.refresh")}
          >
            <RefreshCw size={14} />
            {t("pluginWorkers.refresh")}
          </button>
          <button
            type="button"
            className={ACTION_BTN_CLASS}
            onClick={() => void pickWorkerPackage()}
            disabled={busy !== null}
          >
            {busy === "preview" ? <RingSpinner size={14} /> : <PackagePlus size={14} />}
            {t("pluginWorkers.install.action")}
          </button>
        </div>
      </div>

      {error && (
        <InlineAlert tone="danger" role="alert" className="rounded-xl">
          {error}
        </InlineAlert>
      )}

      <div className="space-y-2">
        <h3 className="text-caption font-medium text-fg-secondary">
          {t("pluginWorkers.services.title")}
        </h3>
        {services.length === 0 ? (
          <EmptyState text={t("pluginWorkers.services.empty")} />
        ) : (
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
            {services.map((record) => {
              const service = record.manifest;
              const key = serviceKey(service);
              const isEnabled = record.status === "enabled";
              return (
                <article key={key} className="rounded-chat-control bg-chat-inset p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-medium text-fg">{service.name}</div>
                      <div className="text-micro text-fg-muted">
                        {service.service_id} · v{service.version} · API {service.api_version}
                      </div>
                    </div>
                    <StatusBadge enabled={isEnabled} t={t} />
                  </div>
                  <dl className="mt-3 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-caption">
                    <dt className="text-fg-muted">{t("pluginWorkers.publisher")}</dt>
                    <dd className="break-all text-fg">
                      {service.publisher} · {service.publisher_key_id}
                    </dd>
                    <dt className="text-fg-muted">{t("pluginWorkers.permissions")}</dt>
                    <dd className="text-fg">
                      {(service.permissions ?? []).join(", ") || t("pluginWorkers.none")}
                    </dd>
                    <dt className="text-fg-muted">{t("pluginWorkers.methods")}</dt>
                    <dd className="break-words text-fg">{(service.methods ?? []).join(", ")}</dd>
                    <dt className="text-fg-muted">{t("pluginWorkers.resources")}</dt>
                    <dd className="text-fg">
                      {service.resource_limits.memory_mb} MB · {service.resource_limits.cpu_percent}
                      % CPU · {service.resource_limits.max_concurrency}×
                    </dd>
                  </dl>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      onClick={() => void toggleService(record)}
                      disabled={busy !== null}
                      aria-pressed={isEnabled}
                    >
                      {busy === `toggle:${key}` ? (
                        <RingSpinner size={14} />
                      ) : isEnabled ? (
                        <ToggleRight size={14} />
                      ) : (
                        <ToggleLeft size={14} />
                      )}
                      {isEnabled ? t("pluginWorkers.disable") : t("pluginWorkers.enable")}
                    </button>
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      disabled={busy !== null || isEnabled}
                      onClick={() => setPendingUninstall(service)}
                    >
                      {t("pluginWorkers.uninstall")}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-caption font-medium text-fg-secondary">
          {t("pluginWorkers.bindings.title")}
        </h3>
        <WorkerBindingList
          plugins={plugins}
          runtime={runtime}
          installedServiceIds={installedServiceIds}
          busy={busy}
          onPermissionGrant={setPendingPermission}
          onPermissionRevoke={(pending) => void applyPermission(pending, false)}
          onPolicyGrant={(pending) => {
            // 任何放宽沙箱的策略都必须先过确认弹窗。
            if (pending.policy !== "sandbox") setPendingPolicy(pending);
            else void applyPolicy(pending, true);
          }}
          onPolicyRevoke={(pending) => void applyPolicy(pending, false)}
        />
      </div>

      <WorkerAuditSection audits={audits} confirmations={confirmations} />

      <PluginWorkerDialogs
        install={installPreview}
        publisherKey={publisherKey}
        developerMode={developerMode}
        policy={pendingPolicy}
        permission={pendingPermission}
        busy={busy}
        setInstall={setInstallPreview}
        setPublisherKey={setPublisherKey}
        setDeveloperMode={setDeveloperMode}
        setPolicy={setPendingPolicy}
        setPermission={setPendingPermission}
        confirmInstall={() => void confirmInstall()}
        confirmPolicy={(value) => void applyPolicy(value, true)}
        confirmPermission={(value) => void applyPermission(value, true)}
      />

      {pendingUninstall && (
        <PreviewConfirmDialog
          title={t("pluginWorkers.uninstallConfirm.title")}
          description={t("pluginWorkers.uninstallConfirm.description", {
            name: pendingUninstall.service_id,
          })}
          cancelLabel={t("pluginWorkers.cancel")}
          confirmLabel={t("pluginWorkers.uninstall")}
          danger
          confirming={busy === `uninstall:${serviceKey(pendingUninstall)}`}
          onCancel={() => setPendingUninstall(null)}
          onConfirm={() => {
            const target = pendingUninstall;
            void run(`uninstall:${serviceKey(target)}`, async () => {
              await uninstallGlobalWorker(target.service_id, target.version);
              await refresh();
              setPendingUninstall(null);
            });
          }}
        >
          <p className="break-all text-caption text-fg-muted">
            {pendingUninstall.service_id} · v{pendingUninstall.version}
          </p>
        </PreviewConfirmDialog>
      )}
    </section>
  );
}
