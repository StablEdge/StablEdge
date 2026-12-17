/**
 * 模板参数：默认值与校验（纯函数）。错误一律返回 `tasks` namespace 文案键。
 */
import { NOTIFY_TARGET_KIND, TEMPLATE_URL_PROTOCOLS, VAR_REF_OPEN } from "./constants";
import { isRemoteTarget } from "./types";
import type {
  TaskTemplate,
  TemplateParamSpec,
  TemplateParamValue,
  TemplateParamValues,
} from "./types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const INTEGER_RE = /^-?\d+$/;
const NUMBER_RE = /^-?\d+(\.\d+)?$/;

export const PARAM_ERROR = {
  REQUIRED: "template.error.required",
  TOO_LONG: "template.error.tooLong",
  TIME: "template.error.time",
  INTEGER: "template.error.integer",
  NUMBER: "template.error.number",
  RANGE: "template.error.range",
  URL: "template.error.url",
  ENUM: "template.error.enum",
  TARGET: "template.error.target",
  VAR_REF: "template.error.varRef",
} as const;

export function defaultParamValues(template: TaskTemplate, t: Translate): TemplateParamValues {
  const values: TemplateParamValues = {};
  for (const param of template.params) {
    if (param.type === "notifyTarget") {
      values[param.id] = { kind: NOTIFY_TARGET_KIND.LOCAL };
    } else {
      values[param.id] = param.default ?? (param.defaultKey ? t(param.defaultKey) : "");
    }
  }
  return values;
}

function validateTarget(value: TemplateParamValue | undefined): string | null {
  if (typeof value !== "object") return PARAM_ERROR.TARGET;
  if (value.kind === NOTIFY_TARGET_KIND.LOCAL) return null;
  if (!isRemoteTarget(value)) return PARAM_ERROR.TARGET;
  const filled = [value.provider, value.accountId, value.peerId].every((v) => v.trim() !== "");
  return filled ? null : PARAM_ERROR.TARGET;
}

function inRange(param: TemplateParamSpec, numeric: number): boolean {
  return (
    (param.min === undefined || numeric >= param.min) &&
    (param.max === undefined || numeric <= param.max)
  );
}

function validateUrl(text: string): string | null {
  try {
    return TEMPLATE_URL_PROTOCOLS.includes(new URL(text).protocol) ? null : PARAM_ERROR.URL;
  } catch {
    return PARAM_ERROR.URL;
  }
}

/** 单个参数校验；`null` = 通过。 */
export function validateParam(
  param: TemplateParamSpec,
  value: TemplateParamValue | undefined,
): string | null {
  if (param.type === "notifyTarget") return validateTarget(value);
  if (typeof value !== "string" && value !== undefined) return PARAM_ERROR.REQUIRED;
  const text = (value ?? "").trim();
  if (!text) return param.required ? PARAM_ERROR.REQUIRED : null;
  if (param.maxLength !== undefined && text.length > param.maxLength) return PARAM_ERROR.TOO_LONG;
  // 用户输入原样写进节点配置；`{{` 会被 runner 当成变量引用解析，运行时才炸。
  if (text.includes(VAR_REF_OPEN)) return PARAM_ERROR.VAR_REF;
  switch (param.type) {
    case "time":
      return TIME_RE.test(text) ? null : PARAM_ERROR.TIME;
    case "integer":
      if (!INTEGER_RE.test(text)) return PARAM_ERROR.INTEGER;
      return inRange(param, Number(text)) ? null : PARAM_ERROR.RANGE;
    case "number":
      if (!NUMBER_RE.test(text)) return PARAM_ERROR.NUMBER;
      return inRange(param, Number(text)) ? null : PARAM_ERROR.RANGE;
    case "url":
      return validateUrl(text);
    case "enum":
      return param.options?.some((option) => option.value === text) ? null : PARAM_ERROR.ENUM;
    default:
      return null;
  }
}

/** 全量校验：返回 参数 id → 错误文案键；空对象 = 全部通过。 */
export function validateParams(
  template: TaskTemplate,
  values: TemplateParamValues,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const param of template.params) {
    const error = validateParam(param, values[param.id]);
    if (error) errors[param.id] = error;
  }
  return errors;
}

export function paramText(values: TemplateParamValues, id: string): string {
  const value = values[id];
  return typeof value === "string" ? value.trim() : "";
}
