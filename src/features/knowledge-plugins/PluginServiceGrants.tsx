import { Loader2 } from "../../shared/ui/icons";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatPluginTimestamp, pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { logger } from "../../platform/log";
import {
  grantWorkerServicePolicy,
  listGlobalWorkers,
  listWorkerServicePolicyGrants,
  type PluginWorkerServicePolicyGrant,
} from "../../platform/pluginWorkers";
import {
  ServicePolicyGrantDialog,
  type PendingServicePolicy,
} from "../plugin-workers/ServicePolicyGrantDialog";
import { servicePolicyErrorMessage, unrestrictedServiceIds } from "../plugin-workers/servicePolicy";
import { pluginErrorMessage } from "./pluginError";
import { DetailCard, DetailNote, DetailRow, DetailSection } from "./pluginDetailUi";
import { CHIP_CLASS, DETAIL_ACTION_CLASS, permissionFailureContext } from "./pluginPanelShared";

const PAIR_ARROW = " → ";
const META_SEPARATOR = " · ";
/** 宿主 `granted_at` 是 Unix 毫秒，`formatPluginTimestamp` 收 Unix 秒。 */
const MS_PER_SECOND = 1000;

interface ServicePair {
  workerId: string;
  serviceId: string;
}

const pairKey = ({ workerId, serviceId }: ServicePair) => `${workerId}\u0000${serviceId}`;

/** `required_services[]` 里服务声明了本电脑模式的「Worker → 服务」，去重、保持声明顺序。 */
function unrestrictedPairs(plugin: KnowledgePlugin, unrestricted: Set<string>): ServicePair[] {
  const seen = new Set<string>();
  const pairs: ServicePair[] = [];
  for (const item of plugin.requiredServices ?? []) {
    const key = pairKey(item);
    if (!unrestricted.has(item.serviceId) || seen.has(key)) continue;
    seen.add(key);
    pairs.push({ workerId: item.workerId, serviceId: item.serviceId });
  }
  return pairs;
}

/**
 * 插件详情「可调用的本机服务」（Q-60；12-02 改版）：插件要调用的全局服务里能操作这台电脑的，
 * 每个一行：服务名 + 是否已允许 + 允许 / 撤销。已授权但插件不再需要的服务单独列出，可撤销。
 * 授权仍按「Worker → 服务」成对生效；Worker 是内部名称，只放在行的 title 提示里。
 */
