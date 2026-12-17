//! 终端改设置（`settings_write`，方案 C N7–N12，桥 §90）的线上常量：推送事件、错误码、section 键表。
//!
//! 和其他 `protocol_<名>.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描本文件生成
//! `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的一行进
//! 「客户端怎么处理」一栏。错误码登记在 `docs/error-codes.md` §90。
//!
//! 方法名随各 section 的分派（`tui_bridge/settings_write/<section>.rs`）一起加，[`methods::ALL`] 是
//! 分派认领的全表（精确匹配，排在只读 `settings.*` 前面）。能力串见 [`capabilities`]。
//! 写后通知由 `settings_core::notify::changed` 发（图形版窗口和所有终端各一份），桥不重复发。
//!
//! 共同约定：所有 `set` 都是部分更新，只改带来的字段，回的形状同对应的 `get`。都接受可选的
//! `base`（客户端上次读到的、这次要改的那几个字段的值）：宿主当前值和它不同就什么都不写，回
//! `TUI_BRIDGE_SETTINGS_STALE`。写操作签当前账号的作用域令牌，签不出回 `TUI_BRIDGE_NOT_READY`；
//! sidecar 没就绪回 `TUI_BRIDGE_SETTINGS_UNAVAILABLE`。

/// 方法名。
pub(crate) mod methods {
    /// 运行方式（能力 `settings.write.runtime`）：`{}`，回 `{harness_enabled, lite_granular_todos_enabled, max_iterations, subagent_max_concurrency, limits}`。`limits` 是 `{max_iterations: {min, max}, subagent_max_concurrency: {min, max}}`，取自 sidecar 的通用设置，老 sidecar 没带时为 `null`（客户端不做本地范围检查，交给宿主）。
    pub const RUNTIME_GET: &str = "settings.runtime.get";
    /// 改运行方式（写，部分更新）：`{harness_enabled?, lite_granular_todos_enabled?, max_iterations?, subagent_max_concurrency?, base?}`，回同 `settings.runtime.get`。越界回 `TUI_BRIDGE_SETTINGS_OUT_OF_RANGE`，类型不对或 sidecar 的 422 回 `TUI_BRIDGE_SETTINGS_INVALID`；带了 `agent_safety_confirmation_enabled` 回 `TUI_BRIDGE_SETTINGS_HOST_ONLY`。
    pub const RUNTIME_SET: &str = "settings.runtime.set";
    /// 提示词补充（能力 `settings.write.prompt_supplement`）：`{}`，回 `{items: [{pipeline, content, enabled}], pipelines: [管线], max_chars}`。`items` 只有已写过补充的管线；`pipelines` 是全部可补充的管线，按固定顺序。
    pub const PROMPT_SUPPLEMENT_GET: &str = "settings.prompt_supplement.get";
    /// 改一条管线的补充（写）：`{pipeline, content, enabled?, base?}`，只替换这条管线，其余管线不动；`content` 去掉首尾空白后为空就是删掉这条补充，`enabled` 缺省为真。`base` 是上次读到的 `{content, enabled}`（那时还没有补充就传 `null`）。回同 `settings.prompt_supplement.get`。超长、重复回 `TUI_BRIDGE_SETTINGS_INVALID`。
    pub const PROMPT_SUPPLEMENT_SET: &str = "settings.prompt_supplement.set";
    /// 安全设置（能力 `settings.write.safety`）：`{thread_id?}`，回 `{confirmation_enabled, approval_timeout_seconds, untimed_card_categories, access_scope: {global, effective, source}, terminal_logs_readable, cli_unattended_profile, card_timeout_categories, limits}`（`cli_unattended_profile` 同只读 `settings.safety`）。前三项与 `card_timeout_categories`（卡片类别全集）取自 sidecar 的通用设置，sidecar 没就绪或老 sidecar 没带时为 `null`；`limits` 是 `{approval_timeout_seconds: {min, max}}`。带了 `thread_id` 时 `access_scope.effective` 是这条对话的生效值（`source` 为 `thread` 表示单独设过）。
    pub const SAFETY_GET: &str = "settings.safety.get";
    /// 改安全设置（写，部分更新）：`{thread_id?, confirmation_enabled?, approval_timeout_seconds?, untimed_card_categories?, access_scope?, thread_access_scope?, terminal_logs_readable?, cli_unattended_profile?, base?, confirm?}`，回同 `settings.safety.get`。`access_scope` 是全局值，`thread_access_scope` 是 `thread_id` 那条对话的值（设得和全局相同即回到跟随全局），取值 `restricted` / `full`。`cli_unattended_profile` 取值 `read-only` / `workspace-write` / `full`，其他回 `TUI_BRIDGE_SETTINGS_INVALID`。`base` 的键同这些参数名（`access_scope` 比全局值、`thread_access_scope` 比生效值）。放宽类改动（关掉执行确认、访问范围改成 `full`、打开终端日志读取、`cli_unattended_profile` 换成更宽的一档）不带 `confirm: true` 时什么都不写，回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（带 `changes: [{field, from, to}]`）。写入顺序固定：执行确认 → 等待时间与卡片时限 → 全局访问范围、终端日志与命令行权限 → 单对话访问范围，写到一半失败回 `TUI_BRIDGE_SETTINGS_PARTIAL`。对话不存在回 `TUI_BRIDGE_SETTINGS_INVALID`（`field` 为 `thread_id`）。
    pub const SAFETY_SET: &str = "settings.safety.set";
    /// 联网调研（能力 `settings.write.web_research`）：`{}`，回 `{enabled, engine, engines}`。`engines` 是可选的搜索引擎，按固定顺序。
    pub const WEB_RESEARCH_GET: &str = "settings.web_research.get";
    /// 改联网调研（写，部分更新）：`{enabled?, engine?, base?}`，回同 `settings.web_research.get`。引擎不在 `engines` 里回 `TUI_BRIDGE_SETTINGS_INVALID`。
    pub const WEB_RESEARCH_SET: &str = "settings.web_research.set";
    /// 子代理工作区（能力 `settings.write.subagent_ws`）：`{}`，回 `{idle_days, max_repo_gb, shadow_warn_gb, shadow_excludes, limits}`。两个 GB 字段为 `null` 表示不限 / 不提醒；`shadow_excludes`（影子仓库排除规则，每项一条）取自 sidecar 的通用设置，sidecar 没就绪时为 `null`。`limits` 是 `{idle_days: {min, max}, max_repo_gb: {min, max}, shadow_warn_gb: {min, max}, shadow_excludes: {max_items, max_chars}}`，最后一项老 sidecar 没带时为 `null`。
    pub const SUBAGENT_WS_GET: &str = "settings.subagent_ws.get";
    /// 改子代理工作区（写，部分更新）：`{idle_days?, max_repo_gb?, shadow_warn_gb?, shadow_excludes?, base?}`，回同 `settings.subagent_ws.get`。两个 GB 字段传 `null` 即不限 / 不提醒。越界回 `TUI_BRIDGE_SETTINGS_OUT_OF_RANGE`。写入顺序固定：影子仓库排除规则（sidecar）→ 回收策略（本地文件，写成后按新策略回收一次空闲槽位），写到一半失败回 `TUI_BRIDGE_SETTINGS_PARTIAL`。
    pub const SUBAGENT_WS_SET: &str = "settings.subagent_ws.set";
    /// 模型（能力 `settings.write.models`）：`{}`，回 `{assignments, efforts, slots, models, fallback_models, prompt_cache_ttl, prompt_cache_ttls, limits}`。`assignments` 是 `{槽位: 模型 key}`，没指派的槽位为 `auto`（跟随默认）；`slots` 是全部槽位，`efforts` 是 `{槽位: 思考强度档位}`，这三项 sidecar 没就绪时为 `null`。`models` 是当前账号可用的模型 key（取不到为空数组）。`fallback_models` 是兜底模型链（越靠前越先试，宿主为准），图形版还没把本地的链迁到宿主时为 `null`。`prompt_cache_ttl` 取自 sidecar 的通用设置，可选值见 `prompt_cache_ttls`。`limits` 是 `{fallback_models: {max_items}}`。
    pub const MODELS_GET: &str = "settings.models.get";
    /// 改模型（写，部分更新）：`{assignments?, efforts?, fallback_models?, prompt_cache_ttl?, base?}`，回同 `settings.models.get`。`assignments` 只带要改的槽位，值为 `auto` 或 `null` 即清槽；`efforts` 原样交给 sidecar（槽位为 `null` 或空串即回到模型默认档）。`fallback_models` 整表替换（宿主去空、去 `auto`、去重、截到上限）。`base` 的键同这些参数名，`assignments` / `efforts` 只比它带的槽位。槽位不认识、模型不在目录里回 `TUI_BRIDGE_SETTINGS_INVALID`（模型不在目录时 `detail` 为 sidecar 的码）。写入顺序固定：角色模型 → 兜底链 → 提示词缓存，写到一半失败回 `TUI_BRIDGE_SETTINGS_PARTIAL`。
    pub const MODELS_SET: &str = "settings.models.set";

