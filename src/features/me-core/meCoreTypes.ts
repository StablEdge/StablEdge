/**
 * 本地模型核心配置接口的线上形状（只列界面用到的字段）。真源：model-hub `app/lite/config_resources.py`、
 * `config_schemas.py`；对齐稿 `.scratch-review/me-oss/第二段对齐稿-D4D5D6-v0.2.md` §2.4、§2.5、§2.10、§2.11。
 */
import { DAB_ERROR_CODE } from "../../entities/errors/dabErrorCodes";

/** 供应商 / Key 的状态；`pending_trust` = 全部 Key 都还没被允许发往这个地址。 */
export const ME_RESOURCE_STATUS = {
  OK: "ok",
  ERROR: "error",
  DISABLED: "disabled",
  PENDING_TRUST: "pending_trust",
} as const;

/** 核心错误码 / 测试 category 里界面要区别对待的几个。 */
export const ME_CORE_ERROR = {
  CONFIG_INVALID: "MODEL_CONFIG_INVALID",
  /** 配置文件在读取之后被改过（revision 对不上）。 */
  CONFIG_REVISION_CONFLICT: "MODEL_CONFIG_REVISION_CONFLICT",
  CONFIG_NOT_FOUND: "MODEL_CONFIG_NOT_FOUND",
  /** 与现有配置冲突（如重名）。 */
  CONFIG_CONFLICT: "MODEL_CONFIG_CONFLICT",
  /** 还被引用着不能删（供应商下还有模型）。 */
  IN_USE: "CREDENTIAL_IN_USE",
  VALIDATION: "VALIDATION_ERROR",
  ORIGIN_NOT_TRUSTED: DAB_ERROR_CODE.ORIGIN_NOT_TRUSTED,
  TEST_NOT_SUPPORTED: "TEST_NOT_SUPPORTED",
  /** 幂等键处理中：核心沿用与 DAB 同一个线上码，取目录常量不重写字面量。 */
  IN_PROGRESS: DAB_ERROR_CODE.IDEMPOTENCY_REQUEST_IN_PROGRESS,
} as const;

/**
 * 只由 MH 组件产出的出口拒绝码（组件的 Key 占位检查），经组件原样传到错误条。
 * 宿主出口的码（`UPSTREAM_AUTH_*`、`ORIGIN_NOT_TRUSTED`、地址范围三个）都由桌面 codegen 生成在
 * `SIDECAR_PIPE_ERROR` 里，这里不再定义（同一个码两处定义 check:codegen 会报错）。
 */
export const ME_UPSTREAM_DENIAL = {
  AUTH_PLACEMENT_UNSUPPORTED: "UPSTREAM_AUTH_PLACEMENT_UNSUPPORTED",
} as const;

/** 宿主监管写进 `failed { code }` 的码里界面要特别处理的。 */
export const ME_CORE_FAILED_CODE = {
  DB_TOO_NEW: "ME_CORE_DB_TOO_NEW",
} as const;

export const ME_MODALITY = { LLM: "llm", VOICE: "voice" } as const;

export interface MeBlockedOrigin {
  key_ref: string;
  origin: string | null;
}

export interface MeLastError {
  category?: string;
  message?: string;
  key_ref?: string;
  origin?: string | null;
  blocked?: MeBlockedOrigin[];
}

export interface MeProvider {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  status: string;
  last_error: MeLastError | null;
  key_count: number;
  enabled_key_count: number;
  model_count: number;
  config: Record<string, unknown>;
  effective_origin: string | null;
  /** 建时选的预设与接入方式（数据结构 v0.2 §3.5），老配置没有。 */
  preset?: string | null;
  connection?: string | null;
  revision: string;
}

export interface MeKey {
  key_ref: string;
  provider_id: string;
  enabled: boolean;
  secret: { set: boolean };
  status: string;
  last_error: MeLastError | null;
  revision: string;
}

export interface MeModel {
  model_id: string;
  provider_id: string;
  display_name?: string | null;
  modality?: string;
  enabled: boolean;
  /** 模型配置；LLM 的上游名在 `provider_model_name`。 */
  config?: Record<string, unknown>;
  /** 价格（MH §3.5）；没定价为 null 或缺省。 */
  pricing?: MePricing | null;
  /** MH 只读：实际按它发 max_tokens 的上限（P-040b）；不发时为 null。 */
  effective_max_output_tokens?: number | null;
  /** MH 只读：上面那个值从哪来，见 `ME_OUTPUT_SOURCE`。 */
  max_output_tokens_source?: string | null;
  revision: string;
}

/** 模型价格子对象；按 token 计价时价格是「每百万 tokens」的十进制字符串。 */
export interface MePricing {
  pricing_mode?: string;
  currency?: string;
  note?: string | null;
  [field: string]: unknown;
}

/** 表单 schema 里的一个字段（JSON Schema 子集 + `x-*` 扩展）。 */
export interface MeSchemaProperty {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: string[];
  pattern?: string;
  readOnly?: boolean;
  "x-group"?: string;
  "x-order"?: number;
  "x-placeholder"?: string;
  "x-enum-labels"?: Record<string, string>;
}

export interface MeFormSchema {
  required?: string[];
  properties?: Record<string, MeSchemaProperty>;
}

export interface MeProviderType {
  type: string;
  label: string;
  description?: string;
  modalities: string[];
  default_base_url: string | null;
  default_auth_style?: string | null;
  provider_schema: MeFormSchema;
  model_schema: MeFormSchema;
}

export interface MeTestResult {
  ok: boolean;
  latency_ms?: number | null;
  error?: { category?: string; message?: string } | null;
}

export interface MeListBody<T> {
  items?: T[];
}

/** 422 校验错误里的一条；`in_file` 是与本次写入无关的旧错误，按字段标红时跳过。 */
export interface MeFieldIssue {
  path?: string;
  message?: string;
  in_file?: boolean;
}

/** 核心配置接口的错误体（CommonResponse）。 */
export interface MeErrorBody {
  error_code?: string;
  message?: string;
  details?: { errors?: MeFieldIssue[] } | null;
}
