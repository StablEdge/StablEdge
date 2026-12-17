//! 纯终端代码托管（方案 C 支10b）的线上常量：方法名、能力串、桥自己的错误码
//! （`docs/error-codes.md` §92.2）、参数与应答字段名。经 `protocol::forge` 再导出；分派在
//! `forge_platform.rs`。客户端 `tui/src/protocol/forge.rs` 有同名常量，改名要两边一起改。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 账号对象（`account`、`accounts[]`）与 `forge.account.add` 同形（蛇形字段，不含令牌），另带
//! `reauth_required`（登录已失效、要重新连接）与 `cli_check_issue`（跟随 GitHub CLI 登录的账号
//! 核对不了时的原因，没有为 `null`）。平台联动的应答
//! 与图形版同名命令的 IPC 同形（camelCase）。带 `root` 的方法可选 `workspace`（项目 uuid，不给 =
//! 宿主记住的当前项目），根边界规则同 `git.*`（支10a），算不出本机根时回
//! `TUI_BRIDGE_GIT_ROOT_UNRESOLVED`。

/// 方法名。
pub(super) mod methods {
    /// 已连接的代码托管账号（能力 `forge.accounts`）：`{}` → `{accounts: [account]}`。
    pub const ACCOUNT_LIST: &str = "forge.account.list";
    /// 断开账号并删除 Keyring 里的令牌（写）：`{key, confirm: true}` → `{accounts: [account]}`（剩余账号）；CI/CD 项目绑定里引用它的条目一并清掉。
    pub const ACCOUNT_REMOVE: &str = "forge.account.remove";
    /// 本机可导入登录的命令行工具（能力 `forge.onboard`）：`{}` → `{importers: [{platform, display_name, program, params: [参数名], default_host}]}`；`params` 是 `forge.onboard.cli_import` 接受的可选参数。
    pub const ONBOARD_IMPORTERS: &str = "forge.onboard.importers";
    /// 从本机命令行工具导入账号（写，用户确认后才调）：`{platform, host?, reference?, allow_insecure_http?, confirm?}` → `{account}`；`allow_insecure_http: true` 时必须同时带 `confirm: true`。工具的错误码原样回（`FORGE_GH_*` / `FORGE_GLAB_*`），错误对象另带 `reason`（工具失败归类）与 `display_name`。
    pub const ONBOARD_CLI_IMPORT: &str = "forge.onboard.cli_import";
    /// 可创建仓库的命名空间（能力 `forge.platform`）：`{account?, root?, workspace?}` → `{namespaces: [ForgeNamespace]}`；`account` 优先，否则按 `root` 的远端选账号。
    pub const NAMESPACES: &str = "forge.platform.namespaces";
    /// 创建空的远端仓库（写）：`{root, workspace?, account, name, namespace?, visibility?, protocol?, use_existing?}` → `ForgeRepoInfo`；不执行 git 操作，加远端与推送走 `git.*`。
    pub const REPO_CREATE: &str = "forge.platform.repo_create";
    /// 从 `source` 分支发起、仍打开的合并请求：`{root, workspace?, source}` → `{merge_request: ForgeMergeRequest | null}`。
    pub const MERGE_REQUEST_FIND: &str = "forge.platform.merge_request_find";
    /// 创建合并请求（写）：`{root, workspace?, source, target?, title, body?, draft?}` → `ForgeMergeRequest`；`target` 不给取平台默认分支。
    pub const MERGE_REQUEST_CREATE: &str = "forge.platform.merge_request_create";
    /// 提交的 CI 汇总：`{root, workspace?, commit}` → `ForgeCiStatus`。
    pub const CI_STATUS: &str = "forge.platform.ci_status";

    /// 归本族分派的方法（精确认领：`forge.account.add` / `forge.token.url` 仍归账号入口，`forge.oauth.*` 仍归授权）。
    pub const ALL: [&str; 9] = [
        ACCOUNT_LIST,
        ACCOUNT_REMOVE,
        ONBOARD_IMPORTERS,
        ONBOARD_CLI_IMPORT,
        NAMESPACES,
        REPO_CREATE,
        MERGE_REQUEST_FIND,
        MERGE_REQUEST_CREATE,
        CI_STATUS,
    ];
}

/// `hello.host.capabilities` 里追加的能力串（两种宿主都列）。
pub(super) mod capabilities {
    /// 账号列表与断开。
    pub const ACCOUNTS: &str = "forge.accounts";
    /// 命名空间、建仓、合并请求、CI 状态。
    pub const PLATFORM: &str = "forge.platform";
    /// 从本机命令行工具导入账号。
    pub const ONBOARD: &str = "forge.onboard";

    pub const ALL: [&str; 3] = [ACCOUNTS, PLATFORM, ONBOARD];
}

/// 本族自己的错误码；平台与导入的错误原样回 `FORGE_*`。
pub(super) mod codes {
    /// `forge.onboard.cli_import` 的 `platform` 没有可导入登录的命令行工具，或给了这个工具不接受的参数（如对不支持跟随登录的工具给 `reference: true`）。宿主什么都没做。
    /// 处理：按 `forge.onboard.importers` 重新列出可用的工具与参数，不重试。
    pub const FORGE_IMPORT_UNSUPPORTED: &str = "TUI_BRIDGE_FORGE_IMPORT_UNSUPPORTED";
}

/// 参数与应答字段名。
pub(super) mod fields {
    pub const KEY: &str = "key";
    pub const ACCOUNT: &str = "account";
    pub const ACCOUNTS: &str = "accounts";
    pub const ROOT: &str = "root";
    pub const PLATFORM: &str = "platform";
    pub const NAMESPACE: &str = "namespace";
    pub const NAMESPACES: &str = "namespaces";
    pub const NAME: &str = "name";
    pub const VISIBILITY: &str = "visibility";
    pub const PROTOCOL: &str = "protocol";
    pub const USE_EXISTING: &str = "use_existing";
    pub const SOURCE: &str = "source";
    pub const TARGET: &str = "target";
    pub const TITLE: &str = "title";
    pub const BODY: &str = "body";
    pub const DRAFT: &str = "draft";
    pub const COMMIT: &str = "commit";
    pub const MERGE_REQUEST: &str = "merge_request";
    pub const IMPORTERS: &str = "importers";
    pub const DISPLAY_NAME: &str = "display_name";
    pub const PROGRAM: &str = "program";
    pub const PARAMS: &str = "params";
    pub const DEFAULT_HOST: &str = "default_host";
    pub const CLI_CHECK_ISSUE: &str = "cli_check_issue";
    pub const REAUTH_REQUIRED: &str = "reauth_required";
    /// 导入失败时错误对象里的工具失败归类：`not_installed` / `not_logged_in` / `tool_failed` / `token_expiring`。
    pub const REASON: &str = "reason";
}

/// 本族的文案键（`tui.json` 的 `bridge.*`）。
pub(super) mod keys {
    pub const IMPORT_UNSUPPORTED: &str = "tui:bridge.forgeImportUnsupported";
}
