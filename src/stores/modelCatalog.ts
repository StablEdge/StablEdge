/** model-hub 透传的"思考强度"档位（见 desktop /models 响应）。 */
export interface ThinkingEffort {
  id: string;
  display_name: string;
  is_default?: boolean;
}

/**
 * model-hub 下发的五档单价（每百万 token）。字段名与上游 wire 一字不差。
 *
 * 三档细分不是所有模型都有：只有 Anthropic 报缓存写入/读取价，只有推理模型报
 * thoughts 价。缺失时上游省略字段或给 null——两种都当"无此档"，不要当 0，
 * 否则界面会把"未知"画成"免费"。
 */
export interface ModelPricing {
  currency: string;
  price_per_million_input_tokens: string | null;
  price_per_million_output_tokens: string | null;
  price_per_million_thoughts_tokens?: string | null;
  price_per_million_cache_creation_input_tokens?: string | null;
  price_per_million_cache_read_input_tokens?: string | null;
}

export interface ChatModel {
  key: string;
  label: string;
  description?: string;
  icon?: string;
  /**
   * 展示名。model-hub 去重后每个逻辑模型只有一行 `model_key`，思考强度不再
   * 编码进 key，而是经 `thinkingEfforts` 菜单 + 请求里的 `reasoning_effort`
   * 选择。`displayName` 仍用于左栏标题展示。
   */
  displayName: string;
  /** 该模型可选的思考强度档位菜单（级联右栏渲染来源）。空/缺省=无可选档位。 */
  thinkingEfforts?: ThinkingEffort[];
  /** 服务端声明的默认思考强度；用户无显式记忆时用于展示和请求。 */
  defaultThinkingEffortId?: string;
  pricing?: ModelPricing;
  isMultimodal?: boolean;
  providerModelName?: string;
  /** 最大上下文窗口词元数（来自后端 capabilities.context_window_tokens）。 */
  contextWindowTokens?: number;
  /** 访问范围（如 "dedicated"=专属）；来自后端 access_scope，缺省=共享。 */
  accessScope?: string;
  /** model-hub 标记的默认对话起名模型。 */
  autoNaming?: boolean;
  /**
   * 思考能力（P-010）：由目录扁平字段 `capabilities.has_thinking / supports_thinking_disabled /
   * default_thinking` 折成，只带已知的键。缺省 = 不知道，按钮照现状；见 {@link thinkingButtonMode}。
   */
  thinking?: ThinkingCaps;
  /** 模型经哪家服务商调用（P-015，目录 `capabilities.source`）；host 只有主机名。团队版缺省。 */
  source?: ModelSource;
  /** 模型族品牌（P-013，目录 `capabilities.brand`）：图标和选择器分组都只看它，不再按 key 猜。缺省 = 不知道。 */
  brand?: ModelBrand;
  /**
   * 可选的提示词缓存时长（P-013，`capabilities.prompt_cache_ttls`，请求里能直接发的字面量）。
   * 空数组 = 不能选；缺省 = 目录没给（旧服务端），同样不显示开关，不按模型名猜。
   */
  promptCacheTtls?: string[];
  /** 没选时用哪一档（`capabilities.prompt_cache_ttl_default`），必是 {@link promptCacheTtls} 里的值。 */
  promptCacheTtlDefault?: string;
  /**
   * 能不能对话（P-034）：只有目录明确声明不能（`capabilities.chat` 为 false，或模态不是 llm）时为 false；
   * 缺省 = 没声明，按能对话处理。起标题、兜底候选都只从能对话的模型里挑，见 {@link isChatCapable}。
   */
  chatCapable?: boolean;
  /**
   * 能不能调工具（P-038）：只有目录明确声明 `capabilities.tools === false` 时为 false，缺省按能调处理。
   * 这类模型 sidecar 按纯对话发，选择器里标「仅对话」，见 {@link isToolCapable}。
   */
  toolCapable?: boolean;
}

/** 目录下发的品牌：`id` 是稳定小写 id（桌面按它找图标），`name` 是显示名。 */
export interface ModelBrand {
  id: string;
  name: string;
}

/** 思考能力；每个键缺省都表示不知道。「强制思考」就是 `supported && canDisable === false`。 */
export interface ThinkingCaps {
  supported?: boolean;
  canDisable?: boolean;
  defaultOn?: boolean;
}

export interface ModelSource {
  providerId?: string;
  providerName?: string;
  host?: string;
}

export const THINKING_BUTTON = {
  /** 照现状：可开可关。 */
  NORMAL: "normal",
  /** 模型明确不支持思考：不显示按钮。 */
  HIDDEN: "hidden",
  /** 模型支持思考且关不掉：锁在开。 */
  LOCKED_ON: "locked_on",
} as const;
export type ThinkingButtonMode = (typeof THINKING_BUTTON)[keyof typeof THINKING_BUTTON];

