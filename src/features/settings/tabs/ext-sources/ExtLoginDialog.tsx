/**
 * 浏览器授权登录（S04，设备码类）：宿主只给授权链接，设备码留在宿主内存里。完成靠 `cli_auth_changed`
 * （`state=logged_in`），收到后页面关掉本弹窗。剩余时间按宿主返回的 `expiresInSecs` 倒数（旧宿主不给就不显示）。
 * 「在后台等待」只关弹窗；「取消」调 `cli_catalog_login_cancel` 结束宿主侧等待。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, LogIn } from "../../../../shared/ui/icons";
import { issueExtApi } from "../../../../platform/issueExt";
import { logger } from "../../../../platform/log";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import {
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_LINK_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";
import { clockText, EXT_I18N } from "./extSourcesModel";

const TICK_MS = 1000;
const STEPS = ["step1", "step2", "step3"] as const;

export interface DeviceLoginState {
  catalogId: string;
  name: string;
  /** `setup`：首次初始化的终端窗口已打开，等用户点「登录」进入第二步；`device`：等浏览器授权。 */
  phase: "setup" | "device";
  verificationUrl: string;
  /** 打开弹窗的时刻与宿主等待秒数；没有秒数时不显示倒数。 */
  startedAt: number;
  expiresInSecs: number | null;
}

function useRemaining(startedAt: number, expiresInSecs: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresInSecs === null) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [expiresInSecs]);
  if (expiresInSecs === null) return null;
  return Math.max(0, expiresInSecs - (now - startedAt) / 1000);
}

export function ExtLoginDialog({
  login,
  onClose,
  onContinue,
}: {
  login: DeviceLoginState;
  /** 只关弹窗（宿主继续在后台等）。 */
  onClose: () => void;
  /** 初始化做完后进入登录一步。 */
  onContinue: () => void;
}) {
  const { t } = useTranslation("settings");
  const remaining = useRemaining(login.startedAt, login.expiresInSecs);

  const copyLink = () => {
    globalThis.navigator?.clipboard
      ?.writeText(login.verificationUrl)
      .catch((error: unknown) => logger.warn("[ext-sources] copy verification url failed", error));
  };

  const cancel = () => {
    issueExtApi
      .cancelCatalogLogin(login.catalogId)
      .catch((error: unknown) => logger.warn("[ext-sources] cancel login failed", error));
    onClose();
  };

  return (
    <AppModal variant="compact" onClose={onClose}>
      <AppModalHeader
        title={t(`${EXT_I18N}.login.title`, { name: login.name })}
        closeLabel={t(`${EXT_I18N}.login.background`)}
        icon={<LogIn size={18} />}
      />
      {login.phase === "setup" ? (
        <AppModalBody>
          <p className="text-caption text-fg-secondary" role="status">
            {t(`${EXT_I18N}.login.terminalOpened`)}
          </p>
        </AppModalBody>
      ) : (
        <AppModalBody className="space-y-3">
          <ol className="space-y-1.5 text-caption text-fg-secondary">
            {STEPS.map((step, index) => (
              <li key={step} className="flex gap-2">
                <span className="w-4 shrink-0 text-fg-subtle">{index + 1}.</span>
                {t(`${EXT_I18N}.login.${step}`)}
              </li>
            ))}
          </ol>
          <div className="flex items-center gap-2 text-caption text-fg-muted" role="status">
            <RingSpinner size={14} />
            {t(`${EXT_I18N}.login.waiting`)}
            {remaining !== null ? (
              <span className="tabular-nums text-fg-subtle">
                · {t(`${EXT_I18N}.login.remaining`, { time: clockText(remaining) })}
              </span>
            ) : null}
          </div>
          <button type="button" className={SETTINGS_LINK_BUTTON_CLASS} onClick={copyLink}>
            <Copy size={12} />
            {t(`${EXT_I18N}.login.copyLink`)}
          </button>
          <p className="text-caption text-fg-subtle">{t(`${EXT_I18N}.login.privacy`)}</p>
        </AppModalBody>
      )}
      <AppModalFooter>
        <button type="button" className={SETTINGS_GHOST_BUTTON_CLASS} onClick={cancel}>
          {t(`${EXT_I18N}.install.cancel`)}
        </button>
        {login.phase === "setup" ? (
          <button type="button" className={SETTINGS_PRIMARY_BUTTON_CLASS} onClick={onContinue}>
            {t(`${EXT_I18N}.login.start`)}
          </button>
        ) : (
          <button type="button" className={SETTINGS_INLINE_ACTION_BUTTON_CLASS} onClick={onClose}>
            {t(`${EXT_I18N}.login.background`)}
          </button>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
