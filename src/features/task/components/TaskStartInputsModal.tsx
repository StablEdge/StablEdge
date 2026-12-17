import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StartFieldDef } from "../../../types/workflow";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { initialStartInputValues, startFieldIsValid } from "./startInputs";
import { TaskStartInputsForm } from "./TaskStartInputsForm";

export function TaskStartInputsModal({
  fields,
  onConfirm,
  onCancel,
}: {
  fields: StartFieldDef[];
  onConfirm: (values: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("tasks");
  const [values, setValues] = useState(() => initialStartInputValues(fields));
  const valid = useMemo(
    () => fields.every((field) => startFieldIsValid(field, values[field.id])),
    [fields, values],
  );

  return (
    <ModalShell
      title={t("startInputs.title")}
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-4 py-2 text-body text-fg-muted hover:text-fg"
          >
            {t("action.cancel")}
          </button>
          <button
            type="button"
            disabled={!valid}
            onClick={() => valid && onConfirm(values)}
            className="rounded-lg bg-task-accent px-4 py-2 text-body font-medium text-on-accent hover:bg-task-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("action.run")}
          </button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col overflow-y-auto">
        <TaskStartInputsForm
          fields={fields}
          values={values}
          onChange={(id, value) => setValues((current) => ({ ...current, [id]: value }))}
        />
      </div>
    </ModalShell>
  );
}
