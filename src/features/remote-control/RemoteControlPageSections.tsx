import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Copy, PauseCircle, Smartphone } from "../../shared/ui/icons";
import type { ChannelConfig, ConnectorStatus } from "../../generated/commands";
import { logger } from "../../platform/log";
import { Switch } from "../../shared/ui/Switch";
import {
  ACTION_BTN_CLASS,
  ACTION_BTN_PRIMARY_CLASS,
  CATALOG_CARD_CLASS,
  CATALOG_ICON_BOX_CLASS,
} from "../../components/Skills/catalogCardStyles";
import { PAGE_TOUR_TARGET } from "../usage-intro/pageTours";
import { ConnectionDot } from "./ConnectionDot";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import type { ChannelKind } from "./channelCatalog";
import { channelErrorHuman, channelFailureDetail, type ChannelFailure } from "./channelErrorHuman";
import { connectorDiagnostics } from "./connectorOverview";
import {
  CHAT_BUTTON_SOFT_CLASS,
  RC_ALERT_CLASS,
  RC_ALERT_TONE_CLASS,
  RC_BLOCK_CLASS,
} from "./remoteControlStyles";

const EMPTY_LOGOS: ChannelKind[] = [
  "lark",
  "dingtalk",
  "wecom",
  "wechat",
  "qq",
  "slack",
  "telegram",
  "discord",
];

/** 标题行的总开关（M3）：雾块小按钮，「接收中」是一颗静止的蓝点（不闪，unslop 稿 11-07）；关掉前由页面弹确认。 */
export function MasterSwitch({
  enabled,
  busy,
  onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  onToggle: (next: boolean) => void;
}) {
  const { t } = useTranslation("kb");
  return (
    <span
      title={t("channel.master.hint")}
      className={`inline-flex h-7 items-center gap-2 rounded-chat-control px-2.5 text-caption font-medium ${RC_BLOCK_CLASS} ${
        enabled ? "text-fg-secondary" : "text-fg-muted"
      }`}
    >
      <ConnectionDot state={enabled ? "live" : "off"} />
      {t(enabled ? "channel.master.on" : "channel.master.off")}
      <Switch
        size="sm"
        checked={enabled}
        disabled={busy}
        onChange={onToggle}
        ariaLabel={t("channel.statusBar.enable")}
      />
    </span>
  );
}

/** 总开关关着时整页顶部的横幅（M4）；「恢复接收」是次按钮，实心蓝只给添加渠道和断开卡的修复。 */
export function PausedBanner({ busy, onResume }: { busy: boolean; onResume: () => void }) {
  const { t } = useTranslation("kb");
  return (
    <div className={`${RC_ALERT_CLASS} ${RC_ALERT_TONE_CLASS.info} mb-4`}>
      <PauseCircle size={16} className="shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold text-fg">{t("channel.paused.title")}</p>
        <p className="text-caption text-fg-muted">{t("channel.paused.body")}</p>
      </div>
      <button type="button" disabled={busy} onClick={onResume} className={CHAT_BUTTON_SOFT_CLASS}>
        {t("channel.paused.resume")}
      </button>
    </div>
  );
}

/**
 * 首次进入（零渠道，Q391）：两张与能力卡同一外框的大卡，手机扫码和接入常用 IM。
 * 页头这时不放「添加渠道」，大号添加入口就是「接入常用的 IM」那张卡：全屏唯一的实心主色按钮
 * 在它上面；「配对手机」是次按钮。图标块一律中性底。
 */
export function RemoteControlEmptyState({
  onMobile,
  onWizard,
}: {
  onMobile: () => void;
  onWizard: () => void;
}) {
  const { t } = useTranslation("kb");
  const way = `${CATALOG_CARD_CLASS} gap-2 text-left`;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center pt-10 text-center">
      <h2 className="text-title font-semibold text-fg">{t("channel.empty.title")}</h2>
      <p className="mt-2 max-w-xl text-body text-fg-muted">{t("channel.empty.body")}</p>
      <div
        className="mt-8 grid w-full grid-cols-1 gap-4 sm:grid-cols-2"
        data-usage-intro-target={PAGE_TOUR_TARGET.REMOTE_EMPTY}
      >
        <div className={way} data-testid="rc-empty-mobile">
          <div className="flex flex-col gap-2">
            <span className={CATALOG_ICON_BOX_CLASS}>
              <Smartphone size={18} />
            </span>
            <b className="text-subtitle font-medium text-fg-secondary">
              {t("channel.empty.mobileTitle")}
            </b>
            <span className="text-caption text-fg-muted">{t("channel.empty.mobileBody")}</span>
          </div>
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={onMobile} className={ACTION_BTN_CLASS}>
              {t("channel.mobileCard.pair")}
            </button>
          </div>
        </div>
        <div className={way} data-testid="rc-empty-im">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-1">
              {EMPTY_LOGOS.map((kind) => (
                <span
                  key={kind}
                  className="flex h-6 w-6 items-center justify-center rounded-md bg-surface-card-control text-fg-muted"
                >
                  <ChannelBrandIcon kind={kind} size={12} />
                </span>
              ))}
            </div>
            <b className="text-subtitle font-medium text-fg-secondary">
              {t("channel.empty.imTitle")}
            </b>
            <span className="text-caption text-fg-muted">{t("channel.empty.imBody")}</span>
          </div>
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={onWizard} className={ACTION_BTN_PRIMARY_CLASS}>
              {t("channel.remoteControl.start")}
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 读不到配置：页面内的错误条，带复制诊断和重试；说明已有渠道仍在收发。 */
export function LoadFailureAlert({
  failure,
  onRetry,
}: {
  failure: ChannelFailure;
  onRetry: () => void;
}) {
  const { t } = useTranslation("kb");
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      .writeText(channelFailureDetail(failure) || failure.code || "")
      .then(() => setCopied(true))
      .catch((reason: unknown) => logger.warn("[remote-control] copy failed", reason));
  };
  return (
    <div role="alert" className={`${RC_ALERT_CLASS} ${RC_ALERT_TONE_CLASS.err} mb-4`}>
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold text-danger">{t("channel.loadFailed.title")}</p>
        <p className="text-caption text-fg-muted">
          {channelErrorHuman(failure.code, t)} {t("channel.loadFailed.stillRunning")}
        </p>
      </div>
      <button type="button" onClick={copy} className={CHAT_BUTTON_SOFT_CLASS}>
        <Copy size={12} />
        {t(copied ? "channel.errorHuman.copied" : "channel.access.copyDiagnostics")}
      </button>
      <button type="button" onClick={onRetry} className={CHAT_BUTTON_SOFT_CLASS}>
        {t("channel.loadFailed.retry")}
      </button>
    </div>
  );
}

/** 「复制诊断信息」：整体状态 + 账号概况，不含凭据和会话内容。 */
export function copyDiagnostics(status: ConnectorStatus | null, config: ChannelConfig | null) {
  return navigator.clipboard
    .writeText(connectorDiagnostics(status, config))
    .catch((reason: unknown) => logger.warn("[remote-control] copy diagnostics failed", reason));
}
