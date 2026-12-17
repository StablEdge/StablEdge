import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone } from "../../shared/ui/icons";
import { getMobileStatus, setMobileBetaEnabled, setMobileEnabled } from "../../api/mobile";
import type { MobileStatus } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { Switch } from "../../shared/ui/Switch";
import { setNotifySwitch, useNotifyOptIn } from "../os-notify/notifyPrefs";
import { NOTIFY_PREF_KEY } from "../os-notify/osNotifyConstants";
import { ChannelErrorNotice } from "../remote-control/ChannelErrorNotice";
import { channelFailureOf, type ChannelFailure } from "../remote-control/channelErrorHuman";
import {
  CHAT_BUTTON_PRIMARY_CLASS,
  RC_BOX_CLASS,
  RC_BRAND_SELF_CLASS,
  RC_COUNT_CLASS,
  RC_HINT_CLASS,
} from "../remote-control/remoteControlStyles";
import { MobileDeviceRow } from "./MobileDeviceRow";
import { MobilePairingQr } from "./MobilePairingQr";
import { MobileRelayState } from "./MobileRelayState";

const PAIR_STEPS = 3;

/**
 * 远端控制 › 手机（UI 稿 11-06）：居中模态窗，标题栏放 Beta 开关（M12）。
 *
 * Beta 关着时只有一句说明和「开启手机端」。开着时左边二维码、右边三步说明和「启用手机端」
 * 开关，下面是已配对设备（在线状态、安全验证；移除要确认）。没有设备时只说一句（L7）。
 *
 * 不放「允许新设备配对」开关：宿主没有对应开关，只在前端生效会让人以为关掉就能挡住新设备。
 * 二维码只要手机端启用就出。
 *
 * 二维码只在这个面板开着时有效：关面板即作废令牌（没有已配对设备时宿主连端口一起关）。
 * 手机上能做什么不在这里设：手机等同本人坐在电脑前，按桌面当前的模式与权限走。
 */
export function MobilePanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("kb");
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [error, setError] = useState<ChannelFailure | null>(null);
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

  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    action()
      .then(refresh)
      .catch((reason) => setError(channelFailureOf(reason)))
      .finally(() => setBusy(false));
  };

  const beta = status?.beta_enabled ?? false;
  const enabled = status?.enabled ?? true;
  const devices = status?.devices ?? [];
  const pushInbound = useNotifyOptIn(NOTIFY_PREF_KEY.PUSH_CHANNEL_INBOUND);
  const betaLabel = t("channel.mobileCard.enableBeta");

  return (
    <AppModal onClose={onClose} widthClassName="w-modal-form" heightClassName="h-modal-lg">
      <AppModalHeader
        title={t("channel.mobile.panelTitle")}
        icon={
          <span className={`${RC_BRAND_SELF_CLASS} h-10 w-10`}>
            <Smartphone size={20} />
          </span>
        }
        description={t("channel.mobile.panelSubtitle")}
        closeLabel={t("channel.mobile.close")}
      >
        <div className="mt-2 flex items-center gap-2">
          <span className={RC_HINT_CLASS}>Beta</span>
          <Switch
            size="sm"
            checked={beta}
            disabled={busy || !status}
            ariaLabel={betaLabel}
            onChange={(next) => run(() => setMobileBetaEnabled(next))}
          />
        </div>
      </AppModalHeader>
      <AppModalBody>
        {!status ? null : !beta ? (
          <div className="mx-auto flex max-w-md flex-col items-center pt-10 text-center">
            <span className={`${RC_BRAND_SELF_CLASS} h-14 w-14 rounded-full`}>
              <Smartphone size={24} />
            </span>
            <h3 className="mt-4 text-subtitle font-semibold text-fg">
              {t("channel.mobile.betaOffTitle")}
            </h3>
            <p className="mt-1.5 text-caption text-fg-muted">{t("channel.mobile.betaOffHint")}</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => setMobileBetaEnabled(true))}
              className={`mt-4 ${CHAT_BUTTON_PRIMARY_CLASS}`}
            >
              {t("channel.mobileCard.enableBeta")}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-start gap-5">
              <MobilePairingQr allowed={enabled} />
              <div className="min-w-0 flex-1 space-y-3">
                <ol className="list-decimal space-y-1.5 pl-4 text-caption leading-relaxed text-fg-secondary">
                  {Array.from({ length: PAIR_STEPS }, (_, index) => (
                    <li key={index}>{t(`channel.mobile.pairStep${index + 1}`)}</li>
                  ))}
                </ol>
                <SwitchRow
                  title={t("channel.mobile.enabled")}
                  hint={t("channel.mobile.enabledHint")}
                  checked={enabled}
                  disabled={busy}
                  onChange={(next) => run(() => setMobileEnabled(next))}
                />
                {/* 宿主推送只看 Beta 总闸（beta_enabled）；「允许手机连接」关了手机全算离线，来信照推。 */}
                <SwitchRow
                  title={t("channel.mobile.pushChannelInbound")}
                  hint={t("channel.mobile.pushChannelInboundHint")}
                  checked={pushInbound}
                  disabled={busy || !beta}
                  onChange={(next) => setNotifySwitch(NOTIFY_PREF_KEY.PUSH_CHANNEL_INBOUND, next)}
                />
                <MobileRelayState />
              </div>
            </div>
            <section>
              <h3 className="mb-2 flex items-center gap-2 text-body font-semibold text-fg">
                {t("channel.mobile.devices")}
                <span className={RC_COUNT_CLASS}>{devices.length}</span>
              </h3>
              {devices.length === 0 ? (
                <p className={`${RC_BOX_CLASS} ${RC_HINT_CLASS}`}>{t("channel.mobile.empty")}</p>
              ) : (
                <ul className="space-y-1.5">
                  {devices.map((device) => (
                    <MobileDeviceRow key={device.device_id} device={device} busy={busy} run={run} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
        {error && <ChannelErrorNotice failure={error} className="mt-4" />}
      </AppModalBody>
    </AppModal>
  );
}

function SwitchRow({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className={`${RC_BOX_CLASS} flex items-center gap-3 !pb-3`}>
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg">{title}</p>
        <p className="text-caption text-fg-muted">{hint}</p>
      </div>
      <Switch checked={checked} disabled={disabled} ariaLabel={title} onChange={onChange} />
    </div>
  );
}
