/**
 * 新建任务名称确认弹窗：确认名称后再打开空画布（不落盘）。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { INPUT_CLASS } from "./fieldStyles";

export function TaskCreateNameModal({
  onConfirm,
  onCancel,
}: {
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("tasks");
  const [name, setName] = useState("");

  useEffect(() => {
    setName("");
  }, []);

  const confirm = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <ModalShell
      title={t("action.create")}
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-4 py-2 text-body text-fg-muted hover:text-fg transition-colors"
          >
            {t("action.cancel")}
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!name.trim()}
            className="rounded-lg bg-task-accent px-4 py-2 text-body font-medium text-on-accent
                       hover:bg-task-accent-hover transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("action.create")}
          </button>
        </>
      }
    >
      <label className="mb-1 block text-caption font-medium text-fg-muted">{t("form.name")}</label>
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") confirm();
          if (e.key === "Escape") onCancel();
        }}
        placeholder={t("form.namePlaceholder")}
        className={INPUT_CLASS}
      />
    </ModalShell>
  );
}
