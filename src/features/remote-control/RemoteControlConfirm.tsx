import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  RC_DANGER_SOLID_BUTTON_CLASS,
} from "./remoteControlStyles";

/**
 * 远端控制页的确认框（UI 稿 11-06）：关总开关、改成「完全操作」、删除渠道、移除设备共用。
 *
 * 危险操作是普通确认：不要求手输名称（11-08 用户反馈手打随机账号 ID 太不方便），
 * 打开时焦点落在「取消」上，回车不会误删。只用 token 语义类；危险操作的确认按钮是红底。
 */
export function RemoteControlConfirm({
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger = false,
  busy = false,
  meta,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /** 标题栏右侧的小字（如倒计时）。 */
  meta?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("kb");
  return (
    <AppModal variant="compact" onClose={onCancel} dismissible={!busy}>
      <AppModalHeader title={title} meta={meta} closeLabel={t("channel.mobile.cancel")} />
      <AppModalBody>
        <div className="space-y-3 text-body text-fg-secondary">{body}</div>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          disabled={busy}
          autoFocus={danger}
          onClick={onCancel}
          className={CHAT_BUTTON_GHOST_CLASS}
        >
          {cancelLabel ?? t("channel.mobile.cancel")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={danger ? RC_DANGER_SOLID_BUTTON_CLASS : CHAT_BUTTON_PRIMARY_CLASS}
        >
          {confirmLabel}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
