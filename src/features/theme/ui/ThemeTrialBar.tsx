/**
 * 应用主题后的 15 秒试用条：倒计时结束前不点「保留」就自动撤回。
 * 对比度有未通过项时整条标红提示（允许用，但要让人知道为什么看不清）。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Undo2 } from "../../../shared/ui/icons";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { keepTheme, revertTheme } from "../actions/themeActions";
import { THEME_TRIAL_MS, useUserThemeStore } from "../store/userThemeStore";

const TICK_MS = 250;
const TRIAL_SECONDS = Math.ceil(THEME_TRIAL_MS / 1000);

function secondsLeft(expiresAtMs: number, now: number): number {
  return Math.min(TRIAL_SECONDS, Math.max(0, Math.ceil((expiresAtMs - now) / 1000)));
}

export function ThemeTrialBar() {
  const { t } = useTranslation("settings");
  const trial = useUserThemeStore((s) => s.trial);
  const busy = useUserThemeStore((s) => s.busy);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!trial) return undefined;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [trial]);

  useOverlayBrowserAvoidance(Boolean(trial));
  if (!trial) return null;
  const seconds = secondsLeft(trial.expiresAtMs, now);
  const toneClass = trial.lowContrast ? "border-danger-border text-danger" : "border-line text-fg";

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      className={`fixed bottom-6 left-1/2 z-modal flex -translate-x-1/2 items-center gap-3 rounded-chat-panel border bg-surface px-4 py-2.5 shadow-2xl ${toneClass}`}
    >
      <div className="min-w-0">
        <p className="truncate text-body">
          {t("theme.trial.applied", { name: trial.name, seconds })}
        </p>
        {trial.lowContrast ? (
          <p className="text-caption text-danger">{t("theme.trial.lowContrast")}</p>
        ) : null}
      </div>
      <button
        type="button"
        className={CHAT_BUTTON_GHOST_CLASS}
        disabled={busy !== null}
        onClick={() => void revertTheme()}
      >
        <Undo2 size={12} />
        {t("theme.trial.revert")}
      </button>
      <button type="button" className={CHAT_BUTTON_PRIMARY_CLASS} onClick={keepTheme}>
        <Check size={12} />
        {t("theme.trial.keep")}
      </button>
    </div>
  );
}
