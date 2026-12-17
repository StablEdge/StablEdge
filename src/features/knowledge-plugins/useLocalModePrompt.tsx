import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { grantWorkerPolicy, listWorkerPolicyGrants } from "../../platform/pluginWorkers";
import { WorkerPolicyGrantDialog, type PendingPolicy } from "../plugin-workers/PluginWorkerDialogs";
import { pendingWorkerIds } from "../plugin-workers/pendingPolicy";
import { policyGrantSubject } from "./policyGrantSubject";
import { hasWorkerGrant, localAccessWorkerIds } from "./useWorkerPolicyGrants";

interface Pending {
  policy: PendingPolicy;
  resolve: (granted: boolean) => void;
  reject: (reason: unknown) => void;
}

/**
 * 启用插件前，声明了本电脑模式、但还没授权的 Worker 合成一次「允许操作这台电脑？」询问，
 * 确认后一起授权（用户 12-02：普通用户不分 Worker）。`ensure` 返回 false 表示用户拒绝，此时不应启用。
 */
export function useLocalModePrompt(): {
  ensure: (plugin: KnowledgePlugin) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { i18n } = useTranslation();
  const locale = i18n.language;

  const ensure = useCallback(
    async (plugin: KnowledgePlugin) => {
      const workerIds = localAccessWorkerIds(plugin);
      if (workerIds.length === 0) return true;
      const grants = await listWorkerPolicyGrants(plugin.pluginId);
      const missing = workerIds.filter((id) => !hasWorkerGrant(grants, id, "unrestricted"));
      if (missing.length === 0) return true;
      return new Promise<boolean>((resolve, reject) =>
        setPending({
          policy: {
            pluginId: plugin.pluginId,
            workerId: missing[0],
            workerIds: missing,
            policy: "unrestricted",
            subject: policyGrantSubject(plugin, locale),
          },
          resolve,
          reject,
        }),
      );
    },
    [locale],
  );

  const cancel = () => {
    pending?.resolve(false);
    setPending(null);
  };

  const confirm = async () => {
    if (!pending) return;
    setConfirming(true);
    try {
      for (const workerId of pendingWorkerIds(pending.policy)) {
        await grantWorkerPolicy(pending.policy.pluginId, workerId, "unrestricted", true);
      }
      pending.resolve(true);
    } catch (reason) {
      pending.reject(reason);
    } finally {
      setConfirming(false);
      setPending(null);
    }
  };

  const dialog = pending ? (
    <WorkerPolicyGrantDialog
      pending={pending.policy}
      confirming={confirming}
      onCancel={cancel}
      onConfirm={() => void confirm()}
    />
  ) : null;

  return { ensure, dialog };
}
