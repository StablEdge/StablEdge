import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShadowOrphans } from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { formatBytes } from "../../../../shared/format/bytes";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { SettingsActionButton } from "../../ui/SettingsRows";
import { SETTINGS_DANGER_BUTTON_CLASS } from "../../ui/settingsStyles";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";

const KEY = "storage.overview.orphans";

export type ShadowOrphansCleanupProps = {
  orphans: ShadowOrphans;
  onResult: (message: TransientInput) => void;
  /** 清理结束（成功或失败）后重新统计。 */
  onCleaned: () => void;
};

/**
 * 「子代理沙箱」一项下的「可回收 X · 清理」：无主影子仓库（建沙箱失败遗留、所属项目已不存在）
 * 宿主不自动删，只在这里由用户确认后清理。清理命令不带列表：宿主加锁后重新判定，
 * 这里的数字只用于展示。
 */
export function ShadowOrphansCleanup({ orphans, onResult, onCleaned }: ShadowOrphansCleanupProps) {
  const { t } = useTranslation("settings");
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const clean = async () => {
    setCleaning(true);
    try {
      const result = await invokeCmd(CMD.SUBAGENT_SHADOW_ORPHANS_CLEAN, {
        scopeToken: requireAccountScopeToken(),
      });
      const values = {
        count: result.removed,
        size: formatBytes(result.freedBytes),
        failed: result.failed,
      };
      onResult(transientSuccess(t(result.failed > 0 ? `${KEY}.partial` : `${KEY}.done`, values)));
    } catch (error) {
      onResult(t(`${KEY}.cleanFailed`, { error: String(error) }));
    } finally {
      setCleaning(false);
      setConfirming(false);
      onCleaned();
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-warning">
        {t(`${KEY}.reclaimable`, { size: formatBytes(orphans.failedBytes + orphans.goneBytes) })}
      </span>
      <SettingsActionButton
        className={SETTINGS_DANGER_BUTTON_CLASS}
        disabled={cleaning}
        onClick={() => setConfirming(true)}
      >
        {cleaning ? <RingSpinner size={14} /> : t(`${KEY}.clean`)}
      </SettingsActionButton>
      {confirming && (
        <DangerConfirmDialog
          title={t(`${KEY}.confirmQuestion`)}
          body={t(`${KEY}.confirmBody`)}
          unaffected={t(`${KEY}.confirmUnaffected`)}
          confirmLabel={t(`${KEY}.confirm`)}
          busy={cleaning}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void clean()}
        >
          <ul className="space-y-1 text-caption text-fg">
            {orphans.failedCount > 0 && (
              <li>
                {t(`${KEY}.failed`, {
                  count: orphans.failedCount,
                  size: formatBytes(orphans.failedBytes),
                })}
              </li>
            )}
            {orphans.goneCount > 0 && (
              <li>
                {t(`${KEY}.gone`, {
                  count: orphans.goneCount,
                  size: formatBytes(orphans.goneBytes),
                })}
              </li>
            )}
          </ul>
        </DangerConfirmDialog>
      )}
    </span>
  );
}
