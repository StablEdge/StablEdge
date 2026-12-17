/**
 * DAB `GET /models` 响应解析（从 `modelStore.loadModels` 拆出）：模型目录与后继声明 `model_successors`。
 *
 * 后继声明（对齐稿 v1.1 §1）：`[{from_model_key, to_model_key}]`，可缺省 / null / 空数组 = 没有声明。
 * 服务端已展平多跳，桌面只跟 1 跳；to 为空、等于 from、或不在本次 `models` 里都当没声明。
 * 纯数据处理，不写任何供应商名或模型名。
 */
import type {
  ChatModel,
  ModelBrand,
  ModelPricing,
  ModelSource,
  ThinkingCaps,
  ThinkingEffort,
} from "./modelCatalog";
import { isAutoModelKey } from "./modelCatalog";

export interface CatalogModelWire {
  model_key: string;
  display_name: string;
  description?: string;
  icon?: string;
  access_scope?: string;
  auto_naming?: boolean;
  /** 模态（public-models 同名字段）；给了且不是 llm = 不能对话。 */
  modality?: string | null;
  thinking_effort?: ThinkingEffort | null;
  thinking_efforts?: ThinkingEffort[] | null;
  capabilities?: {
    /** P-013：模型族品牌 `{id, name} | null`（MH 对齐稿 §2.2，MH 85b4c6f 起在 capabilities 里）。 */
    brand?: unknown;
    pricing?: ModelPricing;
    is_multimodal?: boolean;
    provider_model_name?: string;
    /** null = 不知道。 */
    context_window_tokens?: number | null;
    /** 能不能对话（P-034，MH 12-14 对齐）；缺省 = true，只有 false 才算不能。 */
    chat?: boolean | null;
    /** 能不能调工具（P-038）；缺省 = true，只有 false 才算不能。 */
    tools?: boolean | null;
    modality?: string | null;
    access_scope?: string;
    auto_naming?: boolean;
    /** 思考能力扁平字段（和 DAB 同名同位置）；缺省 / null = 不知道。 */
    has_thinking?: boolean | null;
    supports_thinking_disabled?: boolean | null;
    default_thinking?: boolean | null;
    /** 目前只有 Me 的本地目录下发；`{provider_id, provider_name, host}`，host 只有主机名。 */
    source?: Record<string, unknown> | null;
    /** P-013：总是数组，空 = 不能选时长。 */
    prompt_cache_ttls?: unknown;
    prompt_cache_ttl_default?: unknown;
  };
}

interface ModelSuccessorWire {
  from_model_key?: unknown;
  to_model_key?: unknown;
}

/** `/api/v1/desktop/models` 响应体（只列桌面读取的字段）。 */
export interface ModelCatalogResponse {
  models?: CatalogModelWire[];
  model_successors?: ModelSuccessorWire[] | null;
}

export interface ParsedModelCatalog {
  models: ChatModel[];
  /** 已下架 / 不可调用的 key → 接替它的 key（保证在 `models` 里）。 */
  successors: Record<string, string>;
}

function mapModel(m: CatalogModelWire): ChatModel {
  const modelKey = m.model_key.trim();
  const thinkingEfforts = m.thinking_efforts || undefined;
  const defaultThinkingEffortId =
    m.thinking_effort?.id || thinkingEfforts?.find((effort) => effort.is_default)?.id;
  return {
    key: modelKey,
    label: m.display_name,
    description: m.description || "",
    icon: m.icon || modelKey,
    displayName: m.display_name || modelKey,
    thinkingEfforts,
    defaultThinkingEffortId,
    pricing: m.capabilities?.pricing,
    isMultimodal: m.capabilities?.is_multimodal,
    providerModelName: m.capabilities?.provider_model_name,
    contextWindowTokens: positiveInt(m.capabilities?.context_window_tokens),
    accessScope: m.access_scope ?? m.capabilities?.access_scope,
    autoNaming: m.auto_naming ?? m.capabilities?.auto_naming,
    thinking: thinkingCapsOf(m.capabilities),
    source: sourceOf(m.capabilities?.source),
    ...cacheTtlsOf(m.capabilities?.prompt_cache_ttls, m.capabilities?.prompt_cache_ttl_default),
    brand: brandOf(m.capabilities?.brand),
    ...(declaresNoChat(m) ? { chatCapable: false } : {}),
    ...(m.capabilities?.tools === false ? { toolCapable: false } : {}),
  };
}

