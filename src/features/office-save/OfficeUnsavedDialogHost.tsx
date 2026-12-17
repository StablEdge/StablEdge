import { AlertTriangle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import {
  OFFICE_DIALOG_CANCEL_CLASS,
  OFFICE_DIALOG_DANGER_CLASS,
  OFFICE_DIALOG_PRIMARY_CLASS,
} from "./officeDialogStyles";
import { useOfficeUnsavedGuardStore } from "./officeUnsavedGuard";

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * 「有未保存的修改」确认框：保存 / 不保存 / 取消。Office 文档与文本类文件共用（文案不分类型）。
 *
 * 挂在 `AppLayout` 一次（编辑器栏隐藏、分屏多开时都只有一个实例）；确认请求来自
 * 关闭标签或退出应用，同一时刻只有一个请求。
 */
export function OfficeUnsavedDialogHost() {
  const { t } = useTranslation("editor");
  const pending = useOfficeUnsavedGuardStore((s) => s.pending);
  const saving = useOfficeUnsavedGuardStore((s) => s.saving);
  const error = useOfficeUnsavedGuardStore((s) => s.error);
  const save = useOfficeUnsavedGuardStore((s) => s.save);
  const discard = useOfficeUnsavedGuardStore((s) => s.discard);
  const cancel = useOfficeUnsavedGuardStore((s) => s.cancel);
  if (!pending) return null;

  const names = pending.paths.map(fileName);
  return (
    <AppModal variant="compact" onClose={cancel} dismissible={!saving}>
      <AppModalHeader
        title={t("office.unsaved.title")}
        icon={<AlertTriangle size={16} className="text-warning" />}
        closeLabel={t("office.unsaved.cancel")}
      />
      <AppModalBody>
        <p className="text-body text-fg-secondary">
          {names.length === 1
            ? t("office.unsaved.messageOne", { name: names[0] })
            : t("office.unsaved.messageMany", { count: names.length })}
        </p>
        {names.length > 1 && (
          <ul className="mt-2 list-disc pl-5 text-caption text-fg-muted">
            {names.map((name, index) => (
              <li key={`${name}-${index}`} className="break-all">
                {name}
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="mt-2 break-all text-caption text-danger" role="alert">
            {t("office.save.failed", { reason: error })}
          </p>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={cancel}
          disabled={saving}
          className={OFFICE_DIALOG_CANCEL_CLASS}
        >
          {t("office.unsaved.cancel")}
        </button>
        <button
          type="button"
          onClick={discard}
          disabled={saving}
          className={OFFICE_DIALOG_DANGER_CLASS}
        >
          {t("office.unsaved.discard")}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className={OFFICE_DIALOG_PRIMARY_CLASS}
        >
          {saving ? t("office.save.saving") : t("office.unsaved.save")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
