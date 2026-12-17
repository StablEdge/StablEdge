/**
 * 状态栏里最近一次 Git 操作的结果：成功 / 提示几秒后自动消失，失败保留到用户点掉。
 * 失败是因为没连代码托管账号或令牌失效时，旁边给「连接账号」，当场打开连接向导。
 */
import { useEffect } from "react";
import { X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ConnectCapabilityKind } from "../../generated/commands";
import { openConnectWizard } from "../connect-hub/wizard/connectWizardStore";
import { needsAccount } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";

const AUTO_DISMISS_MS = 6_000;
/** 提示里不带是哪个平台：向导从选平台开始，只列代码托管平台。 */
const REPOSITORY_CAPABILITY: ConnectCapabilityKind = "repository";

/** 打开连接向导，并收起这条提示（连上之后它就不对了，用户重做一次刚才的操作即可）。 */
function connectAccount(): void {
  openConnectWizard({ capability: REPOSITORY_CAPABILITY });
  useGitActionsStore.getState().dismissNotice();
}

const TONE_CLASS = {
  success: "text-success",
  info: "text-fg-muted",
  error: "text-danger",
} as const;

export function GitNoticeLine() {
  const { t } = useTranslation("workspace");
  const notice = useGitActionsStore((s) => s.notice);

  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = setTimeout(() => {
      if (useGitActionsStore.getState().notice?.at === notice.at) {
        useGitActionsStore.getState().dismissNotice();
      }
    }, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!notice) return null;
  return (
    <span
      data-testid="git-notice"
      className={`flex min-w-0 items-center gap-1 ${TONE_CLASS[notice.tone]}`}
      title={notice.detail}
    >
      <span className="max-w-80 truncate">{t(notice.key, notice.params)}</span>
      {needsAccount(notice) ? (
        <button
          type="button"
          data-testid="git-notice-connect"
          onClick={connectAccount}
          className="shrink-0 rounded text-brand underline-offset-2 hover:text-brand-hover hover:underline"
        >
          {t("gitActions.connectAccount")}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => useGitActionsStore.getState().dismissNotice()}
        aria-label={t("gitActions.dismiss")}
        className="shrink-0 opacity-70 hover:opacity-100"
      >
        <X size={10} />
      </button>
    </span>
  );
}