/** 能对话的模型模态（和 Me 本地核心目录、sidecar `model_catalog` 同一口径）。 */
const CHAT_MODALITY = "llm";

/**
 * 目录明确声明不能对话：`capabilities.chat === false`，或给了模态且不是 llm。没声明一律不算；
 * 输出上限不当暗号（维护者 12-14 定）。
 */
function declaresNoChat(m: CatalogModelWire): boolean {
  if (m.capabilities?.chat === false) return true;
  const modality = nonEmptyText(m.modality ?? m.capabilities?.modality)?.toLowerCase();
  return modality !== undefined && modality !== CHAT_MODALITY;
}

const nonEmptyText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** 品牌：id 统一小写；id 或 name 缺一个就当不知道。 */
function brandOf(raw: unknown): ModelBrand | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { id, name } = raw as Record<string, unknown>;
  const brandId = nonEmptyText(id)?.toLowerCase();
  const brandName = nonEmptyText(name);
  return brandId && brandName ? { id: brandId, name: brandName } : undefined;
}

/** 缓存时长：不是数组就当没给；默认值不在数组里就丢掉。 */
function cacheTtlsOf(
  raw: unknown,
  rawDefault: unknown,
): Pick<ChatModel, "promptCacheTtls" | "promptCacheTtlDefault"> {
  if (!Array.isArray(raw)) return {};
  const ttls = raw.map(nonEmptyText).filter((ttl): ttl is string => ttl !== undefined);
  const fallback = nonEmptyText(rawDefault);
  return {
    promptCacheTtls: ttls,
    promptCacheTtlDefault: fallback && ttls.includes(fallback) ? fallback : undefined,
  };
}

/** 上下文窗口：null / 缺省 / 非正数都算不知道（undefined）。 */
function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 只留非空字符串；一个都没有就是 undefined。 */
function sourceOf(raw: unknown): ModelSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const s = raw as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const out: ModelSource = {
    providerId: text(s.provider_id),
    providerName: text(s.provider_name),
    host: text(s.host),
  };
  return out.providerId || out.providerName || out.host ? out : undefined;
}

/** wire 扁平字段 → 内部驼峰键。 */
const THINKING_CAP_FIELDS = [
  ["has_thinking", "supported"],
  ["supports_thinking_disabled", "canDisable"],
  ["default_thinking", "defaultOn"],
] as const;

/** 只留布尔值的键；一个都没有就是 undefined（照现状）。不认 thinking_forced。 */
function thinkingCapsOf(raw: unknown): ThinkingCaps | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const source = raw as Record<string, unknown>;
  const caps: ThinkingCaps = {};
  for (const [wire, key] of THINKING_CAP_FIELDS) {
    const value = source[wire];
    if (typeof value === "boolean") caps[key] = value;
  }
  return Object.keys(caps).length ? caps : undefined;
}

const wireKey = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** 解析后继声明；形状不对的条目丢掉，同一个 from 只认第一条。 */
export function parseModelSuccessors(
  raw: unknown,
  models: readonly { key: string }[],
): Record<string, string> {
  if (!Array.isArray(raw)) return {};
  const visible = new Set(models.map((model) => model.key));
  const successors: Record<string, string> = {};
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { from_model_key: fromRaw, to_model_key: toRaw } = entry as ModelSuccessorWire;
    const from = wireKey(fromRaw);
    const to = wireKey(toRaw);
    if (!from || !to || from === to || !visible.has(to) || from in successors) continue;
    successors[from] = to;
  }
  return successors;
}

/** 目录响应 → 桌面模型列表（去掉 `auto` 与空 key）与后继声明。 */
export function parseModelCatalog(
  data: ModelCatalogResponse | null | undefined,
): ParsedModelCatalog {
  const models = (data?.models ?? [])
    .filter((model) => {
      const key = typeof model?.model_key === "string" ? model.model_key.trim() : "";
      return key && !isAutoModelKey(key);
    })
    .map(mapModel);
  return { models, successors: parseModelSuccessors(data?.model_successors, models) };
}
