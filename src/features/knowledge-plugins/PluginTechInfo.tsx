import { Fragment, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { formatPluginTimestamp } from "../../entities/knowledge-plugin/display";
import { pickI18nEntry } from "../../entities/knowledge-plugin/i18n";
import type { KnowledgePlugin, KnowledgePluginWorker } from "../../entities/knowledge-plugin/model";
import { ChevronRight } from "../../shared/ui/icons";
import { WorkerPolicyGrantDialog, type PendingPolicy } from "../plugin-workers/PluginWorkerDialogs";
import { WORKER_ISOLATION_DEV_UNRESTRICTED } from "../plugin-workspace/workerPolicy";
import { DETAIL_ACTION_CLASS } from "./pluginPanelShared";
import { policyGrantSubject } from "./policyGrantSubject";
import {
  hasWorkerGrant,
  localAccessWorkerIds,
  type WorkerPolicyGrantsState,
} from "./useWorkerPolicyGrants";

const LIST_SEPARATOR = ", ";
const LANGUAGE_SEPARATOR = " / ";
const SKILL_ID_PREFIX = "plugin.";
const TRUSTED_POLICY = "trusted";
const LOCAL_POLICY = "unrestricted";

function workerPolicyName(worker: KnowledgePluginWorker): string {
  if (worker.isolation === WORKER_ISOLATION_DEV_UNRESTRICTED)
    return WORKER_ISOLATION_DEV_UNRESTRICTED;
  return worker.executionPolicy;
}

/**
 * 插件详情最下面的「技术信息」，默认收起，给开发者和排错用：插件 id、技能 id、工作区 id、
 * Worker 与策略名、需要的应用版本、安装和更新时间、支持语言。trusted Worker 的授权开关也收在这里。
 */
export function PluginTechInfo({
  plugin,
  disabled,
  policy,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
  policy: WorkerPolicyGrantsState;
}) {
  const { t, i18n } = useTranslation("kb");
  const locale = i18n.language;
  const [pending, setPending] = useState<PendingPolicy | null>(null);
  const installedAt = formatPluginTimestamp(plugin.installedAt, locale);
  const updatedAt = formatPluginTimestamp(plugin.updatedAt, locale);
  const currentLanguage = pickI18nEntry(plugin.i18n, locale)?.label?.trim();
  const locked = disabled || policy.busy || policy.loadFailed;

  const rows: Array<{ key: string; label: string; value: ReactNode }> = [
    { key: "pluginId", label: t("plugins.detail.tech.pluginId"), value: plugin.pluginId },
  ];
  if (plugin.hasSkills) {
    rows.push({
      key: "skillId",
      label: t("plugins.detail.tech.skillId"),
      value: `${SKILL_ID_PREFIX}${plugin.pluginId}`,
    });
  }
  if (plugin.workspaceIds.length > 0) {
    rows.push({
      key: "workspaceIds",
      label: t("plugins.detail.tech.workspaceIds"),
      value: plugin.workspaceIds.join(LIST_SEPARATOR),
    });
  }
  plugin.workers.forEach((worker, index) => {
    const name = workerPolicyName(worker);
    const trusted = worker.executionPolicy === TRUSTED_POLICY;
    const local = name === WORKER_ISOLATION_DEV_UNRESTRICTED;
    const grantPolicy = local ? LOCAL_POLICY : trusted ? TRUSTED_POLICY : null;
    const granted = grantPolicy ? hasWorkerGrant(policy.grants, worker.id, grantPolicy) : false;
    rows.push({
      key: `worker:${worker.id}`,
      label: index === 0 ? t("plugins.detail.tech.workers") : "",
      value: (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            {worker.id} · {name}
          </span>
          {grantPolicy && (
            <span className="font-sans text-fg-muted">
              {t(granted ? "plugins.detail.tech.granted" : "plugins.detail.tech.notGranted")}
            </span>
          )}
          {trusted && !local && (
            <button
              type="button"
              disabled={locked}
              className={`${DETAIL_ACTION_CLASS} font-sans`}
              onClick={() =>
                granted
                  ? void policy.apply([worker.id], TRUSTED_POLICY, false)
                  : setPending({
                      pluginId: plugin.pluginId,
                      workerId: worker.id,
                      policy: TRUSTED_POLICY,
                      subject: policyGrantSubject(plugin, locale),
                    })
              }
            >
              {t(granted ? "plugins.contents.revoke" : "plugins.contents.grant")}
            </button>
          )}
        </span>
      ),
    });
  });
  if (plugin.minimumAppVersion) {
    rows.push({
      key: "minApp",
      label: t("plugins.detail.tech.minApp"),
      value: `≥ ${plugin.minimumAppVersion}`,
    });
  }
  if (installedAt) {
    rows.push({
      key: "installedAt",
      label: t("plugins.detail.tech.installedAt"),
      value: installedAt,
    });
  }
  if (updatedAt && updatedAt !== installedAt) {
    rows.push({ key: "updatedAt", label: t("plugins.detail.tech.updatedAt"), value: updatedAt });
  }
  if (plugin.languageLabels.length > 0) {
    const languages = plugin.languageLabels.join(LANGUAGE_SEPARATOR);
    rows.push({
      key: "languages",
      label: t("plugins.detail.tech.languages"),
      value: currentLanguage
        ? t("plugins.detail.tech.languagesWithCurrent", { languages, current: currentLanguage })
        : languages,
    });
  }

  return (
    <details className="group text-caption" data-testid="plugin-tech-info">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-fg-muted hover:text-fg">
        <ChevronRight size={14} aria-hidden className="transition-transform group-open:rotate-90" />
        {t("plugins.detail.section.tech")}
      </summary>
      <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1.5 rounded-xl border border-line px-4 py-3">
        {rows.map((row) => (
          <Fragment key={row.key}>
            <dt className="text-fg-muted">{row.label}</dt>
            <dd className="min-w-0 break-all font-mono text-fg-secondary">{row.value}</dd>
          </Fragment>
        ))}
      </dl>
      {/* 声明了本电脑模式时，同一条报错已经显示在「操作这台电脑」里。 */}
      {policy.error && localAccessWorkerIds(plugin).length === 0 && (
        <p className="mt-2 break-words text-danger">{policy.error}</p>
      )}
      {pending && (
        <WorkerPolicyGrantDialog
          pending={pending}
          confirming={policy.busy}
          onCancel={() => setPending(null)}
          onConfirm={() =>
            void policy.apply([pending.workerId], TRUSTED_POLICY, true).then(() => setPending(null))
          }
        />
      )}
    </details>
  );
}
