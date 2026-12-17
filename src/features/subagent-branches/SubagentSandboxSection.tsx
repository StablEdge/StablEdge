import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SandboxUsage } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { formatBytes } from "../../shared/format/bytes";
import { DangerConfirmDialog } from "../../shared/ui/DangerConfirmDialog";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
} from "../settings/ui/SettingsRows";
import { SettingsLoadFailed } from "../settings/ui/SettingsLoadFailed";
import { SETTINGS_DANGER_BUTTON_CLASS } from "../settings/ui/settingsStyles";
import { SETTINGS_SECTION, useSettingsChanged } from "../settings/useSettingsChanged";
import { SandboxGcPolicyRows } from "./SandboxGcPolicyRows";
import { ShadowExcludesRow } from "./ShadowExcludesRow";

/**
 * 设置页「子代理沙箱」：沙箱池占用的磁盘空间与槽位，「清空缓存」删除所有空闲槽位
 * （子代理正在用的、或留着等合并的分支槽位不动），点了先居中确认（X3）；非 git 项目影子仓库的排除规则也在这里。
 */
export function SubagentSandboxSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [usage, setUsage] = useState<SandboxUsage | null>(null);
  const [busy, setBusy] = useState(false);
  const [cleared, setCleared] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setUsage(await invokeCmd(CMD.SUBAGENT_SANDBOX_USAGE, {}));
    setLoadError(null);
  }, []);

  const reload = useCallback(() => {
    void load().catch((error: unknown) => setLoadError(String(error)));
  }, [load]);

  useEffect(reload, [reload]);
  // 终端改了子 Agent 沙箱这组（回收策略等）就重读占用。
  useSettingsChanged([SETTINGS_SECTION.SUBAGENT_WS], reload);

  const clear = async () => {
    setBusy(true);
    setCleared(null);
    try {
      const result = await invokeCmd(CMD.SUBAGENT_SANDBOX_CLEAR, {
        scopeToken: requireAccountScopeToken(),
      });
      setCleared(result.removed);
      await load();
    } catch (error) {
      onError(t("agent.subagentSandbox.clearFailed", { error: String(error) }));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    // 页名已是「子代理工作区」，小节不再挂同名标题（12-01）。
    <SettingsSection description={t("agent.subagentSandbox.desc")}>
      {loadError && !usage ? (
        <SettingsLoadFailed error={loadError} onRetry={reload} />
      ) : (
        <SettingsControlRow
          title={
            usage
              ? t("agent.subagentSandbox.usage", { size: formatBytes(usage.bytes) })
              : t("agent.subagentSandbox.loading")
          }
          description={
            usage
              ? t("agent.subagentSandbox.slots", {
                  slots: usage.slots,
                  busy: usage.busy,
                  held: usage.held,
                  repos: usage.repos,
                  pool: usage.poolSize,
                })
              : undefined
          }
          hint={
            cleared !== null ? t("agent.subagentSandbox.cleared", { count: cleared }) : undefined
          }
        >
          <SettingsActionButton
            className={SETTINGS_DANGER_BUTTON_CLASS}
            disabled={busy || !usage}
            onClick={() => setConfirming(true)}
          >
            {t("agent.subagentSandbox.clear")}
          </SettingsActionButton>
        </SettingsControlRow>
      )}
      <SandboxGcPolicyRows
        onError={onError}
        onCollected={(removed) => {
          setCleared(removed);
          reload();
        }}
      />
      <ShadowExcludesRow onError={onError} />
      {confirming && usage && (
        <DangerConfirmDialog
          title={t("agent.subagentSandbox.confirm.title")}
          body={t("agent.subagentSandbox.confirm.body", { size: formatBytes(usage.bytes) })}
          unaffected={t("agent.subagentSandbox.confirm.unaffected")}
          confirmLabel={t("agent.subagentSandbox.confirm.action")}
          busy={busy}
          onConfirm={() => void clear()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </SettingsSection>
  );
}
