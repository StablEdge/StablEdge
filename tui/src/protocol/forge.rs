//! 纯终端代码托管（方案 C 支10b）的线上常量：字面值逐字照抄宿主 `tui_bridge/protocol_forge.rs`。
//! 能力串宿主必须明确列出才算有（老宿主没有这些方法）。
//!
//! 账号对象是蛇形字段（同 `forge.account.add`），平台联动的应答同图形版 IPC（camelCase）。

/// 方法名。
pub mod methods {
    pub const ACCOUNT_LIST: &str = "forge.account.list";
    pub const ACCOUNT_REMOVE: &str = "forge.account.remove";
    pub const ONBOARD_IMPORTERS: &str = "forge.onboard.importers";
    pub const ONBOARD_CLI_IMPORT: &str = "forge.onboard.cli_import";
    pub const NAMESPACES: &str = "forge.platform.namespaces";
    pub const REPO_CREATE: &str = "forge.platform.repo_create";
    pub const MERGE_REQUEST_FIND: &str = "forge.platform.merge_request_find";
    pub const MERGE_REQUEST_CREATE: &str = "forge.platform.merge_request_create";
    pub const CI_STATUS: &str = "forge.platform.ci_status";
}

/// `hello.host.capabilities` 里的能力串。
pub mod capabilities {
    pub const ACCOUNTS: &str = "forge.accounts";
    pub const PLATFORM: &str = "forge.platform";
    pub const ONBOARD: &str = "forge.onboard";
}

/// 客户端要分支处理的错误码。
pub mod codes {
    /// 破坏性操作没带 `confirm: true`（同能力管理面）。
    pub const CONFIRM_REQUIRED: &str = "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED";
}

/// 请求与应答字段名（请求是蛇形；平台 DTO 是 camelCase，见 [`dto`]）。
pub mod fields {
    pub const KEY: &str = "key";
    pub const CONFIRM: &str = "confirm";
    pub const ACCOUNT: &str = "account";
    pub const ACCOUNTS: &str = "accounts";
    pub const ROOT: &str = "root";
    pub const WORKSPACE: &str = "workspace";
    pub const PLATFORM: &str = "platform";
    pub const HOST: &str = "host";
    pub const REFERENCE: &str = "reference";
    pub const ALLOW_INSECURE_HTTP: &str = "allow_insecure_http";
    pub const NAMESPACE: &str = "namespace";
    pub const NAMESPACES: &str = "namespaces";
    pub const NAME: &str = "name";
    pub const VISIBILITY: &str = "visibility";
    pub const PROTOCOL: &str = "protocol";
    pub const USE_EXISTING: &str = "use_existing";
    pub const SOURCE: &str = "source";
    pub const TARGET: &str = "target";
    pub const TITLE: &str = "title";
    pub const DRAFT: &str = "draft";
    pub const COMMIT: &str = "commit";
    pub const MERGE_REQUEST: &str = "merge_request";
    pub const IMPORTERS: &str = "importers";
    pub const DISPLAY_NAME: &str = "display_name";
    pub const PROGRAM: &str = "program";
    pub const PARAMS: &str = "params";
    pub const DEFAULT_HOST: &str = "default_host";
    // 账号对象
    pub const LOGIN: &str = "login";
    pub const TOKEN_MASK: &str = "token_mask";
    pub const MISSING_SCOPES: &str = "missing_scopes";
    pub const REAUTH_REQUIRED: &str = "reauth_required";
    pub const CLI_CHECK_ISSUE: &str = "cli_check_issue";
    /// 导入失败时错误对象里的工具失败归类与工具显示名。
    pub const REASON: &str = "reason";
}

/// 平台联动 DTO 的字段名（图形版 camelCase）。
pub mod dto {
    pub const PATH: &str = "path";
    pub const DISPLAY_NAME: &str = "displayName";
    pub const KIND: &str = "kind";
    pub const FULL_PATH: &str = "fullPath";
    pub const WEB_URL: &str = "webUrl";
    pub const REMOTE_URL: &str = "remoteUrl";
    pub const CREATED: &str = "created";
    pub const NUMBER: &str = "number";
    pub const URL: &str = "url";
    pub const TITLE: &str = "title";
    pub const TARGET_BRANCH: &str = "targetBranch";
    pub const DRAFT: &str = "draft";
    pub const STATE: &str = "state";
    pub const FAILED_RUNS: &str = "failedRuns";
    pub const SUPPORTED: &str = "supported";
}

/// 枚举取值（宿主 serde 名）。
pub mod values {
    pub const VISIBILITY_PUBLIC: &str = "public";
    pub const PROTOCOL_SSH: &str = "ssh";
    pub const CI_PENDING: &str = "pending";
    pub const CI_SUCCESS: &str = "success";
    pub const CI_FAILURE: &str = "failure";
    pub const CI_NONE: &str = "none";
}
