import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { ModalShell } from "../../shared/ui/ModalShell";
import { BUNDLE_NAME_MAX_CHARS } from "./skillBundleConstants";

interface BundleNameFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}

/** 合集名输入框（新建合集、改名共用）；长度上限与宿主一致。 */
export function BundleNameField({ value, onChange, onSubmit }: BundleNameFieldProps) {
  const { t } = useTranslation("skills");
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-caption text-fg-muted">
        {t("bundle.merge.nameLabel")}
      </label>
      <input
        id={id}
        autoFocus
        value={value}
        maxLength={BUNDLE_NAME_MAX_CHARS}
        placeholder={t("bundle.merge.namePlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
        className={FIELD_TEXT_INPUT_CLASS}
      />
    </div>
  );
}

interface BundleRenameDialogProps {
  currentName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (name: string) => void;
}

export function BundleRenameDialog({
  currentName,
  busy,
  onCancel,
  onConfirm,
}: BundleRenameDialogProps) {
  const { t } = useTranslation("skills");
  const [name, setName] = useState(currentName);
  const trimmed = name.trim();
  const canSave = !busy && trimmed.length > 0 && trimmed !== currentName;
  const submit = () => {
    if (canSave) onConfirm(trimmed);
  };

  return (
    <ModalShell
      title={t("bundle.rename.title")}
      onClose={onCancel}
      footer={
        <>
          <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel} disabled={busy}>
            {t("uninstall.cancel")}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            onClick={submit}
            disabled={!canSave}
          >
            {t("bundle.rename.confirm")}
          </ActionButton>
        </>
      }
    >
      <BundleNameField value={name} onChange={setName} onSubmit={submit} />
    </ModalShell>
  );
}
