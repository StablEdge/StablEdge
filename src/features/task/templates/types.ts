/**
 * 任务模板资源的 schema 类型与守卫。
 *
 * 模板资源是仓库内置 JSON（`builtin/*.json`），由前端 import 打进包里；加载时一律当
 * `unknown` 用守卫缩窄，字段不全的模板直接丢弃，不进卡片目录。
 */
import { TEMPLATE_TOKEN_COST } from "./constants";

export type TemplateParamType =
  | "text"
  | "textarea"
  | "time"
  | "integer"
  | "number"
  | "url"
  | "enum"
  | "notifyTarget";

const PARAM_TYPES: readonly TemplateParamType[] = [
  "text",
  "textarea",
  "time",
  "integer",
  "number",
  "url",
  "enum",
  "notifyTarget",
];

export interface TemplateParamOption {
  value: string;
  labelKey: string;
  /** `$text[id]` 占位符的替换文本（如比较符号）；缺省用 value。 */
  display?: string;
}

export interface TemplateParamSpec {
  id: string;
  type: TemplateParamType;
  labelKey: string;
  hintKey?: string;
  required: boolean;
  /** 字面默认值（数字 / 时间 / 枚举值）。 */
  default?: string;
  /** 文案类默认值走 i18n。 */
  defaultKey?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: TemplateParamOption[];
  /** notifyTarget：要被替换成本机通知 / 远端渠道的 notify 节点 id。 */
  nodeId?: string;
}

export type TemplateScheduleSpec =
  | { kind: "interval"; minutesParam: string }
  | { kind: "daily"; timeParam: string }
  | { kind: "monthly"; dayParam: string; leadDaysParam: string; timeParam: string };

export interface TaskTemplate {
  id: string;
  version: number;
  tokenCost: (typeof TEMPLATE_TOKEN_COST)[keyof typeof TEMPLATE_TOKEN_COST];
  /** 模板可能用到的全部权限（实例化后的实际权限是它的子集，由测试守住）。 */
  permissions: string[];
  nameKey: string;
  descriptionKey: string;
  schedule: TemplateScheduleSpec;
  params: TemplateParamSpec[];
  /** TaskGraph 形状，字符串里可含 `$[param]` / `$json[param]` 占位符。 */
  graph: unknown;
}

export interface RemoteTargetValue {
  kind: "remote";
  provider: string;
  accountId: string;
  peerId: string;
}

export type NotifyTargetValue = { kind: "local" } | RemoteTargetValue;

export type TemplateParamValue = string | NotifyTargetValue;
export type TemplateParamValues = Record<string, TemplateParamValue>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNonEmptyString = (value: unknown): value is string => isString(value) && value !== "";
const optionalNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const optionalString = (value: unknown): string | undefined =>
  isString(value) ? value : undefined;

function parseOption(raw: unknown): TemplateParamOption | null {
  if (!isRecord(raw) || !isNonEmptyString(raw.value) || !isNonEmptyString(raw.labelKey)) {
    return null;
  }
  return { value: raw.value, labelKey: raw.labelKey, display: optionalString(raw.display) };
}

function parseParam(raw: unknown): TemplateParamSpec | null {
  if (!isRecord(raw) || !isNonEmptyString(raw.id) || !isNonEmptyString(raw.labelKey)) return null;
  const type = PARAM_TYPES.find((candidate) => candidate === raw.type);
  if (!type) return null;
  const options = Array.isArray(raw.options) ? raw.options.map(parseOption) : undefined;
  if (options?.some((option) => option === null)) return null;
  if (type === "enum" && (!options || options.length === 0)) return null;
  if (type === "notifyTarget" && !isNonEmptyString(raw.nodeId)) return null;
  return {
    id: raw.id,
    type,
    labelKey: raw.labelKey,
    hintKey: optionalString(raw.hintKey),
    required: raw.required === true,
    default: optionalString(raw.default),
    defaultKey: optionalString(raw.defaultKey),
    min: optionalNumber(raw.min),
    max: optionalNumber(raw.max),
    maxLength: optionalNumber(raw.maxLength),
    options: options as TemplateParamOption[] | undefined,
    nodeId: optionalString(raw.nodeId),
  };
}

function parseSchedule(raw: unknown): TemplateScheduleSpec | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "interval" && isNonEmptyString(raw.minutesParam)) {
    return { kind: "interval", minutesParam: raw.minutesParam };
  }
  if (raw.kind === "daily" && isNonEmptyString(raw.timeParam)) {
    return { kind: "daily", timeParam: raw.timeParam };
  }
  if (
    raw.kind === "monthly" &&
    isNonEmptyString(raw.dayParam) &&
    isNonEmptyString(raw.leadDaysParam) &&
    isNonEmptyString(raw.timeParam)
  ) {
    return {
      kind: "monthly",
      dayParam: raw.dayParam,
      leadDaysParam: raw.leadDaysParam,
      timeParam: raw.timeParam,
    };
  }
  return null;
}

/** 守卫：不合 schema 的模板返回 null。 */
export function parseTaskTemplate(raw: unknown): TaskTemplate | null {
  if (!isRecord(raw) || !isNonEmptyString(raw.id)) return null;
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    return null;
  }
  if (raw.tokenCost !== TEMPLATE_TOKEN_COST.NONE) return null;
  if (!Array.isArray(raw.permissions) || !raw.permissions.every(isNonEmptyString)) return null;
  if (!isNonEmptyString(raw.nameKey) || !isNonEmptyString(raw.descriptionKey)) return null;
  const schedule = parseSchedule(raw.schedule);
  if (!schedule || !Array.isArray(raw.params) || !isRecord(raw.graph)) return null;
  const params = raw.params.map(parseParam);
  if (params.some((param) => param === null)) return null;
  return {
    id: raw.id,
    version: raw.version,
    tokenCost: raw.tokenCost,
    permissions: [...raw.permissions],
    nameKey: raw.nameKey,
    descriptionKey: raw.descriptionKey,
    schedule,
    params: params as TemplateParamSpec[],
    graph: raw.graph,
  };
}

export function isRemoteTarget(value: TemplateParamValue | undefined): value is RemoteTargetValue {
  return typeof value === "object" && value.kind === "remote";
}
