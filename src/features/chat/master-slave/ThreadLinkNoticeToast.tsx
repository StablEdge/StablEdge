import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { X } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { useChatStore } from "../../../stores/chatStore";
import { useThreadLinkStore } from "./threadLinkStore";
import {
  THREAD_LINK_ERROR_I18N_PARAMS,
  THREAD_LINK_NOTICE_CLASS,
  THREAD_LINK_NOTICE_MS,
} from "./constants";

/** 主从写命令失败的提示：只在聚焦栏显示一份，几秒后自动消失，也可手动关闭。 */
export function ThreadLinkNoticeToast({ ownerId }: { ownerId: string }) {
  const { t } = useTranslation("chat");
  const notice = useThreadLinkStore((s) => s.notice);
  const dismiss = useThreadLinkStore((s) => s.dismissNotice);
  const focused = useChatStore((s) => s.focusedChatGroupId === ownerId);
  const seq = notice?.seq;
  const toastRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (seq === undefined) return;
    const timer = window.setTimeout(() => {
      if (useThreadLinkStore.getState().notice?.seq === seq) dismiss();
    }, THREAD_LINK_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [seq, dismiss]);
  // 和撤销提示同类：自己冒出来、几秒就消失，只在真压到浏览器时让位。
  useOverlayBrowserAvoidance(Boolean(notice && focused), { overlayRef: toastRef });
  if (!notice || !focused) return null;
  return createPortal(
    <InlineAlert
      ref={toastRef}
      tone="danger"
      role="alert"
      data-testid="thread-link-notice"
      className={THREAD_LINK_NOTICE_CLASS}
      actions={
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("masterSlave.notice.dismiss")}
          title={t("masterSlave.notice.dismiss")}
        >
          <X size={12} />
        </button>
      }
    >
      {t(notice.messageKey, THREAD_LINK_ERROR_I18N_PARAMS)}
    </InlineAlert>,
    document.body,
  );
}