/** 只在能力明确时才改变按钮；不知道（含团队版）一律照现状。 */
export function thinkingButtonMode(caps: ThinkingCaps | undefined): ThinkingButtonMode {
  if (!caps) return THINKING_BUTTON.NORMAL;
  if (caps.supported === false) return THINKING_BUTTON.HIDDEN;
  if (caps.supported === true && caps.canDisable === false) {
    return THINKING_BUTTON.LOCKED_ON;
  }
  return THINKING_BUTTON.NORMAL;
}

/** 目录没声明不能对话的模型都算能对话（不按模型名判断）。 */
export function isChatCapable(model: Pick<ChatModel, "chatCapable">): boolean {
  return model.chatCapable !== false;
}

/** 目录没声明不支持工具的模型都算能调工具。 */
export function isToolCapable(model: Pick<ChatModel, "toolCapable">): boolean {
  return model.toolCapable !== false;
}

/** 旧版「自动选择」占位 key：不是真实模型，任何地方都按「未配置」处理（大小写不敏感）。 */
export const AUTO_MODEL_KEY = "auto";

/** 模型目录加载成功的状态值；下架判定只在这一态下做（目录为空 / 不可用时一律不判）。 */
export const MODEL_CATALOG_READY = "ready";

export function isAutoModelKey(key: string): boolean {
  return key.trim().toLowerCase() === AUTO_MODEL_KEY;
}

/**
 * 已下架：非空、不是 `auto`、不在给定目录里的 key。只按 model_key 与目录比对，不认供应商。
 * 调用方必须先确认目录已就绪（`catalogStatus === MODEL_CATALOG_READY`），否则每个 key 都会被误判。
 */
export function isDelistedModelKey(
  models: readonly { key: string }[],
  key: string | null | undefined,
): key is string {
  if (typeof key !== "string") return false;
  const normalized = key.trim();
  return (
    normalized !== "" &&
    !isAutoModelKey(normalized) &&
    !models.some((model) => model.key === normalized)
  );
}

/** 只有当前授权目录中的真实 key 才允许进入推理边界。 */
export function isAuthorizedModelKey(models: ChatModel[], modelKey: unknown): modelKey is string {
  if (typeof modelKey !== "string") return false;
  const normalized = modelKey.trim();
  return (
    normalized !== "" &&
    !isAutoModelKey(normalized) &&
    models.some((model) => model.key === normalized)
  );
}

/**
 * 上下文用量环的默认分母（无可用模型窗口时兜底）：按 128K 估算，和 sidecar 压缩口径
 * （python/app/agent/context/config.py 的 DEFAULT_CONTEXT_WINDOW）一致。团队版与 Me 同一口径（桌面 12-13 同意）。
 */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

/**
 * 计算用量环分母（候选模型的 max context tokens）：
 * - 选中具体模型且带窗口 → 用该模型窗口。
 * - 选了模型但目录里对不上或没有窗口 → 默认值（P-032：不能拿全目录最小值，1M 的模型会显示成最小那档；
 *   usage 帧里的窗口由调用方 `resolveUsageModel` 先用）。
 * - 完全没选模型 → 取所有真实模型窗口的最小值，避免低估上下文压力；目录也没有窗口时用默认值。
 */
export function getRingContextWindow(models: ChatModel[], selectedModelKey: string): number {
  if (selectedModelKey) {
    const selected = models.find((m) => m.key === selectedModelKey);
    const window = selected?.contextWindowTokens;
    return window && window > 0 ? window : DEFAULT_CONTEXT_WINDOW_TOKENS;
  }
  const windows = models
    .map((m) => m.contextWindowTokens)
    .filter((w): w is number => typeof w === "number" && w > 0);
  return windows.length > 0 ? Math.min(...windows) : DEFAULT_CONTEXT_WINDOW_TOKENS;
}

/** 「默认」档位 id：交给模型自己决定强度，不是一档具体强度，跨模型就近降级时不参与比较。 */
export const DEFAULT_EFFORT_ID = "default";

/** 思考强度展示顺序：低 < 中 < 高 < 最大 < 默认（选择器排序与跨模型就近降级共用）。 */
export const EFFORT_RANK: Readonly<Record<string, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
  [DEFAULT_EFFORT_ID]: 4,
};

/** 用户显式选择优先；否则使用服务端默认档位。 */
export function resolveModelEffort(
  models: ChatModel[],
  modelKey: string,
  effortByModel: Record<string, string>,
): string | null {
  const model = models.find((candidate) => candidate.key === modelKey);
  if (!model) return null;
  const efforts = model.thinkingEfforts ?? [];
  const explicit = effortByModel[modelKey];
  if (explicit && efforts.some((effort) => effort.id === explicit)) return explicit;
  const declaredDefault = model.defaultThinkingEffortId;
  if (declaredDefault && efforts.some((effort) => effort.id === declaredDefault)) {
    return declaredDefault;
  }
  return efforts.find((effort) => effort.is_default)?.id ?? null;
}
