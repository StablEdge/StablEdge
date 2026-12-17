/**
 * 登录页右下角：语言切换，以及用了设备级登录页主题时多出的「官方样式」小入口（方案 4.1：
 * 登录页被主题改得看不清时也能自救）。点开先确认，确认后调 `ui_login_theme_reset`（不要账号）
 * 再重读，登录页当场回到官方样子。连续崩溃被自动回官方时，这里提示一句。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TEAM_LOGIN_PARTS } from "../../../flavor/teamLoginParts";
import { logger } from "../../../platform/log";
import { OverlayShell } from "../../../shared/ui/overlay/OverlayShell";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { themeApi } from "../api/themeApi";
import { reloadLoginTheme, useLoginThemeSnapshot } from "./loginThemeRuntime";

const PILL_DARK = "border-on-scrim/20 bg-on-scrim/10 text-on-scrim/90 hover:bg-on-scrim/20";
const PILL_LIGHT = "border-line bg-surface/85 text-fg-secondary shadow-sm hover:bg-surface-hover";

export function LoginCornerControls() {
  const { t } = useTranslation("auth");
  const snapshot = useLoginThemeSnapshot();
  const isDark = useThemeStore(selectIsDark);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const themed = snapshot.status === "ready" && snapshot.payload !== null;
  const pill = `pointer-events-auto rounded-full border px-3 py-2 text-caption backdrop-blur-sm transition-colors ${
    isDark ? PILL_DARK : PILL_LIGHT
  }`;

  const restore = async () => {
    setBusy(true);
    try {
      await themeApi.loginReset();
      await reloadLoginTheme();
    } catch (error) {
      logger.warn("restore official login page failed", error);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      {snapshot.crashReset ? (
        <span role="status" className={pill} data-testid="login-theme-crash-reset">
          {t("loginTheme.crashReset")}
        </span>
      ) : null}
      {themed ? (
        <OverlayShell
          open={open}
          onOpenChange={setOpen}
          placement="top-end"
          role="dialog"
          className="z-50 w-64 rounded-xl border border-line bg-surface-overlay p-3 shadow-2xl"
          trigger={({ ref, getReferenceProps }) => (
            <button
              {...getReferenceProps()}
              ref={ref}
              type="button"
              className={pill}
              aria-haspopup="dialog"
              aria-expanded={open}
              data-testid="login-theme-official"
            >
              {t("loginTheme.official")}
            </button>
          )}
        >
          <p className="text-body font-medium text-fg">{t("loginTheme.confirmTitle")}</p>
          <p className="mt-1 text-caption text-fg-secondary">{t("loginTheme.confirmDesc")}</p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg px-3 py-1.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
            >
              {t("loginTheme.cancel")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void restore()}
              className="rounded-lg bg-fg px-3 py-1.5 text-caption font-medium text-app transition-colors hover:bg-fg-secondary disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="login-theme-restore"
            >
              {t("loginTheme.restore")}
            </button>
          </div>
        </OverlayShell>
      ) : null}
      <TEAM_LOGIN_PARTS.LoginLanguageSwitcher />
    </>
  );
}
