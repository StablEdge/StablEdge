import { AlertTriangle, FolderInput } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";

/**
 * 确认模态。默认为危险操作样式（删除：红色按钮 + 警告图标）；传入
 * `danger={false}` 切换为中性操作样式（如移动：品牌色按钮 + 移动图标），
 * `confirmLabel` 自定义确认按钮文案。
 */
export function ConfirmModal({
  title,
  message,
  onConfirm,
  onCancel,
  confirmLabel,
  danger = true,
  confirming = false,
}: {
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  danger?: boolean;
  confirming?: boolean;
}) {
  const { t } = useTranslation("workspace");
  const resolvedConfirmLabel = confirmLabel ?? t("files.menu.delete");

  return (
    <AppModal variant="compact" onClose={onCancel} dismissible={!confirming}>
      <AppModalHeader
        title={title}
        icon={
          danger ? (
            <AlertTriangle size={16} className="text-danger" />
          ) : (
            <FolderInput size={16} className="text-brand-500" />
          )
        }
        closeLabel={t("files.menu.cancel")}
      />
      <AppModalBody>
        <p className="break-all text-body text-fg-secondary">{message}</p>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          disabled={confirming}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("files.menu.cancel")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={confirming}
          className={`rounded-lg px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${
            danger ? "bg-danger" : "bg-brand-500"
          }`}
        >
          {resolvedConfirmLabel}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
