/**
 * 向导登录步里的设备码登录区：没开始时是一个「获取登录代码」按钮；开始后就地显示代码
 * （可复制）和验证地址（系统浏览器打开），等用户在 GitHub 上授权，不另弹窗口。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, ExternalLink, KeyRound } from "../../../shared/ui/icons";
import type { ForgePlatform } from "../../../generated/commands";
import { copyText } from "../../../components/Chat/messageText";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import {
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { openUrl } from "../../git-actions/forgeStore";
import type { WizardDeviceFlow } from "./useWizardDeviceFlow";

/** 「已复制」恢复为「复制」的延时。 */
const COPIED_RESET_MS = 2_000;
const BUTTON_ICON_SIZE = 12;
const LINK_ICON_SIZE = 14;

export function ConnectWizardDeviceCode({
  platform,
  host,
  device,
}: {
  platform: ForgePlatform;
  host: string;
  device: WizardDeviceFlow;
}) {
  const { t } = useTranslation(["settings", "workspace"]);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const { start, starting, error } = device;
  const userCode = start?.userCode ?? "";

  const copyCode = async () => {
    const ok = await copyText(userCode);
    setCopied(ok);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    if (ok) copiedTimer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  const failure = error ? (
    <InlineAlert tone="danger" role="alert">
      <span data-testid="connect-wizard-device-error" title={error.detail}>
        {t(`workspace:${error.key}`, error.params)}
      </span>
    </InlineAlert>
  ) : null;

  // 没开始，或上一次失败了：给按钮（失败后是「重新获取」）。
  if (!start || error) {
    return (
      <div data-testid="connect-wizard-device" className="space-y-2">
        <p className="text-caption text-fg-muted">{t("connectHub.wizard.device.intro")}</p>
        {failure}
        <button
          type="button"
          data-testid="connect-wizard-device-start"
          disabled={starting}
          onClick={() => void device.begin(platform, host)}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {starting ? (
            <RingSpinner size={BUTTON_ICON_SIZE} />
          ) : (
            <KeyRound size={BUTTON_ICON_SIZE} aria-hidden="true" />
          )}
          {t(error ? "connectHub.wizard.device.restart" : "connectHub.wizard.device.start")}
        </button>
      </div>
    );
  }

  return (
    <div data-testid="connect-wizard-device" className="space-y-2">
      <p className="text-caption text-fg-muted">{t("forge.device.desc")}</p>
      <div className="flex items-center gap-2">
        <code
          data-testid="connect-wizard-device-code"
          className="flex-1 select-all rounded-chat-control bg-surface-active px-3 py-2 text-center font-mono text-subtitle tracking-widest text-fg"
        >
          {userCode}
        </code>
        <button
          type="button"
          data-testid="connect-wizard-device-copy"
          onClick={() => void copyCode()}
          className={CHAT_BUTTON_SOFT_CLASS}
        >
          <Copy size={BUTTON_ICON_SIZE} aria-hidden="true" />
          {copied ? t("forge.device.copied") : t("forge.device.copy")}
        </button>
      </div>
      <button
        type="button"
        data-testid="connect-wizard-device-open"
        onClick={() => openUrl(start.verificationUrl)}
        className="flex items-center gap-1 text-body text-brand hover:text-brand-hover"
      >
        <ExternalLink size={LINK_ICON_SIZE} aria-hidden="true" />
        {t("forge.device.open", { url: start.verificationUrl })}
      </button>
      <div className="flex items-center gap-2 text-caption text-fg-subtle" role="status">
        <RingSpinner size={BUTTON_ICON_SIZE} /> {t("forge.device.waiting")}
      </div>
    </div>
  );
}
