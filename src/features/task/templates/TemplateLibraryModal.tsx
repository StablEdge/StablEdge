/**
 * 任务模板库弹窗：目录 → 参数表单 → 启用前确认 → `task_save`。
 *
 * 用户点「确认启用」之前不落盘；落盘只走现有 `task_save`，之后停用 / 改参数走任务
 * 列表的 `toggleEnabled` 与画布保存，同一条路径。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import type { TaskDefinition } from "../types";
import { BUILTIN_TEMPLATES } from "./catalog";
import { instantiateTemplate, TemplateParamsError } from "./instantiate";
import { defaultParamValues } from "./params";
import { saveTemplateTask } from "./saveTemplateTask";
import { TemplateCard } from "./TemplateCard";
import { TemplateConfirm } from "./TemplateConfirm";
import { TemplateParamsForm } from "./TemplateParamsForm";
import type { TaskTemplate, TemplateParamValue, TemplateParamValues } from "./types";
import {
  TEMPLATE_GRID_CLASS,
  TEMPLATE_MODAL_WIDTH_CLASS,
  TEMPLATE_SECONDARY_BUTTON_CLASS,
} from "./uiConstants";

const PRIMARY_BUTTON_CLASS =
  "rounded-lg bg-brand px-4 py-2 text-body font-medium text-on-accent transition-colors " +
  "hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50";

type Step =
  | { kind: "catalog" }
  | { kind: "params"; template: TaskTemplate }
  | { kind: "confirm"; template: TaskTemplate; definition: TaskDefinition };

export function TemplateLibraryModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  /** 落盘成功后回调（调用方刷新任务列表）。 */
  onCreated: (definition: TaskDefinition) => void;
}) {
  const { t } = useTranslation("tasks");
  const [step, setStep] = useState<Step>({ kind: "catalog" });
  const [values, setValues] = useState<TemplateParamValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const pick = (template: TaskTemplate) => {
    setValues(defaultParamValues(template, t));
    setErrors({});
    setSaveError(null);
    setStep({ kind: "params", template });
  };

  const review = (template: TaskTemplate) => {
    try {
      setStep({
        kind: "confirm",
        template,
        definition: instantiateTemplate(template, values, { t }),
      });
      setErrors({});
    } catch (error) {
      if (error instanceof TemplateParamsError) setErrors(error.errors);
      else setSaveError(error instanceof Error ? error.message : String(error));
    }
  };

  const confirm = async (definition: TaskDefinition) => {
    setSaving(true);
    setSaveError(null);
    try {
      await saveTemplateTask(definition);
      onCreated(definition);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const title =
    step.kind === "catalog"
      ? t("template.libraryTitle")
      : step.kind === "params"
        ? t(step.template.nameKey)
        : t("template.confirm.title");

  const footer =
    step.kind === "catalog" ? null : (
      <>
        <button
          type="button"
          onClick={() =>
            setStep(
              step.kind === "confirm"
                ? { kind: "params", template: step.template }
                : { kind: "catalog" },
            )
          }
          className={TEMPLATE_SECONDARY_BUTTON_CLASS}
        >
          {t("template.back")}
        </button>
        {step.kind === "params" ? (
          <button
            type="button"
            onClick={() => review(step.template)}
            className={PRIMARY_BUTTON_CLASS}
          >
            {t("template.next")}
          </button>
        ) : (
          <button
            type="button"
            disabled={saving}
            onClick={() => void confirm(step.definition)}
            className={PRIMARY_BUTTON_CLASS}
          >
            {t(saving ? "action.saving" : "template.confirm.enable")}
          </button>
        )}
      </>
    );

  return (
    <ModalShell
      title={title}
      onClose={onClose}
      footer={footer}
      maxWidthClass={TEMPLATE_MODAL_WIDTH_CLASS}
      dismissible={!saving}
    >
      {saveError && (
        <InlineAlert tone="danger" role="alert" className="mb-3">
          <span className="break-all">{saveError}</span>
        </InlineAlert>
      )}
      {step.kind === "catalog" && (
        <div className="flex flex-col gap-3">
          <p className="text-caption text-fg-muted">{t("template.libraryHint")}</p>
          <div className={TEMPLATE_GRID_CLASS}>
            {BUILTIN_TEMPLATES.map((template) => (
              <TemplateCard key={template.id} template={template} onSelect={() => pick(template)} />
            ))}
          </div>
        </div>
      )}
      {step.kind === "params" && (
        <div className="flex flex-col gap-3">
          <p className="text-caption text-fg-muted">{t(step.template.descriptionKey)}</p>
          <TemplateParamsForm
            params={step.template.params}
            values={values}
            errors={errors}
            onChange={(id: string, value: TemplateParamValue) =>
              setValues((prev) => ({ ...prev, [id]: value }))
            }
          />
        </div>
      )}
      {step.kind === "confirm" && <TemplateConfirm definition={step.definition} />}
    </ModalShell>
  );
}
