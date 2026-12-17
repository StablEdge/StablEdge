import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { logger } from "../../platform/log";
import { SettingsActionButton } from "../settings/ui/SettingsRows";
import { meCoreRestart } from "./meCoreApi";
import { ME_CORE_STATE, coreFailure, useMeCoreStatusStore } from "./meCoreStatusStore";
import { ME_CORE_FAILED_CODE } from "./meCoreTypes";

/**
 * 核心不在正常运行时的一条提示：启动中 / 重启中只说明；停下了给「重试」（`me_core_restart`）。
 * `ME_CORE_DB_TOO_NEW`（核心退出码 5，数据库来自更新的版本）重试也不会好，只提示升级、不给按钮。
 */
export function MeCoreStatusNotice({ className = "" }: { className?: string }) {
  const { t } = useTranslation("settings");
  const status = useMeCoreStatusStore((s) => s.status);
  const setStatus = useMeCoreStatusStore((s) => s.setStatus);
  const [busy, setBusy] = useState(false);
  const failure = coreFailure(status);

  if (status?.state === ME_CORE_STATE.STARTING || status?.state === ME_CORE_STATE.RESTARTING) {
    const attempt = status.state === ME_CORE_STATE.RESTARTING ? status.attempt : 0;
    return (
      <InlineAlert tone="neutral" role="status" className={className}>
        {attempt ? t("meCore.status.restarting", { attempt }) : t("meCore.status.starting")}
      </InlineAlert>
    );
  }
  if (!failure) return null;
  if (failure.code === ME_CORE_FAILED_CODE.DB_TOO_NEW) {
    return (
      <InlineAlert
        tone="danger"
        role="alert"
        className={className}
        icon={<AlertTriangle size={14} />}
        data-testid="me-core-db-too-new"
      >
        {t("meCore.status.dbTooNew")}
      </InlineAlert>
    );
  }
  const retry = async () => {
    setBusy(true);
    try {
      setStatus(await meCoreRestart());
    } catch (error) {
      logger.warn("[me-core] restart failed", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <InlineAlert
      tone="danger"
      role="alert"
      className={className}
      icon={<AlertTriangle size={14} />}
      actions={
        <SettingsActionButton inline disabled={busy} onClick={() => void retry()}>
          {t("meCore.status.retry")}
        </SettingsActionButton>
      }
    >
      {t("meCore.status.failed", { message: failure.message || failure.code })}
    </InlineAlert>
  );
}
