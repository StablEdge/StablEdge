import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "../../shared/ui/icons";
import { cancelMobilePairing, startMobilePairing } from "../../api/mobile";
import type { MobilePairingCode } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { ChannelErrorNotice } from "../remote-control/ChannelErrorNotice";
import { channelFailureOf, type ChannelFailure } from "../remote-control/channelErrorHuman";
import { CHAT_BUTTON_GHOST_CLASS } from "../remote-control/remoteControlStyles";
import { QR_PAPER_CLASS } from "../../shared/ui/qrPaperStyles";
import { useRelayUpgrade } from "./useRelayUpgrade";

const QR_BOX_CLASS = `relative flex h-[10.5rem] w-[10.5rem] items-center justify-center p-2.5 ${QR_PAPER_CLASS}`;

/**
 * 配对二维码。
 *
 * 二维码不限时：一直有效，直到手动换一张（旧码立即作废）或有手机配对成功（自动换新码）。
 * 拒绝 / 超时时宿主把令牌恢复可用，码不用换。稿里画的「5 分钟换一次」按现有宿主行为不做。
 *
 * `allowed` 关掉（「允许新设备配对」）：作废令牌，码模糊、不可换；已配对的设备不受影响。
 *
 * 默认显示 v3 短码（`short_svg`：开了中转是 `m=rly`，否则 `m=lan`，都比 v2 小得多、好扫）；旧 App
 * 不认短码，留一个按钮切回同一令牌的 v2 完整码。没有短码时直接显示 v2。切换只是换一张图，不重新取码。
 */
export function MobilePairingQr({ allowed }: { allowed: boolean }) {
  const { t } = useTranslation("kb");
  const [code, setCode] = useState<MobilePairingCode | null>(null);
  const [error, setError] = useState<ChannelFailure | null>(null);
  const [loading, setLoading] = useState(true);
  const [used, setUsed] = useState(false);
  const [legacy, setLegacy] = useState(false);
  // StrictMode 双挂载会并发两次取码：只认最后一次，与微信扫码一屏同样的处理。
  const round = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++round.current;
    setLoading(true);
    setError(null);
    setUsed(false);
    try {
      const next = await startMobilePairing();
      if (mine !== round.current) return;
      setCode(next);
    } catch (reason) {
      if (mine === round.current) setError(channelFailureOf(reason));
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!allowed) {
      round.current += 1;
      setLoading(false);
      return;
    }
    void refresh();
    // 面板关掉或关了「允许新设备配对」：令牌作废，没人看得见的码不该还能用。
    return () => void cancelMobilePairing();
  }, [allowed, refresh]);

  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    void (async () => {
      const requested = await listenHostEvent(EVENT.HOST.MOBILE_PAIR_REQUEST, () => setUsed(true));
      const resolved = await listenHostEvent(EVENT.HOST.MOBILE_PAIR_RESOLVED, (event) => {
        if (event.payload.outcome === "accepted") void refresh();
        else setUsed(false);
      });
      if (disposed) {
        requested();
        resolved();
        return;
      }
      unlistens.push(requested, resolved);
    })();
    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, [refresh]);
  useRelayUpgrade(allowed ? code : null, used, refresh);
  const showShort = !legacy && Boolean(code?.short_svg);

  return (
    <div className="flex w-[10.5rem] shrink-0 flex-col items-center gap-2 text-center">
      <div className={QR_BOX_CLASS}>
        {loading ? (
          <Loader2 size={22} className="animate-spin text-fg-muted" />
        ) : code ? (
          <>
            <span
              aria-label={t("channel.mobile.qrAlt")}
              className={`flex h-full w-full items-center justify-center [&>svg]:h-full [&>svg]:w-full ${
                allowed ? "" : "opacity-40 blur-sm"
              }`}
              dangerouslySetInnerHTML={{ __html: showShort ? (code.short_svg ?? "") : code.svg }}
            />
            {used && allowed && (
              <div className="absolute inset-0 flex items-center justify-center rounded-chat-block bg-surface/90 text-caption text-fg-secondary">
                <Loader2 size={20} className="animate-spin" />
              </div>
            )}
          </>
        ) : null}
      </div>
      <p className="text-caption text-fg-muted">
        {!allowed
          ? t("channel.mobile.pairingOff")
          : used
            ? t("channel.mobile.qrPending")
            : t("channel.mobile.qrNoExpiry")}
      </p>
      <button
        type="button"
        disabled={!allowed || loading}
        onClick={() => void refresh()}
        className={CHAT_BUTTON_GHOST_CLASS}
      >
        <RefreshCw size={12} />
        {t("channel.mobile.refreshQr")}
      </button>
      {code?.short_svg && allowed && (
        <button
          type="button"
          onClick={() => setLegacy((value) => !value)}
          className="text-micro text-fg-subtle underline-offset-2 hover:text-fg-secondary hover:underline"
        >
          {legacy
            ? t("channel.mobile.shortQr", { version: code.short_min_app })
            : t("channel.mobile.legacyQr")}
        </button>
      )}
      {code && allowed && (
        <p className="break-all font-mono text-micro text-fg-subtle">
          {code.hosts.length > 0
            ? `${code.hosts.join(" / ")} : ${code.port}`
            : t("channel.mobile.relayHost", { url: code.relay_url ?? "" })}
        </p>
      )}
      {error && <ChannelErrorNotice failure={error} className="w-full text-left" />}
    </div>
  );
}
