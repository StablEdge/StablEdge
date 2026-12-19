/**
 * 表格工具的确认框：大范围改样式（超过 10 万格，稿 1-5）、删除有内容的工作表（稿 8）。
 * 焦点默认在「取消」上，Enter 不会误操作；Esc 也是取消。
 */
import { AlertTriangle, Trash2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { localizeShortcutText } from "../../../i18n/modKey";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import {
  OFFICE_DIALOG_CANCEL_CLASS,
  OFFICE_DIALOG_DANGER_CLASS,
} from "../../office-save/officeDialogStyles";

export const XLSX_CONFIRM_DIALOG_TEST_ID = "xlsx-tools-confirm";

export type XlsxConfirmState = {
  titleKey: string;
  bodyKeys: string[];
  confirmKey: string;
  params?: Record<string, string | number>;
  /** 删除类：危险色按钮带垃圾桶。 */
  danger?: boolean;
  onConfirm: () => void;
};

export function XlsxConfirmDialog({
  state,
  onClose,
}: {
  state: XlsxConfirmState | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  if (!state) return null;
  const confirm = () => {
    onClose();
    state.onConfirm();
  };
  return (
    <AppModal variant="compact" onClose={onClose}>
      <div data-testid={XLSX_CONFIRM_DIALOG_TEST_ID} className="contents">
        <AppModalHeader
          title={t(state.titleKey, state.params)}
          icon={state.danger ? undefined : <AlertTriangle size={16} className="text-warning" />}
          closeLabel={t("office.xlsxTools.cancel")}
        />
        <AppModalBody>
          {state.bodyKeys.map((key, index) => (
            <p
              key={key}
              className={
                index === 0 ? "text-body text-fg-secondary" : "mt-2 text-caption text-fg-muted"
              }
            >
              {localizeShortcutText(t(key, state.params))}
            </p>
          ))}
        </AppModalBody>
        <AppModalFooter>
          <button type="button" autoFocus onClick={onClose} className={OFFICE_DIALOG_CANCEL_CLASS}>
            {t("office.xlsxTools.cancel")}
          </button>
          {state.danger ? (
            <button
              type="button"
              onClick={confirm}
              className={`${OFFICE_DIALOG_DANGER_CLASS} inline-flex items-center gap-1.5`}
            >
              <Trash2 size={13} />
              {t(state.confirmKey, state.params)}
            </button>
          ) : (
            <ActionButton variant={ACTION_BUTTON_VARIANT.PRIMARY} onClick={confirm}>
              {t(state.confirmKey, state.params)}
            </ActionButton>
          )}
        </AppModalFooter>
      </div>
    </AppModal>
  );
}
