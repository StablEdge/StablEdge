/**
 * 把核心 provider-types 里的表单 schema 摊成界面字段（只处理字符串 / 整数 / 布尔 / 枚举这几种平铺字段）。
 * 按 schema 渲染，不按供应商写分支：哪些字段要填、默认值、占位符、校验都来自核心。
 */
import type { MeFormSchema, MeProviderType, MeSchemaProperty } from "./meCoreTypes";

export const ME_SCHEMA_GROUP_BASIC = "basic";
/** 不用 Key 的鉴权方式（自部署语音等）。 */
export const ME_AUTH_STYLE_NONE = "none";

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MODEL_ID_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const PROVIDER_ID_MAX = 64;
const MODEL_ID_MAX = 100;

export interface MeField {
  name: string;
  kind: "string" | "integer" | "boolean" | "enum";
  required: boolean;
  property: MeSchemaProperty;
}

function kindOf(property: MeSchemaProperty): MeField["kind"] | null {
  if (property.enum?.length) return "enum";
  const types = Array.isArray(property.type) ? property.type : [property.type];
  if (types.includes("string")) return "string";
  if (types.includes("integer")) return "integer";
  if (types.includes("boolean")) return "boolean";
  return null;
}

/** schema 里 `x-group` 为 basic 或必填的字段，按 `x-order` 排；只读字段不进表单。 */
export function basicFields(schema: MeFormSchema | undefined): MeField[] {
  const required = new Set(schema?.required ?? []);
  return Object.entries(schema?.properties ?? {})
    .filter(
      ([name, property]) =>
        !property.readOnly && (property["x-group"] === ME_SCHEMA_GROUP_BASIC || required.has(name)),
    )
    .map(([name, property]) => ({
      name,
      kind: kindOf(property),
      required: required.has(name),
      property,
    }))
    .filter((field): field is MeField => field.kind !== null)
    .sort((a, b) => (a.property["x-order"] ?? 0) - (b.property["x-order"] ?? 0));
}

/** 模型表单里第一个字符串字段 = 上游模型名（LLM 是 provider_model_name，语音是 provider_model）。 */
export function upstreamModelField(type: MeProviderType | undefined): MeField | null {
  return basicFields(type?.model_schema).find((field) => field.kind === "string") ?? null;
}

/** 表单值 → `config` 对象：空串不发（交给核心取默认），整数转数字，布尔原样。 */
export function configFromValues(
  fields: MeField[],
  values: Record<string, string | boolean>,
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === "boolean") {
      if (typeof value === "boolean") config[field.name] = value;
    } else if (typeof value === "string" && value.trim()) {
      config[field.name] = field.kind === "integer" ? Number(value.trim()) : value.trim();
    }
  }
  return config;
}

export function needsKey(type: MeProviderType | undefined): boolean {
  return type?.default_auth_style !== ME_AUTH_STYLE_NONE;
}

/** 由类型名推一个不重名的供应商标识（`deepseek`、`deepseek-2`…）。 */
export function suggestProviderId(type: string, taken: ReadonlySet<string>): string {
  const base =
    type
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, PROVIDER_ID_MAX - 4) || "provider";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 由上游模型名推模型标识：只留核心允许的字符。 */
export function suggestModelId(upstream: string): string {
  return upstream
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, "-")
    .slice(0, MODEL_ID_MAX);
}

export const isValidProviderId = (value: string) => PROVIDER_ID_RE.test(value);
export const isValidModelId = (value: string) => MODEL_ID_RE.test(value);

/** 422 的请求体路径（`/config/base_url`、`/id`）→ 表单字段名。 */
export function fieldOfIssuePath(path: string | undefined): string | null {
  if (!path) return null;
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "config" && parts[1]) return parts[1];
  return parts[0] ?? null;
}
