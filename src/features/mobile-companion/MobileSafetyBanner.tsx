import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldOff } from "../../shared/ui/icons";
import { setThreadSafety } from "../../api/threadSafety";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { reportSafetyFailure } from "../../components/Chat/safetyFailure";
import { MINUTE_MS, SAFETY_LEVEL, SAFETY_SOURCE } from "../thread-safety/constants";
import { threadPluginIds, useUnrestrictedPluginIds } from "../thread-safety/unrestrictedPlugins";

const TICK_MS = 30_000;

/**
 * 手机放宽了某个对话的安全档（镜像里 `source="mobile"` 的条目）：常驻一条不阻塞的横幅，写明哪个
 * 对话、哪台手机、还剩几分钟，带「撤回」（= `thread_safety_set(threadId, "confirm")`，契约 §10.3）。
 * 对话接入了「本电脑模式」插件时加附注。到期、任一端改档后横幅随事件消失。只挂在主窗口。
 */
export function MobileSafetyBanner() {
  const { t } = useTranslation("kb");
  const entries = useThreadSafetyStore((state) => state.entries);
  const threads = useChatStore((state) => state.threads);
  const unrestricted = useUnrestrictedPluginIds();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const relaxed = Object.entries(entries).filter(
    ([, entry]) => entry.source === SAFETY_SOURCE.MOBILE && (entry.expires_at ?? 0) > now,
  );
  const active = relaxed.length > 0;

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [active, entries]);

  if (!active) return null;

  const revoke = async (threadId: string) => {
    setBusy(threadId);
    try {
      await setThreadSafety(threadId, SAFETY_LEVEL.CONFIRM);
    } catch (error) {
      logger.warn("[thread-safety] revoke failed", error);
      reportSafetyFailure(
        `thread-safety-revoke:${threadId}`,
        t("channel.mobile.safety.writeFailed"),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="status"
      data-testid="mobile-safety-banner"
      className="pointer-events-none fixed right-4 top-14 z-50 flex max-w-sm flex-col gap-2"
    >
      {relaxed.map(([threadId, entry]) => {
        const title = threads.find((thread) => thread.id === threadId)?.title ?? threadId;
        const minutes = Math.max(1, Math.ceil(((entry.expires_at ?? now) - now) / MINUTE_MS));
        const device = entry.device_name || t("channel.mobile.safety.unknownDevice");
        const guarded = [...threadPluginIds(threadId)].some((id) => unrestricted.has(id));
        return (
          <div
            key={threadId}
            className="pointer-events-auto flex items-start gap-2 rounded-xl border border-line bg-surface-elevated px-3 py-2.5 shadow-lg"
          >
            <ShieldOff size={16} className="mt-0.5 shrink-0 text-warning" />
            <div className="min-w-0 flex-1 text-caption text-fg-secondary">
              <p>{t("channel.mobile.safety.banner", { title, device, minutes })}</p>
              {guarded && (
                <p className="mt-1 text-fg-subtle" data-testid="mobile-safety-banner-guard">
                  {t("channel.mobile.safety.bannerGuard")}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={busy === threadId}
              onClick={() => void revoke(threadId)}
              className="shrink-0 rounded-md px-2 py-0.5 text-caption font-medium text-brand hover:bg-surface-hover disabled:opacity-50"
            >
              {t("channel.mobile.safety.revoke")}
            </button>
          </div>
        );
      })}
    </div>
  );
}