    /// 分派认领的全部方法（`settings_write::handles` 精确匹配它）；加方法时同步加进来。
    pub(crate) const ALL: [&str; 12] = [
        RUNTIME_GET,
        RUNTIME_SET,
        PROMPT_SUPPLEMENT_GET,
        PROMPT_SUPPLEMENT_SET,
        SAFETY_GET,
        SAFETY_SET,
        WEB_RESEARCH_GET,
        WEB_RESEARCH_SET,
        SUBAGENT_WS_GET,
        SUBAGENT_WS_SET,
        MODELS_GET,
        MODELS_SET,
    ];
}

/// `hello.host.capabilities` 里的能力串：总开关加每个已实现的 section 一项（字面值与 tui
/// `protocol/host_info.rs` 逐字一致，以后只增不改）。支6、支10 各加自己那一项。
pub(crate) mod capabilities {
    /// 宿主支持 `settings_write`（有它才看后面的细分项）。
    pub const WRITE: &str = "settings.write";
    pub const WRITE_RUNTIME: &str = "settings.write.runtime";
    pub const WRITE_PROMPT_SUPPLEMENT: &str = "settings.write.prompt_supplement";
    pub const WRITE_SAFETY: &str = "settings.write.safety";
    pub const WRITE_WEB_RESEARCH: &str = "settings.write.web_research";
    pub const WRITE_SUBAGENT_WS: &str = "settings.write.subagent_ws";
    pub const WRITE_MODELS: &str = "settings.write.models";
}

