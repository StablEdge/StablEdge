//! `/models` 用到的线上常量：宿主 `me.*` 桥方法（宿主侧真源 `src-tauri/src/tui_bridge/protocol_me.rs`）、
//! 模型核心的配置接口路径与字段（真源 model-hub `app/lite/config_resources.py`，图形版
//! `src/features/me-core/meCoreApi.ts`、`meCoreTypes.ts`、`model-config/mePresetTypes.ts` 同一份）。
//! 路径都要在宿主白名单里（`src-tauri/src/me_core/config_proxy.rs`），终端不另开口子。
// 线上常量表照真源整组列出，个别字段终端暂时用不到（如 Key 的 `status`），不逐个删。
#![allow(dead_code)]

/// 宿主报了这个能力才列 `/models`（只有 StablEdge Me 报）。
pub const CAPABILITY: &str = "me.models";

pub mod methods {
    pub const STATUS: &str = "me.status";
    pub const RESTART: &str = "me.restart";
    pub const CONFIG_REQUEST: &str = "me.config.request";
    /// 敏感方法（明文 Key），`protocol::secret_methods` 已登记。
    pub const KEY_SET: &str = "me.key.set";
    pub const KEY_DELETE: &str = "me.key.delete";
    pub const ORIGINS_TRUST: &str = "me.origins.trust";
}

pub mod events {
    /// 核心状态变了：载荷同 `me.status` 的应答。
    pub const CORE_STATUS: &str = "me_core_status";
}

/// 桥方法的参数名与应答字段名。
pub mod params {
    pub const PROVIDER: &str = "provider";
    pub const SLOT: &str = "slot";
    pub const SECRET: &str = "secret";
    pub const METHOD: &str = "method";
    pub const PATH: &str = "path";
    pub const QUERY: &str = "query";
    pub const BODY: &str = "body";
    pub const STATUS: &str = "status";
    pub const KEY_REF: &str = "key_ref";
    pub const ORIGINS: &str = "origins";
}

/// 核心运行状态（`me.status` 的 `state`）。
pub mod state {
    pub const READY: &str = "ready";
    pub const RESTARTING: &str = "restarting";
    pub const FAILED: &str = "failed";
    pub const ATTEMPT: &str = "attempt";
    pub const CODE: &str = "code";
    pub const MESSAGE: &str = "message";
    pub const FIELD: &str = "state";
    /// `failed` 的这个码要另说（数据库来自更新的版本）。
    pub const DB_TOO_NEW: &str = "ME_CORE_DB_TOO_NEW";
}

pub mod routes {
    pub const PROVIDERS: &str = "/v1/config/providers";
    pub const MODELS: &str = "/v1/config/models";
    pub const PROVIDER_TYPES: &str = "/v1/config/provider-types";
    pub const PRESETS: &str = "/v1/config/provider-presets";
    pub const DISCOVERY: &str = "/v1/config/model-discovery";
    pub const LOCAL_SERVICES: &str = "/v1/config/local-services";
    /// 供应商下的子资源与动作（拼在 `/v1/config/providers/{id}` 后面）。
    pub const KEYS: &str = "keys";
    pub const TEST: &str = "test";
    pub const BULK: &str = "models:bulk";
}

pub mod http {
    pub const GET: &str = "GET";
    pub const POST: &str = "POST";
    pub const PATCH: &str = "PATCH";
    pub const DELETE: &str = "DELETE";
    pub const NOT_FOUND: u16 = 404;
}

