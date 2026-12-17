import { useEffect, useRef, type ReactNode } from "react";
import { Trash2 } from "./icons";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "./AppModal";
import {
  DANGER_CANCEL_BUTTON_CLASS,
  DANGER_CONFIRM_BUTTON_CLASS,
  DANGER_DIALOG_WIDTH_CLASS,
  DANGER_ICON_TILE_CLASS,
  DANGER_TITLE_ICON_SIZE,
} from "./dangerConfirmConstants";
import { InlineAlert } from "./InlineAlert";

export interface DangerConfirmDialogProps {
  /** 问句，如「立即清理过期的产出文件？」。 */
  title: string;
  /** 写清删什么；数量、路径等关键信息放在这里。 */
  body?: ReactNode;
  /** 单独写一句「不能恢复。」；正文已用列表写明「不能撤销」的调用方传 false。默认 true。 */
  irreversible?: boolean;
  /** 什么不受影响，如「对话记录、聊天附件和插件数据不受影响。」 */
  unaffected?: ReactNode;
  /** 正文之后的补充内容（分项列表、警告条等）。 */
  children?: ReactNode;
  /** 动作动词：「清理」「删除」「清空」…… */
  confirmLabel: string;
  /** 缺省为通用的「取消」。 */
  cancelLabel?: string;
  /** 进行中：两个按钮都禁用，遮罩 / Esc 不能关。 */
  busy?: boolean;
  /** 操作失败的原因，显示在按钮上方。 */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}

/**
 * 不可恢复操作的统一确认框（L13）：标题带红色垃圾桶，正文依次是删什么、「不能恢复。」、
 * 什么不受影响；「取消」默认聚焦（Enter 不会误删），Esc 等于取消，红底按钮是唯一的确认入口。
 * 不带右上角关闭钮，只有「取消」和动作两个按钮。
 */
export function DangerConfirmDialog({
  title,
  body,
  irreversible = true,
  unaffected,
  children,
  confirmLabel,
  cancelLabel,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
  testId,
}: DangerConfirmDialogProps) {
  const { t } = useTranslation("common");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelText = cancelLabel ?? t("action.cancel");

  // 弹窗壳在自己的 effect 里聚焦整张卡片（子组件的 effect 先跑），所以等这一轮 effect 都跑完
  // 再把焦点交给「取消」；壳记下的「打开前的焦点」仍是触发按钮，关闭后照常还回去。
  useEffect(() => {
    queueMicrotask(() => cancelRef.current?.focus());
  }, []);

  return (
    <AppModal
      variant="compact"
      widthClassName={DANGER_DIALOG_WIDTH_CLASS}
      onClose={onCancel}
      dismissible={!busy}
    >
      <div data-testid={testId} className="contents">
        <AppModalHeader
          title={title}
          showClose={false}
          icon={
            <span className={DANGER_ICON_TILE_CLASS}>
              <Trash2 size={DANGER_TITLE_ICON_SIZE} />
            </span>
          }
        />
        <AppModalBody className="space-y-3">
          {body ? <p className="break-words text-body text-fg-secondary">{body}</p> : null}
          {irreversible ? (
            <p className="text-body font-medium text-danger">{t("dangerConfirm.irreversible")}</p>
          ) : null}
          {unaffected ? <p className="text-caption text-fg-muted">{unaffected}</p> : null}
          {children}
        </AppModalBody>
        {error ? (
          <div className="px-5">
            <InlineAlert tone="danger" role="alert">
              {error}
            </InlineAlert>
          </div>
        ) : null}
        <AppModalFooter>
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className={DANGER_CANCEL_BUTTON_CLASS}
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={DANGER_CONFIRM_BUTTON_CLASS}
          >
            {confirmLabel}
          </button>
        </AppModalFooter>
      </div>
    </AppModal>
  );
}