/// 参数与应答里的字段名。
pub(crate) mod fields {
    /// 部分更新的并发检查：客户端上次读到的值。
    pub const BASE: &str = "base";
    /// 放宽类改动的第二步：`confirm: true` 原样重发。
    pub const CONFIRM: &str = "confirm";
    /// 数值上下限：`{字段: {min, max}}`。
    pub const LIMITS: &str = "limits";
    pub const MIN: &str = "min";
    pub const MAX: &str = "max";
    /// 错误对象：出错的字段、原因、宿主当前值。
    pub const FIELD: &str = "field";
    pub const DETAIL: &str = "detail";
    pub const CURRENT: &str = "current";
    /// `TUI_BRIDGE_SETTINGS_PARTIAL`：已写好的字段、没写成的那一项及其错误码。
    pub const APPLIED: &str = "applied";
    pub const FAILED: &str = "failed";
    pub const CODE: &str = "code";
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`：要确认的改动 `[{field, from, to}]`。
    pub const CHANGES: &str = "changes";
    pub const FROM: &str = "from";
    pub const TO: &str = "to";
    /// 提示词补充。
    pub const ITEMS: &str = "items";
    pub const PIPELINE: &str = "pipeline";
    pub const PIPELINES: &str = "pipelines";
    pub const CONTENT: &str = "content";
    pub const ENABLED: &str = "enabled";
    pub const MAX_CHARS: &str = "max_chars";
    /// 安全设置：单对话访问范围针对的对话、卡片类别全集、访问范围对象里的全局值与生效值。
    pub const THREAD_ID: &str = "thread_id";
    pub const CARD_TIMEOUT_CATEGORIES: &str = "card_timeout_categories";
    pub const SCOPE_GLOBAL: &str = "global";
    pub const SCOPE_EFFECTIVE: &str = "effective";
    /// 联网调研：可选引擎。
    pub const ENGINES: &str = "engines";
    /// 子代理工作区：影子仓库排除规则，及其上下限里的条数上限（另一项沿用 `max_chars`）。
    pub const SHADOW_EXCLUDES: &str = "shadow_excludes";
    pub const MAX_ITEMS: &str = "max_items";
    /// 模型：角色指派、各槽思考强度、全部槽位、可用模型、兜底链、提示词缓存时长及其可选值。
    pub const ASSIGNMENTS: &str = "assignments";
    pub const EFFORTS: &str = "efforts";
    pub const SLOTS: &str = "slots";
    pub const MODELS: &str = "models";
    pub const FALLBACK_MODELS: &str = "fallback_models";
    pub const PROMPT_CACHE_TTL: &str = "prompt_cache_ttl";
    pub const PROMPT_CACHE_TTLS: &str = "prompt_cache_ttls";
    /// 没指派模型的槽位在 `assignments` 里的取值（跟随默认）。
    pub const AUTO: &str = "auto";
}

/// 推送事件名。
pub(crate) mod events {
    /// 某个 section 的设置被改了（图形版或终端发起都推）：`{section, fields: [字段名], initiator: "desktop"|"terminal"}`，不带值。`section` 取值见 `sections`（另有 8b 的 `memory`、`project_rules`、`sandbox_network`）。`default_shell`（字段 `kind` / `command_lines`）、`autostart`（`enabled`，顺带关掉另一项时加 `other_enabled`）、`browser`（`login_mode` / `remembered_sites` / `vault`）由各自的写入函数发，图形版改的也推。客户端打开着对应面板时重读，没打开就忽略。
    pub const SETTINGS_CHANGED: &str = "settings_changed";
}

/// 桥自己的错误码（§90）。错误对象带 `message_key`（`tui:bridge.settings.*`），客户端按自己的语言渲染。
pub(crate) mod codes {
    /// 数值越界：错误对象带 `field`、`min`、`max`（`message_key` 为 `tui:bridge.settings.outOfRange`）。
    /// 处理：把 `message` 给用户看，按 `min`–`max` 改值再提交；不要原样重试。
    pub const SETTINGS_OUT_OF_RANGE: &str = "TUI_BRIDGE_SETTINGS_OUT_OF_RANGE";
    /// 类型、格式或语义不对（提示词补充重复或为空、Blob 总量小于单文件、引擎不支持等）：带 `field`，原因在 `detail`（`message_key` 为 `tui:bridge.settings.invalid`）。
    /// 处理：把 `message` 给用户看，改完再提交；不要原样重试。
    pub const SETTINGS_INVALID: &str = "TUI_BRIDGE_SETTINGS_INVALID";
    /// 落盘失败（user.db、偏好文件、回收策略文件）：什么都没改（`message_key` 为 `tui:bridge.settings.writeFailed`）。
    /// 处理：提示保存失败，检查磁盘空间与权限后再试。
    pub const SETTINGS_WRITE_FAILED: &str = "TUI_BRIDGE_SETTINGS_WRITE_FAILED";
    /// 请求带了 `base`，但宿主当前值和 `base` 不同（另一端刚改过）：什么都没写，错误对象带当前值。
    /// 处理：用错误对象里的当前值刷新面板，让用户在新值上重改。
    pub const SETTINGS_STALE: &str = "TUI_BRIDGE_SETTINGS_STALE";
    /// 一次写入跨了多个存储（`settings.safety.set`、`settings.subagent_ws.set`、`settings.models.set`），按固定顺序写到一半失败：带 `applied: [字段]` 和 `failed: {field, code}`。
    /// 处理：重读面板显示实际状态，只重试 `failed` 那一项。
    pub const SETTINGS_PARTIAL: &str = "TUI_BRIDGE_SETTINGS_PARTIAL";
    /// 想经通用设置写宿主独占的字段（执行确认开关必须走 `confirmation_enabled`）。
    /// 处理：改用对应的专用字段；客户端按协议发不会遇到。
    pub const SETTINGS_HOST_ONLY: &str = "TUI_BRIDGE_SETTINGS_HOST_ONLY";
    /// 这个平台没有沙箱网络助手（`sandbox_network.status` 的 `supported` 为假）。
    /// 处理：把 `message` 给用户看，不提供安装、修复、移除。
    pub const SANDBOX_NETWORK_UNSUPPORTED: &str = "TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED";
}

/// `settings_write` 的 section 键表（规划查重用）：`settings.<section>.get/set` 的中段，也是
/// `settings_changed.section` 的取值。各支只在这里加一行占位，分派写在自己的 `settings_write/<section>.rs`。
pub(crate) mod sections {
    /// 支8a（N7）：角色模型、兜底链、提示词缓存。
    pub const MODELS: &str = "models";
    /// 支8a（N8w）：执行确认、等待时间、卡片时限、全局与单对话访问范围、终端日志读取。
    pub const SAFETY: &str = "safety";
    /// 支8a（N9）：联网调研开关与引擎。
    pub const WEB_RESEARCH: &str = "web_research";
    /// 支8a（N10）：运行方式（编排、轮数、子代理并发）。
    pub const RUNTIME: &str = "runtime";
    /// 支8a（N11）：子代理工作区回收策略与影子仓库排除。
    pub const SUBAGENT_WS: &str = "subagent_ws";
    /// 支8a（N12）：提示词补充。
    pub const PROMPT_SUPPLEMENT: &str = "prompt_supplement";
    /// 支9b（N15）占用，键名按建议值：保留天数、AI 运行预算。`UserConfig` 里只有图形版能改的其余字段
    /// （知识库路径、插件开关与 Blob 配额）变了也报这个 section，图形版 `configStore` 收到后整份重读。
    pub const STORAGE: &str = "storage";
    /// 支10（N18）占用：默认 shell（`ui_preferences`）。
    pub const DEFAULT_SHELL: &str = "default_shell";
    /// 支10（N22）占用：随系统启动。
    pub const AUTOSTART: &str = "autostart";
    /// 支6 占用：Agent 浏览器设置与浏览器保管箱（支8 只登记键）。
    pub const BROWSER: &str = "browser";
    /// 支8b：长期记忆（`fields: ["entries"]`）。
    pub const MEMORY: &str = "memory";
    /// 支8b：项目规则文件（`fields: ["files"]`）。
    pub const PROJECT_RULES: &str = "project_rules";
    /// 支8b：沙箱联网助手（`fields: ["helper"]`）。
    pub const SANDBOX_NETWORK: &str = "sandbox_network";
}

/// 桥错误码的统一前缀。
const BRIDGE_CODE_PREFIX: &str = "TUI_BRIDGE_";

/// §90 全部码；加码时同步加进来，下面的编译期检查才覆盖得到。
const ALL_CODES: [&str; 7] = [
    codes::SETTINGS_OUT_OF_RANGE,
    codes::SETTINGS_INVALID,
    codes::SETTINGS_WRITE_FAILED,
    codes::SETTINGS_STALE,
    codes::SETTINGS_PARTIAL,
    codes::SETTINGS_HOST_ONLY,
    codes::SANDBOX_NETWORK_UNSUPPORTED,
];

/// 键表里全部 section；各支加键时同步加进来（查重靠它）。
const ALL_SECTIONS: [&str; 13] = [
    sections::MODELS,
    sections::SAFETY,
    sections::WEB_RESEARCH,
    sections::RUNTIME,
    sections::SUBAGENT_WS,
    sections::PROMPT_SUPPLEMENT,
    sections::STORAGE,
    sections::DEFAULT_SHELL,
    sections::AUTOSTART,
    sections::BROWSER,
    sections::MEMORY,
    sections::PROJECT_RULES,
    sections::SANDBOX_NETWORK,
];

const fn bytes_equal(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

const fn has_prefix(text: &str, prefix: &str) -> bool {
    let (text, prefix) = (text.as_bytes(), prefix.as_bytes());
    if text.len() < prefix.len() {
        return false;
    }
    let mut i = 0;
    while i < prefix.len() {
        if text[i] != prefix[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// 每个码都带桥前缀，且互不相同。
const fn codes_well_formed(codes: &[&str]) -> bool {
    let mut i = 0;
    while i < codes.len() {
        if !has_prefix(codes[i], BRIDGE_CODE_PREFIX) {
            return false;
        }
        i += 1;
    }
    all_distinct(codes)
}

/// 没有空串，也没有重复（两个支占了同一个键编不过）。
const fn all_distinct(items: &[&str]) -> bool {
    let mut i = 0;
    while i < items.len() {
        if items[i].is_empty() {
            return false;
        }
        let mut j = i + 1;
        while j < items.len() {
            if bytes_equal(items[i].as_bytes(), items[j].as_bytes()) {
                return false;
            }
            j += 1;
        }
        i += 1;
    }
    true
}

const _: () = assert!(codes_well_formed(&ALL_CODES));
const _: () = assert!(all_distinct(&ALL_SECTIONS));
const _: () = assert!(all_distinct(&methods::ALL));
