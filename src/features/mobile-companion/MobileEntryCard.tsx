import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone } from "../../shared/ui/icons";
import { getMobileStatus, setMobileBetaEnabled } from "../../api/mobile";
import type { MobileStatus } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { RemoteControlCardShell, type CardStatus } from "../remote-control/RemoteControlCardShell";
import { cardActionClass } from "../remote-control/accountTone";

const ICON_SIZE = 18;

/** 右上状态：有手机在线是「在线」（正常灰）；关着或没有手机在线是灰色文字区分两者。 */
function mobileCardStatus(status: MobileStatus, online: number): CardStatus["tone"] {
  return status.enabled && online > 0 ? "ok" : "off";
}

/**
 * 手机卡上的按钮（unslop 稿 11-07）：「开启手机端」「配对手机」都是新功能入口，不是修复断开，
 * 一律次按钮；实心蓝只留给页头「添加渠道」和断开卡上的修复按钮。
 */
const MOBILE_BUTTON_CLASS = cardActionClass(false);

const STATUS_LABEL_KEY: Record<"disabled" | "online" | "offline", string> = {
  disabled: "channel.mobile.cardOff",
  online: "channel.mobile.statusOnline",
  offline: "channel.mobile.statusOffline",
};

/**
 * 远端控制页上「手机」的入口卡：和渠道账号卡同一个外壳，放在网格第一位。
 *
 * UI 稿 11-06（M12）推翻了 0.4.4 默认隐藏手机入口的约定：Beta 没开时也显示这张卡，
 * 标「Beta」，底部直接给「开启手机端」（`setMobileBetaEnabled`），不用再去设置里找。
 * 状态没读到之前、读失败时不渲染，避免闪一下。传了 `className` 时外面套一层容器。
 */
export function MobileEntryCard({
  onOpen,
  className,
  paused = false,
}: {
  onOpen: () => void;
  className?: string;
  /** 远端控制总开关关着：卡片置灰并标「已暂停」。 */
  paused?: boolean;
}) {
  const { t } = useTranslation("kb");
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    getMobileStatus()
      .then(setStatus)
      .catch((reason) => logger.warn("[mobile] status failed", reason));
  }, []);

  useEffect(() => {
    refresh();
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenHostEvent(EVENT.HOST.MOBILE_DEVICES_CHANGED, refresh).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);

  if (!status) return null;

  const enableBeta = (event: MouseEvent) => {
    event.stopPropagation();
    setBusy(true);
    setMobileBetaEnabled(true)
      .then(setStatus)
      .catch((reason) => logger.warn("[mobile] enable beta failed", reason))
      .finally(() => setBusy(false));
  };
  const pair = (event: MouseEvent) => {
    event.stopPropagation();
    onOpen();
  };

  const card = status.beta_enabled ? (
    <BetaOnCard status={status} paused={paused} onOpen={onOpen} onPair={pair} />
  ) : (
    <RemoteControlCardShell
      title={t("channel.mobile.title")}
      subtitle={t("channel.mobileCard.subtitleOff")}
      icon={<Smartphone size={ICON_SIZE} />}
      status={{ tone: "off", label: "Beta", plain: true }}
      meta={[<span key="fastest">{t("channel.mobileCard.fastest")}</span>]}
      fix={
        <>
          <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
            {t("channel.mobileCard.betaHint")}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={enableBeta}
            className={MOBILE_BUTTON_CLASS}
          >
            {t("channel.mobileCard.enableBeta")}
          </button>
        </>
      }
      onClick={onOpen}
    />
  );
  return className ? <div className={className}>{card}</div> : card;
}

function BetaOnCard({
  status,
  paused,
  onOpen,
  onPair,
}: {
  status: MobileStatus;
  paused: boolean;
  onOpen: () => void;
  onPair: (event: MouseEvent) => void;
}) {
  const { t } = useTranslation("kb");
  const total = status.devices.length;
  const online = status.devices.filter((device) => device.online).length;
  const unsafe = status.devices.filter((device) => !device.safety_key_fingerprint).length;
  const labelKey = !status.enabled
    ? STATUS_LABEL_KEY.disabled
    : online > 0
      ? STATUS_LABEL_KEY.online
      : STATUS_LABEL_KEY.offline;
  const summary =
    total === 0
      ? t("channel.mobile.cardEmpty")
      : t("channel.mobile.cardSummary", { total, online });
  return (
    <RemoteControlCardShell
      title={t("channel.mobile.title")}
      subtitle={t("channel.mobileCard.subtitle")}
      icon={<Smartphone size={ICON_SIZE} />}
      dot={!paused && status.enabled && online > 0 ? { state: "solid" } : null}
      dim={paused}
      status={
        paused
          ? { tone: "off", label: t("channel.accountTag.paused") }
          : { tone: mobileCardStatus(status, online), label: t(labelKey) }
      }
      meta={[
        <span key="summary">{summary}</span>,
        total > 0 && (
          <span key="safety">
            {unsafe === 0
              ? t("channel.mobileCard.allSafe")
              : t("channel.mobileCard.unsafe", { count: unsafe })}
          </span>
        ),
      ]}
      fix={
        <>
          <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
            {t(total === 0 ? "channel.mobileCard.pairFirst" : "channel.mobileCard.pairMore")}
          </span>
          <button type="button" onClick={onPair} className={MOBILE_BUTTON_CLASS}>
            {t("channel.mobileCard.pair")}
          </button>
        </>
      }
      onClick={onOpen}
    />
  );
}
