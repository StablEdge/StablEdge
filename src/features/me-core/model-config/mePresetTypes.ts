/**
 * 模型配置页 v3 用到的核心接口形状：服务商预设、拉模型列表、本机服务检测、一次加多个模型。
 * 真源：对齐稿 `.scratch-review/me-model-config/v3/模型配置页-数据结构-v0.2.md` §2、§3（MH 12-09 定稿）。
 * 服务商之间的差别都在预设数据里，界面只按这里的字段走，不按服务商写分支。
 */
import { DAB_ERROR_CODE } from "../../../entities/errors/dabErrorCodes";

/** 预设分组，界面按 {@link ME_PRESET_SECTIONS} 的顺序排。 */
export const ME_PRESET_GROUP = {
  LOCAL: "local",
  CLOUD: "cloud",
  GATEWAY: "gateway",
  CUSTOM: "custom",
} as const;

/** 「添加服务商」里的三段：本机和自部署、云服务、其他（网关和自定义合在一段）。 */
export const ME_PRESET_SECTIONS: ReadonlyArray<{ key: string; groups: readonly string[] }> = [
  { key: "local", groups: [ME_PRESET_GROUP.LOCAL] },
  { key: "cloud", groups: [ME_PRESET_GROUP.CLOUD] },
  { key: "other", groups: [ME_PRESET_GROUP.GATEWAY, ME_PRESET_GROUP.CUSTOM] },
];

/** 模型用途；非对话模型在列表里置灰、默认不勾。 */
export const ME_MODEL_KIND = {
  CHAT: "chat",
  EMBEDDING: "embedding",
  IMAGE: "image",
  AUDIO: "audio",
  VIDEO: "video",
  UNKNOWN: "unknown",
} as const;

/** 拉模型列表 `ok=false` 时的错误码（§3.1 表），界面按码换文案。 */
export const ME_DISCOVERY_ERROR = {
  CONNECTION_FAILED: DAB_ERROR_CODE.PROVIDER_CONNECTION_FAILED,
  CONNECT_TIMEOUT: DAB_ERROR_CODE.PROVIDER_CONNECT_TIMEOUT,
  READ_TIMEOUT: DAB_ERROR_CODE.PROVIDER_READ_TIMEOUT,
  AUTH_FAILED: DAB_ERROR_CODE.PROVIDER_AUTH_FAILED,
  ORIGIN_NOT_TRUSTED: DAB_ERROR_CODE.ORIGIN_NOT_TRUSTED,
  NO_ENABLED_KEY: "NO_ENABLED_KEY",
  NOT_SUPPORTED: "MODEL_LIST_NOT_SUPPORTED",
  BAD_RESPONSE: "MODEL_LIST_BAD_RESPONSE",
} as const;

export interface MeModelCapabilities {
  tools?: boolean;
  vision?: boolean;
  thinking?: boolean;
}

export interface MeModelListSpec {
  format: string;
  url: string;
  detail?: string | null;
}

/** 一个接入方式。`base_url`、`auth_style` 已由接口解析成实际值。 */
export interface MePresetConnection {
  id: string;
  label?: string | null;
  type: string;
  base_url: string;
  base_url_required: boolean;
  auth_style: string;
  model_list?: MeModelListSpec | null;
}

export interface MeSuggestedModel {
  id: string;
  label?: string | null;
  context_window?: number | null;
  capabilities?: MeModelCapabilities;
}

export interface MePreset {
  id: string;
  group: string;
  order: number;
  label: string;
  /** 各语种的显示名，键是语言标签（如 `zh-CN`、`en-US`）；老 wheel 没有（P-026，字段名待 MH 确认）。 */
  display_names?: Record<string, string> | null;
  subtitle?: string | null;
  /** 桌面 logo 表的键；`generic` 或没登记的键用通用图标。 */
  logo: string;
  key: { required: boolean; get_url?: string | null };
  probe?: { url: string } | null;
  start_hint?: string | null;
  docs_url?: string | null;
  connections: MePresetConnection[];
  suggested_models?: MeSuggestedModel[];
}

export interface MeDiscoveredModel {
  /** 上游模型名，原样（保存时写进 provider_model_name）。 */
  id: string;
  label: string;
  kind: string;
  context_window: number | null;
  capabilities: MeModelCapabilities;
  size_bytes?: number | null;
  family?: string | null;
  /** 本服务商里已配置的模型 id；没配过为 null。 */
  configured_as: string | null;
  hint_source?: string | null;
  // 能力字段（P-005，核心按 用户 > 上游 > 本地能力表 > 预设 合成；null = 不知道）。老核心没有这些字段。
  max_output_tokens?: number | null;
  input_modalities?: string[] | null;
  supports_thinking_disabled?: boolean | null;
  thinking_forced?: boolean | null;
  default_thinking?: boolean | null;
  thinking_efforts?: Record<string, unknown>[] | null;
  /** 列表条目自带的价（MH Q-487）；`normalized` 是换算成每百万 tokens 的十进制串，列表没带价为 null。 */
  upstream_pricing?: { normalized?: unknown } | null;
}

export interface MeDiscoveryErrorDetail {
  host?: string | null;
  port?: number | null;
  local?: boolean;
  http_status?: number | null;
  /** `ORIGIN_NOT_TRUSTED` 时核心规范化后的地址（Key 会发往这里）。 */
  origin?: string | null;
}

export interface MeDiscoveryError {
  code: string;
  message?: string;
  detail?: MeDiscoveryErrorDetail | null;
}

export interface MeDiscoverySource {
  format: string;
  url: string;
}

export type MeDiscoveryResult =
  | {
      ok: true;
      source?: MeDiscoverySource;
      elapsed_ms?: number;
      truncated?: boolean;
      models: MeDiscoveredModel[];
    }
  | {
      ok: false;
      source?: MeDiscoverySource;
      elapsed_ms?: number;
      error: MeDiscoveryError;
    };

/** 拉列表请求：没保存的给预设和接入方式，已保存的只给 `provider_id`。 */
export type MeDiscoveryRequest =
  | {
      preset_id: string;
      connection_id: string;
      base_url?: string;
      auth_style?: string;
      key_ref?: string | null;
    }
  | { provider_id: string };

export interface MeLocalService {
  preset_id: string;
  running: boolean;
  version?: string | null;
  base_url?: string | null;
}

/** 写进模型条目 `config` 的能力字段（和核心的模型条目同名）。 */
export interface MeModelCapabilityConfig {
  context_window?: number;
  max_output_tokens?: number;
  input_modalities?: string[];
  is_multimodal?: boolean;
  supports_tools?: boolean;
  has_thinking?: boolean;
  supports_thinking_disabled?: boolean;
  thinking_forced?: boolean;
  default_thinking?: boolean;
  thinking_efforts?: Record<string, unknown>[];
}

export interface MeBulkModelInput extends MeModelCapabilityConfig {
  provider_model_name: string;
  id?: string;
}

export interface MeBulkModelResult {
  revision: string;
  created: { id: string; provider_model_name: string }[];
}
