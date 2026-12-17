import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone } from "../../shared/ui/icons";
import { decideMobilePair } from "../../api/mobile";
import type { MobilePairRequestPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  RC_BRAND_SELF_CLASS,
} from "../remote-control/remoteControlStyles";

const TICK_MS = 1000;
/** 与宿主 `origin.rs` 的 `VIA_RELAY` 一致。 */
const VIA_RELAY = "relay";

/**
 * 有手机扫了码来配对：本机用户必须在这里点「允许」才算数（docs/手机随行配对方案.md §2）。
 *
 * 二维码可能被别人拍走，所以扫码本身不授予任何东西；确认框把手机报上来的名字、型号和
 * 局域网地址摆出来，让用户核对是不是自己手里那台。60 秒不处理宿主按拒绝。
 * 关闭按钮就是「拒绝」；倒计时到 0 提示「已超时」，由用户关掉，不默默消失（UI 稿 L8）。
 * 稿里的「6 位核对码」宿主还没下发（`MobilePairRequestPayload` 没有这个字段），暂不显示。
 * 每个窗口都弹：用户不一定在主窗口前；任一窗口处理后宿主发 `mobile_pair_resolved`，其余收起。
 */
export function MobilePairPrompt() {
  const { t } = useTranslation("kb");
  const [request, setRequest] = useState<MobilePairRequestPayload | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    void (async () => {
      const opened = await listenHostEvent(EVENT.HOST.MOBILE_PAIR_REQUEST, (event) => {
        setBusy(false);
        setRequest(event.payload);
      });
      const resolved = await listenHostEvent(EVENT.HOST.MOBILE_PAIR_RESOLVED, (event) => {
        setRequest((current) => {
          if (current?.request_id !== event.payload.request_id) return current;
          // 超时留着显示「已超时」，由用户关掉；其余结局（别处已处理、手机断开）直接收起。
          return event.payload.outcome === "timeout" ? { ...current, expires_at: 0 } : null;
        });
      });
      if (disposed) {
        opened();
        resolved();
        return;
      }
      unlistens.push(opened, resolved);
    })();
    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [request]);

  if (!request) return null;
  const remaining = Math.max(0, Math.ceil((request.expires_at - now) / 1000));
  const expired = remaining === 0;

  const decide = (allow: boolean) => {
    if (expired) {
      setRequest(null);
      return;
    }
    setBusy(true);
    decideMobilePair(request.request_id, allow)
      .catch((error) => logger.warn("[mobile] pair decision failed", error))
      .finally(() => setRequest(null));
  };

  const detail = [request.model, request.os].filter(Boolean).join(" · ");
  return (
    <AppModal variant="compact" onClose={() => decide(false)}>
      <AppModalHeader
        title={t("channel.mobile.pairPrompt.title")}
        closeLabel={t(expired ? "channel.mobile.close" : "channel.mobile.pairPrompt.reject")}
        meta={
          expired
            ? t("channel.mobile.pairPrompt.expired")
            : t("channel.mobile.pairPrompt.countdown", { seconds: remaining })
        }
      />
      <AppModalBody>
        <div className="flex items-start gap-3">
          <span className={`${RC_BRAND_SELF_CLASS} h-10 w-10`}>
            <Smartphone size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium text-fg">{request.name}</p>
            {detail && <p className="mt-0.5 text-caption text-fg-muted">{detail}</p>}
            <p className="mt-0.5 font-mono text-caption text-fg-muted">{request.address}</p>
            {request.via === VIA_RELAY && (
              <p className="mt-0.5 text-caption text-fg-muted">
                {t("channel.mobile.pairPrompt.viaRelay")}
              </p>
            )}
          </div>
        </div>
        <p className="mt-4 text-caption leading-relaxed text-fg-secondary">
          {t("channel.mobile.pairPrompt.body")}
        </p>
      </AppModalBody>
      <AppModalFooter>
        {expired ? (
          <button type="button" onClick={() => decide(false)} className={CHAT_BUTTON_PRIMARY_CLASS}>
            {t("channel.mobile.close")}
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide(false)}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t("channel.mobile.pairPrompt.reject")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide(true)}
              className={CHAT_BUTTON_PRIMARY_CLASS}
            >
              {t("channel.mobile.pairPrompt.allow")}
            </button>
          </>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
