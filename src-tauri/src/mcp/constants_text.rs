//! 本地 MCP 的字符串常量：环境变量白名单、危险模式、保留前缀、凭据模式、协议取值。
//!
//! 数值上限见 [`super::constants`]；错误码见 [`super::codes`]。

/// 子进程只继承这些宿主环境变量（§8.2），比较时忽略大小写。
/// 各平台另有的一段见 [`super::constants_launch::ENV_ALLOWLIST_PLATFORM`]。
pub const ENV_ALLOWLIST: &[&str] = &[
    "SystemRoot",
    "SystemDrive",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "COMSPEC",
    "WINDIR",
    "HOMEDRIVE",
    "HOMEPATH",
    "HOME",
    "USERNAME",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
];
/// 本应用自身的变量前缀：任何来源都不传给 MCP 子进程，插值时也当空值。
pub const APP_ENV_PREFIX: &str = "STABLEDGE_";

/// 服务器名保留前缀（§12.2）。
pub const RESERVED_SERVER_PREFIXES: &[&str] = &["mcp", "se_", "stabledge"];
/// 规范工具名前缀与分隔符：`mcp__<server>__<tool>`。
pub const TOOL_NAME_PREFIX: &str = "mcp__";
pub const TOOL_NAME_SEPARATOR: &str = "__";
/// 规则里「整个服务器」的通配段。
pub const RULE_WILDCARD: &str = "*";
/// 无人值守白名单写法 `mcp:<server>/<tool>`。
pub const ALLOWLIST_PREFIX: &str = "mcp:";
pub const ALLOWLIST_SEPARATOR: &str = "/";

/// 凭据变量名后缀 / 片段（§11.1）：命中即视为密钥。
pub const CREDENTIAL_NAME_SUFFIXES: &[&str] = &["_TOKEN", "_KEY", "_SECRET", "_APIKEY"];
pub const CREDENTIAL_NAME_FRAGMENTS: &[&str] = &["PASSWORD", "PASSWD", "SECRET"];
pub const CREDENTIAL_NAME_EXACT: &[&str] = &[
    "AUTHORIZATION",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NPM_TOKEN",
    "GITHUB_TOKEN",
    "COOKIE",
];
/// 值以这些前缀开头时一律视为令牌（大小写不敏感）。
pub const SECRET_VALUE_PREFIXES: &[&str] = &["bearer ", "basic ", "token "];

/// 插值语法片段。
pub const VAR_OPEN: &str = "${";
pub const VAR_CLOSE: char = '}';
pub const VAR_DEFAULT_SEPARATOR: &str = ":-";
pub const VAR_ENV_PREFIX: &str = "env:";
pub const VAR_SECRET_PREFIX: &str = "secret:";
pub const VAR_INPUT_PREFIX: &str = "input:";
/// 服务器专用密钥引用 `${secret:mcp/<server>/<KEY>}` 的前缀。
pub const SERVER_SECRET_REF_PREFIX: &str = "mcp/";
pub const VAR_USER_HOME: &str = "userHome";
pub const VAR_WORKSPACE_FOLDER: &str = "workspaceFolder";
pub const VAR_WORKSPACE_BASENAME: &str = "workspaceFolderBasename";
pub const VAR_PATH_SEPARATOR: &str = "/";

/// 导入格式的顶层键。
pub const IMPORT_KEY_MCP_SERVERS: &str = "mcpServers";
pub const IMPORT_KEY_SERVERS: &str = "servers";
pub const IMPORT_KEY_STABLEDGE: &str = "stabledge";
pub const IMPORT_KEY_NAME: &str = "name";
/// 安装链接前缀（只解析不执行）。
pub const DEEPLINK_CURSOR_PREFIX: &str = "cursor://";
pub const DEEPLINK_VSCODE_PREFIX: &str = "vscode:mcp/install?";
pub const DEEPLINK_CONFIG_PARAM: &str = "config";
/// 片段导入时没有名字可用的默认名。
pub const IMPORT_FALLBACK_NAME: &str = "server";
/// 已知但在 Windows / P1 不生效的字段，预览里明示。
pub const IMPORT_IGNORED_FIELDS: &[&str] = &["sandbox", "dev", "inputs", "auth", "oauth"];

/// 传输取值。
pub const TRANSPORT_STDIO: &str = "stdio";
pub const TRANSPORT_HTTP: &str = "http";
pub const TRANSPORT_SSE: &str = "sse";
pub const TRANSPORT_HTTP_ALIASES: &[&str] = &["http", "streamable-http", "streamableHttp"];

/// 作用域（P1 只落账号级与项目私有）。
pub const SCOPE_ACCOUNT: &str = "account";
pub const SCOPE_PROJECT_LOCAL: &str = "project_local";
pub const SCOPES: &[&str] = &[SCOPE_ACCOUNT, SCOPE_PROJECT_LOCAL];

/// 档位（P1 只运行 `unrestricted`）。
pub const TIER_UNRESTRICTED: &str = "unrestricted";
pub const TIERS: &[&str] = &[TIER_UNRESTRICTED, "sandbox", "trusted"];

/// 服务器级审批方式。
pub const APPROVAL_ALWAYS: &str = "always";
pub const APPROVAL_WRITES: &str = "writes";
pub const APPROVAL_ALLOWLIST: &str = "allowlist";
pub const APPROVAL_MODES: &[&str] = &[APPROVAL_ALWAYS, APPROVAL_WRITES, APPROVAL_ALLOWLIST];

/// 配置来源。
pub const SOURCE_MANUAL: &str = "manual";
pub const SOURCE_IMPORT: &str = "import";

/// 工具 `_meta` 中要求每次确认的键（§10.5 硬规则 2）。
pub const META_REQUIRES_INTERACTION: &[&str] = &[
    "anthropic/requiresUserInteraction",
    "io.stabledge/requiresUserInteraction",
];

/// 审批选项（网关契约）。
pub const CHOICE_ONCE: &str = "once";
pub const CHOICE_THREAD: &str = "thread";
pub const CHOICE_ALWAYS_TOOL: &str = "always_tool";
pub const CHOICE_ALWAYS_SERVER: &str = "always_server";
pub const CHOICE_DENY: &str = "deny";

/// 无人值守档位（网关契约）。
pub const UNATTENDED_READ_ONLY: &str = "read-only";
pub const UNATTENDED_WORKSPACE_WRITE: &str = "workspace-write";
pub const UNATTENDED_FULL: &str = "full";

/// 客户端身份（§8.1）。
pub const CLIENT_NAME: &str = "StablEdge";
/// 工作目录：`<user_root>/mcp/work/<server_id>`。
pub const WORK_DIR_SEGMENTS: &[&str] = &["mcp", "work"];
/// 导出诊断：`<user_root>/mcp/diagnostics/<server>-<ms>.json`。
pub const DIAGNOSTICS_DIR_SEGMENTS: &[&str] = &["mcp", "diagnostics"];
/// 网关 search 结果固定的 kind。
pub const CATALOG_KIND_MCP: &str = "mcp";
/// 启动失败说明里 stderr 摘要前的一行标题。
pub const STDERR_SUMMARY_HEADER: &str = "stderr (last lines):";
