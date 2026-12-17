import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound } from "../../shared/ui/icons";
import { decideMobileSafetyKey } from "../../api/mobile";
import type { MobileSafetyKeyRequestPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { ModalShell } from "../../shared/ui/ModalShell";

const TICK_MS = 1000;

/**
 * 已配对的手机第一次要登记「放宽安全档」用的签名公钥：本机用户核对指纹后点允许才算数。
 *
 * 只凭已鉴权会话就登记的话，拿到会话的人可以抢先换成自己的钥匙，之后「手机上刷过脸」就不成立了；
 * 所以和配对一样要人在电脑前确认。手机上显示同一串指纹。60 秒不处理宿主按拒绝（`key_rejected`）。
 * 每个窗口都弹，任一窗口处理后宿主发 `mobile_safety_key_resolved`，其余收起。
 */
export function MobileSafetyKeyPrompt() {
  const { t } = useTranslation("kb");
  const [request, setRequest] = useState<MobileSafetyKeyRequestPayload | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    void (async () => {
      const opened = await listenHostEvent(EVENT.HOST.MOBILE_SAFETY_KEY_REQUEST, (event) => {
        setBusy(false);
        setRequest(event.payload);
      });
      const resolved = await listenHostEvent(EVENT.HOST.MOBILE_SAFETY_KEY_RESOLVED, (event) => {
        setRequest((current) =>
          current?.request_id === event.payload.request_id ? null : current,
        );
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
  if (remaining === 0) return null;

  const decide = (allow: boolean) => {
    setBusy(true);
    decideMobileSafetyKey(request.request_id, allow)
      .catch((error) => logger.warn("[mobile] safety key decision failed", error))
      .finally(() => setRequest(null));
  };

  return (
    <ModalShell
      title={t("channel.mobile.safetyKey.title")}
      onClose={() => decide(false)}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => decide(false)}
            className="rounded-lg px-3 py-2 text-caption font-medium text-fg-secondary transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            {t("channel.mobile.pairPrompt.reject")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => decide(true)}
            className="rounded-lg bg-brand px-3 py-2 text-caption font-medium text-on-accent transition-colors hover:bg-brand-hover disabled:opacity-50"
          >
            {t("channel.mobile.pairPrompt.allow")}
          </button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-active text-fg-secondary">
          <KeyRound size={20} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium text-fg">{request.device_name}</p>
          {request.model && (
            <p className="mt-0.5 truncate text-caption text-fg-muted">{request.model}</p>
          )}
          <p className="mt-0.5 font-mono text-caption text-fg-muted">{request.fingerprint}</p>
        </div>
      </div>
      <p className="mt-4 text-caption leading-relaxed text-fg-secondary">
        {t("channel.mobile.safetyKey.body", {
          device: request.device_name,
          fingerprint: request.fingerprint,
        })}
      </p>
      <p className="mt-2 text-caption text-fg-subtle">
        {t("channel.mobile.pairPrompt.countdown", { seconds: remaining })}
      </p>
    </ModalShell>
  );
}