export function PluginServiceGrants({
  plugin,
  disabled,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation("kb");
  const hasRequired = (plugin.requiredServices ?? []).length > 0;
  const [unrestricted, setUnrestricted] = useState<Set<string>>(() => new Set());
  const [serviceNames, setServiceNames] = useState<Map<string, string>>(() => new Map());
  const [grants, setGrants] = useState<PluginWorkerServicePolicyGrant[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingServicePolicy | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!hasRequired) return;
    try {
      const [services, granted] = await Promise.all([
        listGlobalWorkers(),
        listWorkerServicePolicyGrants(plugin.pluginId),
      ]);
      setUnrestricted(unrestrictedServiceIds(services));
      setServiceNames(
        new Map(
          services.map((service) => [
            service.manifest.service_id,
            service.manifest.name?.trim() || service.manifest.service_id,
          ]),
        ),
      );
      setGrants(granted);
      setLoadFailed(false);
    } catch (error) {
      setLoadFailed(true);
      logger.error("plugin service policy list failed", {
        pluginId: plugin.pluginId,
        ...permissionFailureContext(error),
      });
    }
  }, [hasRequired, plugin.pluginId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const apply = async (pair: ServicePair, granted: boolean) => {
    setBusy(pairKey(pair));
    setActionError(null);
    try {
      await grantWorkerServicePolicy(plugin.pluginId, pair.workerId, pair.serviceId, granted);
      setPending(null);
      await refresh();
    } catch (error) {
      setPending(null);
      setActionError(servicePolicyErrorMessage(error, t) ?? pluginErrorMessage(error, t));
      logger.error("plugin service policy update failed", {
        pluginId: plugin.pluginId,
        workerId: pair.workerId,
        serviceId: pair.serviceId,
        granted,
        ...permissionFailureContext(error),
      });
    } finally {
      setBusy(null);
    }
  };

  const pairs = unrestrictedPairs(plugin, unrestricted);
  if (!hasRequired || (pairs.length === 0 && grants.length === 0 && !loadFailed)) return null;

  const isGranted = (pair: ServicePair) =>
    grants.some((item) => item.worker_id === pair.workerId && item.service_id === pair.serviceId);
  const locked = disabled || busy !== null || loadFailed;
  const grantedAt = (grant: PluginWorkerServicePolicyGrant) =>
    formatPluginTimestamp(grant.granted_at / MS_PER_SECOND, i18n.language);

  const serviceName = (serviceId: string) => serviceNames.get(serviceId) ?? serviceId;
  const pairTitle = (pair: ServicePair) => `${pair.workerId}${PAIR_ARROW}${pair.serviceId}`;
  const grantOf = (pair: ServicePair) =>
    grants.find((item) => item.worker_id === pair.workerId && item.service_id === pair.serviceId);
  /** 已授权、但插件现在不再需要（或服务不再声明本电脑模式）的，单独列出可撤销。 */
  const extraGrants = grants.filter(
    (grant) =>
      !pairs.some(
        (pair) => pair.workerId === grant.worker_id && pair.serviceId === grant.service_id,
      ),
  );
  const spinner = (pair: ServicePair) =>
    busy === pairKey(pair) && <Loader2 size={14} className="animate-spin text-fg-muted" />;

  return (
    <DetailSection title={t("plugins.servicePolicy.title")} testId="plugin-service-grants">
      <DetailCard>
        <DetailNote>{t("plugins.servicePolicy.hint")}</DetailNote>
        {pairs.map((pair) => {
          const grant = grantOf(pair);
          const active = isGranted(pair);
          const time = grant ? grantedAt(grant) : "";
          return (
            <div key={pairKey(pair)} data-testid="service-policy-row" title={pairTitle(pair)}>
              <DetailRow
                title={serviceName(pair.serviceId)}
                hint={[
                  t(active ? "plugins.servicePolicy.granted" : "plugins.servicePolicy.notGranted"),
                  time ? t("plugins.servicePolicy.grantedAt", { time }) : "",
                ]
                  .filter(Boolean)
                  .join(META_SEPARATOR)}
                trailing={
                  <>
                    {spinner(pair)}
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() =>
                        active
                          ? void apply(pair, false)
                          : setPending({
                              pluginId: plugin.pluginId,
                              pluginLabel: pluginDisplayName(plugin, i18n.language),
                              ...pair,
                            })
                      }
                      className={DETAIL_ACTION_CLASS}
                    >
                      {t(active ? "plugins.servicePolicy.revoke" : "plugins.servicePolicy.grant")}
                    </button>
                  </>
                }
              />
            </div>
          );
        })}
        {extraGrants.map((grant) => {
          const pair = { workerId: grant.worker_id, serviceId: grant.service_id };
          const time = grantedAt(grant);
          return (
            <div key={pairKey(pair)} data-testid="service-policy-grant" title={pairTitle(pair)}>
              <DetailRow
                title={
                  <span className="flex flex-wrap items-center gap-1.5">
                    {serviceName(grant.service_id)}
                    {!grant.in_effect && (
                      <span className={CHIP_CLASS}>{t("plugins.servicePolicy.notInEffect")}</span>
                    )}
                  </span>
                }
                hint={time ? t("plugins.servicePolicy.grantedAt", { time }) : undefined}
                trailing={
                  <>
                    {spinner(pair)}
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => void apply(pair, false)}
                      className={DETAIL_ACTION_CLASS}
                    >
                      {t("plugins.servicePolicy.revoke")}
                    </button>
                  </>
                }
              />
            </div>
          );
        })}
        {loadFailed && (
          <DetailNote tone="danger">{t("plugins.servicePolicy.loadFailed")}</DetailNote>
        )}
        {actionError && <DetailNote tone="danger">{actionError}</DetailNote>}
      </DetailCard>
      {pending && (
        <ServicePolicyGrantDialog
          pending={pending}
          confirming={busy !== null}
          onCancel={() => setPending(null)}
          onConfirm={() => void apply(pending, true)}
        />
      )}
    </DetailSection>
  );
}