/// 核心资源的字段名（供应商、Key、模型、预设、拉模型列表）。
pub mod fields {
    pub const ITEMS: &str = "items";
    pub const ID: &str = "id";
    pub const TYPE: &str = "type";
    pub const NAME: &str = "name";
    pub const LABEL: &str = "label";
    pub const ENABLED: &str = "enabled";
    pub const STATUS: &str = "status";
    pub const REVISION: &str = "revision";
    pub const EXPECTED_REVISION: &str = "expected_revision";
    pub const CONFIG: &str = "config";
    pub const BASE_URL: &str = "base_url";
    pub const EFFECTIVE_ORIGIN: &str = "effective_origin";
    pub const LAST_ERROR: &str = "last_error";
    pub const BLOCKED: &str = "blocked";
    pub const ORIGIN: &str = "origin";
    pub const KEY_COUNT: &str = "key_count";
    pub const MODEL_COUNT: &str = "model_count";
    pub const KEY_REF: &str = "key_ref";
    pub const PROVIDER_ID: &str = "provider_id";
    pub const MODEL_ID: &str = "model_id";
    pub const DISPLAY_NAME: &str = "display_name";
    pub const MODALITY: &str = "modality";
    pub const PRESET: &str = "preset";
    pub const PRESET_ID: &str = "preset_id";
    pub const CONNECTION: &str = "connection";
    pub const CONNECTION_ID: &str = "connection_id";
    pub const CONNECTIONS: &str = "connections";
    pub const INITIAL_KEY: &str = "initial_key";
    pub const GROUP: &str = "group";
    pub const ORDER: &str = "order";
    pub const DISPLAY_NAMES: &str = "display_names";
    pub const KEY: &str = "key";
    pub const REQUIRED: &str = "required";
    pub const BASE_URL_REQUIRED: &str = "base_url_required";
    pub const RUNNING: &str = "running";
    pub const OK: &str = "ok";
    pub const MODELS: &str = "models";
    pub const ERROR: &str = "error";
    pub const CODE: &str = "code";
    pub const ERROR_CODE: &str = "error_code";
    pub const MESSAGE: &str = "message";
    pub const CATEGORY: &str = "category";
    pub const DETAIL: &str = "detail";
    pub const HOST: &str = "host";
    pub const PORT: &str = "port";
    pub const LOCAL: &str = "local";
    pub const KIND: &str = "kind";
    pub const CONFIGURED_AS: &str = "configured_as";
    pub const HINT_SOURCE: &str = "hint_source";
    pub const CONTEXT_WINDOW: &str = "context_window";
    pub const CAPABILITIES: &str = "capabilities";
    pub const TRUNCATED: &str = "truncated";
    pub const LATENCY_MS: &str = "latency_ms";
    pub const PROVIDER_MODEL_NAME: &str = "provider_model_name";
    pub const MAX_OUTPUT_TOKENS: &str = "max_output_tokens";
    pub const PAGE_SIZE: &str = "page_size";
    pub const PROVIDER: &str = "provider";
}

/// 供应商 / Key 的状态。
pub mod status {
    pub const OK: &str = "ok";
    pub const DISABLED: &str = "disabled";
    pub const PENDING_TRUST: &str = "pending_trust";
}

/// 核心错误码里要换说法的几个。
pub mod codes {
    pub const IN_USE: &str = "CREDENTIAL_IN_USE";
    pub const REVISION_CONFLICT: &str = "MODEL_CONFIG_REVISION_CONFLICT";
    pub const NOT_FOUND: &str = "MODEL_CONFIG_NOT_FOUND";
    pub const CONFLICT: &str = "MODEL_CONFIG_CONFLICT";
    pub const INVALID: &str = "MODEL_CONFIG_INVALID";
    pub const VALIDATION: &str = "VALIDATION_ERROR";
    pub const TEST_NOT_SUPPORTED: &str = "TEST_NOT_SUPPORTED";
    pub const ORIGIN_NOT_TRUSTED: &str = "ORIGIN_NOT_TRUSTED";
    pub const CONNECTION_FAILED: &str = "PROVIDER_CONNECTION_FAILED";
    pub const CONNECT_TIMEOUT: &str = "PROVIDER_CONNECT_TIMEOUT";
    pub const READ_TIMEOUT: &str = "PROVIDER_READ_TIMEOUT";
    pub const AUTH_FAILED: &str = "PROVIDER_AUTH_FAILED";
    pub const NO_ENABLED_KEY: &str = "NO_ENABLED_KEY";
    pub const NOT_SUPPORTED: &str = "MODEL_LIST_NOT_SUPPORTED";
    pub const BAD_RESPONSE: &str = "MODEL_LIST_BAD_RESPONSE";
}

/// 预设分组、模型用途。
pub mod kinds {
    pub const GROUP_LOCAL: &str = "local";
    pub const GROUP_CLOUD: &str = "cloud";
    pub const GROUP_GATEWAY: &str = "gateway";
    pub const GROUP_CUSTOM: &str = "custom";
    pub const CHAT: &str = "chat";
    pub const UNKNOWN: &str = "unknown";
    pub const LLM: &str = "llm";
    /// 核心用预设补过字段的模型（默认勾上）。
    pub const HINT_FROM_PRESET: &str = "preset";
}

/// 列表接口单页上限（MH `_PAGE_SIZE_MAX`）。
pub const PAGE_SIZE_MAX: &str = "500";
/// 本应用写进钥匙串的 Key 引用：`keychain:<供应商 id>/<序号>`（同宿主 `me_core/secrets.rs`）。
pub const KEY_REF_PREFIX: &str = "keychain:";
pub const KEY_REF_SEPARATOR: char = '/';
pub const FIRST_KEY_SLOT: &str = "1";
