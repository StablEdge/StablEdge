/**
 * 按模板参数 schema 渲染表单（展示组件只收 props；校验结果由调用方传入）。
 */
import { useTranslation } from "react-i18next";
import { INPUT_CLASS, LABEL_CLASS } from "../components/fieldStyles";
import { NOTIFY_TARGET_KIND } from "./constants";
import { NotifyTargetField } from "./NotifyTargetField";
import type { TemplateParamSpec, TemplateParamValue, TemplateParamValues } from "./types";
import {
  TEMPLATE_FIELD_ERROR_CLASS,
  TEMPLATE_FIELD_HINT_CLASS,
  TEMPLATE_TEXTAREA_ROWS,
} from "./uiConstants";

const INPUT_TYPE_BY_PARAM: Partial<Record<TemplateParamSpec["type"], string>> = {
  time: "time",
  integer: "number",
  number: "number",
  url: "url",
};

function ParamInput({
  param,
  value,
  onChange,
}: {
  param: TemplateParamSpec;
  value: TemplateParamValue | undefined;
  onChange: (value: TemplateParamValue) => void;
}) {
  const { t } = useTranslation("tasks");
  if (param.type === "notifyTarget") {
    const target = typeof value === "object" ? value : { kind: NOTIFY_TARGET_KIND.LOCAL };
    return <NotifyTargetField value={target} onChange={onChange} />;
  }
  const text = typeof value === "string" ? value : "";
  if (param.type === "enum") {
    return (
      <select value={text} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS}>
        {(param.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {t(option.labelKey)}
          </option>
        ))}
      </select>
    );
  }
  if (param.type === "textarea") {
    return (
      <textarea
        value={text}
        rows={TEMPLATE_TEXTAREA_ROWS}
        maxLength={param.maxLength}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT_CLASS} resize-y`}
      />
    );
  }
  return (
    <input
      type={INPUT_TYPE_BY_PARAM[param.type] ?? "text"}
      value={text}
      min={param.min}
      max={param.max}
      step={param.type === "number" ? "any" : undefined}
      maxLength={param.maxLength}
      onChange={(e) => onChange(e.target.value)}
      className={INPUT_CLASS}
    />
  );
}

export function TemplateParamsForm({
  params,
  values,
  errors,
  onChange,
}: {
  params: TemplateParamSpec[];
  values: TemplateParamValues;
  /** 参数 id → 错误文案键。 */
  errors: Record<string, string>;
  onChange: (id: string, value: TemplateParamValue) => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      {params.map((param) => (
        <div key={param.id}>
          <label className={LABEL_CLASS}>
            {t(param.labelKey)}
            {param.required && <span className="ml-0.5 text-danger">*</span>}
          </label>
          <ParamInput
            param={param}
            value={values[param.id]}
            onChange={(value) => onChange(param.id, value)}
          />
          {param.hintKey && <p className={TEMPLATE_FIELD_HINT_CLASS}>{t(param.hintKey)}</p>}
          {errors[param.id] && (
            <p role="alert" className={TEMPLATE_FIELD_ERROR_CLASS}>
              {t(errors[param.id], { min: param.min, max: param.max, max_length: param.maxLength })}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
