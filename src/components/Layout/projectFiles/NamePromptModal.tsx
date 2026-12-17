import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";

/**
 * 通用命名输入模态：用于新建文件 / 新建文件夹 / 重命名。
 *
 * 受控于 `ProjectFilePanel` 的 `prompt` 状态；`initial` 用于重命名预填并选中。
 */
export function NamePromptModal({
  title,
  placeholder,
  initial,
  onConfirm,
  onCancel,
}: {
  title: string;
  placeholder: string;
  initial: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("workspace");
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);

  const confirm = () => {
    const trimmed = value.trim();
    if (trimmed) onConfirm(trimmed);
  };

  return (
    <AppModal variant="compact" onClose={onCancel}>
      <AppModalHeader title={title} closeLabel={t("files.menu.cancel")} />
      <AppModalBody>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") confirm();
          }}
          placeholder={placeholder}
          className={`${FIELD_TEXT_INPUT_CLASS} rounded-lg px-3`}
        />
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("files.menu.cancel")}
        </button>
        <button
          type="button"
          onClick={confirm}
          disabled={!value.trim()}
          className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("files.menu.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
