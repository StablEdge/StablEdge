import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LaunchIntegrityStatus } from "../../../../generated/commands";
import { captureAccountScopeToken } from "../../../../platform/accountScope";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";

/** 更新后新增的失去归属对话告警；确认前在每次打开数据找回页时持续展示。 */
export function LaunchIntegrityNotice() {
  const { t } = useTranslation("settings");
  const [status, setStatus] = useState<LaunchIntegrityStatus | null>(null);
  const [acknowledging, setAcknowledging] = useState(false);

  useEffect(() => {
    const scopeToken = captureAccountScopeToken();
    if (!scopeToken) return;
    let cancelled = false;
    invokeCmd(CMD.STORAGE_LAUNCH_INTEGRITY_STATUS, { scopeToken })
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((error) => logger.warn("[launch-integrity] status unavailable", error));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!status || status.unacknowledgedNewOrphanCount === 0) return null;

  const acknowledge = async () => {
    const scopeToken = captureAccountScopeToken();
    if (!scopeToken) return;
    setAcknowledging(true);
    try {
      setStatus(await invokeCmd(CMD.STORAGE_LAUNCH_INTEGRITY_ACKNOWLEDGE, { scopeToken }));
    } catch (error) {
      logger.warn("[launch-integrity] acknowledge failed", error);
    } finally {
      setAcknowledging(false);
    }
  };

  return (
    <InlineAlert
      tone="warning"
      actions={
        <button
          type="button"
          disabled={acknowledging}
          onClick={() => void acknowledge()}
          className="rounded-md px-2 py-1 text-caption text-fg hover:bg-surface-hover disabled:opacity-50"
        >
          {t("dataRecovery.integrity.acknowledge")}
        </button>
      }
    >
      {t("dataRecovery.integrity.newOrphans", {
        count: status.unacknowledgedNewOrphanCount,
        version: status.appVersion,
      })}
    </InlineAlert>
  );
}
