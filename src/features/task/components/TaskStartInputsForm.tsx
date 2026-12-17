import { useTranslation } from "react-i18next";
import type { StartFieldDef } from "../../../types/workflow";
import { INPUT_CLASS, LABEL_CLASS } from "./fieldStyles";

export function TaskStartInputsForm({
  fields,
  values,
  onChange,
}: {
  fields: StartFieldDef[];
  values: Record<string, unknown>;
  onChange: (id: string, value: unknown) => void;
}) {
  const { t } = useTranslation("tasks");

  return (
    <div className="flex flex-col gap-3">
      {fields.map((field) => (
        <label key={field.id} className="block">
          <span className={LABEL_CLASS}>
            {field.label || field.id}
            {field.required ? " *" : ""}
          </span>
          {field.type === "paragraph" ? (
            <textarea
              value={String(values[field.id] ?? "")}
              maxLength={field.maxLength}
              placeholder={field.placeholder}
              onChange={(event) => onChange(field.id, event.target.value)}
              rows={4}
              className={`${INPUT_CLASS} resize-y`}
            />
          ) : field.type === "select" ? (
            <select
              value={String(values[field.id] ?? "")}
              onChange={(event) => onChange(field.id, event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{t("startInputs.selectPlaceholder")}</option>
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : field.type === "checkbox" ? (
            <input
              type="checkbox"
              checked={values[field.id] === true}
              onChange={(event) => onChange(field.id, event.target.checked)}
              className="h-4 w-4 rounded border-line"
            />
          ) : (
            <input
              type={field.type === "number" ? "number" : "text"}
              value={String(values[field.id] ?? "")}
              maxLength={field.maxLength}
              placeholder={field.placeholder}
              onChange={(event) =>
                onChange(
                  field.id,
                  field.type === "number" && event.target.value !== ""
                    ? Number(event.target.value)
                    : event.target.value,
                )
              }
              className={INPUT_CLASS}
            />
          )}
        </label>
      ))}
    </div>
  );
}
