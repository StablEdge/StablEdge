import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { Loader2 } from "../../shared/ui/icons";
import { WorkerPolicyGrantDialog, type PendingPolicy } from "../plugin-workers/PluginWorkerDialogs";
import { pendingWorkerIds } from "../plugin-workers/pendingPolicy";
import { DetailCard, DetailNote, DetailRow, DetailSection } from "./pluginDetailUi";
import { DETAIL_ACTION_CLASS } from "./pluginPanelShared";
import { policyGrantSubject } from "./policyGrantSubject";
import {
  hasWorkerGrant,
  localAccessWorkerIds,
  type WorkerPolicyGrantsState,
} from "./useWorkerPolicyGrants";

const LOCAL_POLICY = "unrestricted";

/**
 * 插件详情「操作这台电脑」：普通用户只看到「是否允许这个插件操作这台电脑」。
 * 插件没声明本电脑模式时整节不显示；声明了几个 Worker 都合成一条，允许时一起授、撤销时一起撤。
 * Worker id 和策略名只在授权弹窗的「技术信息」里给开发者看。
 */
export function PluginLocalAccessSection({
  plugin,
  disabled,
  policy,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
  policy: WorkerPolicyGrantsState;
}) {
  const { t, i18n } = useTranslation("kb");
  const [pending, setPending] = useState<PendingPolicy | null>(null);
  const workerIds = localAccessWorkerIds(plugin);
  if (workerIds.length === 0) return null;

  const missing = workerIds.filter((id) => !hasWorkerGrant(policy.grants, id, LOCAL_POLICY));
  const allowed = !policy.loadFailed && missing.length === 0;
  const locked = disabled || policy.busy || policy.loadFailed;

  const onClick = () => {
    if (allowed) {
      void policy.apply(workerIds, LOCAL_POLICY, false);
      return;
    }
    setPending({
      pluginId: plugin.pluginId,
      workerId: missing[0],
      workerIds: missing,
      policy: LOCAL_POLICY,
      subject: policyGrantSubject(plugin, i18n.language),
    });
  };

  return (
    <DetailSection title={t("plugins.detail.section.localAccess")} testId="plugin-local-access">
      <DetailCard>
        <DetailRow
          title={t(
            allowed
              ? "plugins.detail.localAccess.allowed"
              : "plugins.detail.localAccess.notAllowed",
          )}
          hint={t(
            allowed
              ? "plugins.detail.localAccess.allowedHint"
              : "plugins.detail.localAccess.notAllowedHint",
          )}
          trailing={
            <>
              {policy.busy && <Loader2 size={14} className="animate-spin text-fg-muted" />}
              <button
                type="button"
                disabled={locked}
                onClick={onClick}
                className={DETAIL_ACTION_CLASS}
              >
                {t(
                  allowed
                    ? "plugins.detail.localAccess.revoke"
                    : "plugins.detail.localAccess.allow",
                )}
              </button>
            </>
          }
        />
        {policy.loadFailed && (
          <DetailNote tone="danger">{t("plugins.detail.localAccess.loadFailed")}</DetailNote>
        )}
        {policy.error && <DetailNote tone="danger">{policy.error}</DetailNote>}
      </DetailCard>
      {pending && (
        <WorkerPolicyGrantDialog
          pending={pending}
          confirming={policy.busy}
          onCancel={() => setPending(null)}
          onConfirm={() =>
            void policy
              .apply(pendingWorkerIds(pending), LOCAL_POLICY, true)
              .then(() => setPending(null))
          }
        />
      )}
    </DetailSection>
  );
}
