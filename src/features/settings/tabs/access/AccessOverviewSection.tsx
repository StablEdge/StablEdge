/**
 * 设置 › 高级与诊断 › 诊断里的「复制诊断信息」（远端控制的连接器）。
 *
 * 状态条、账号和会话、手机入口都只在一级页「远端控制」里（D8 / D9），设置里不再整块复制一份。
 * 原「连接与账号 › 远端控制」页只有一行摘要，0.4.6 删掉了，入口在「连接与账号 › 总览」。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "../../../../shared/ui/icons";
import { getChannelConfig } from "../../../../api/channel";
import type { ChannelConfig } from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { connectorDiagnostics } from "../../../remote-control/connectorOverview";
import { useConnectorStatus } from "../../../remote-control/useConnectorStatus";
import { SettingsActionButton, SettingsControlRow } from "../../ui/SettingsRows";

function useChannelConfig(): ChannelConfig | null {
  const [config, setConfig] = useState<ChannelConfig | null>(null);
  useEffect(() => {
    let disposed = false;
    getChannelConfig()
      .then((next) => {
        if (!disposed) setConfig(next);
      })
      .catch((reason: unknown) => logger.error("[access] load failed", reason));
    return () => {
      disposed = true;
    };
  }, []);
  return config;
}

/** 复制连接器状态与账号概况（不含凭据），放在「高级与诊断 › 诊断」。 */
export function AccessDiagnosticsCopy() {
  const { t } = useTranslation("kb");
  const config = useChannelConfig();
  const { status } = useConnectorStatus();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!config) return;
    navigator.clipboard
      .writeText(connectorDiagnostics(status, config))
      .then(() => setCopied(true))
      .catch((error: unknown) => logger.warn("[access] copy diagnostics failed", error));
  };
  return (
    <SettingsControlRow
      title={t("channel.access.diagnostics")}
      description={t("channel.access.diagnosticsDesc")}
    >
      <SettingsActionButton onClick={copy} disabled={!config}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {t(copied ? "channel.errorHuman.copied" : "channel.access.copyDiagnostics")}
      </SettingsActionButton>
    </SettingsControlRow>
  );
}
