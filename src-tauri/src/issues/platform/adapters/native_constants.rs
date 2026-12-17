//! 内置平台（代码托管、项目管理）在规格表里用到的标识、凭据字段与选项键。两种形态都编：规格表
//! （`platform::table`）、连接中心、接单都按它认平台；团队版的任务同步（`issues::sync::constants`
//! 等）从这里再导出，取值不变。

/// 平台标识（库、Keyring 条目名、前端共用）。
pub const PLATFORM_GITHUB: &str = "github";
pub const PLATFORM_FEISHU_PROJECT: &str = "feishu_project";

/// 生产 API 基址。测试经适配器构造参数注入本地 mock 地址。
pub const GITHUB_API_BASE: &str = "https://api.github.com";
pub const FEISHU_PROJECT_API_BASE: &str = "https://project.feishu.cn";

/// 运行时轮询外部变更的间隔；启动时立刻补拉一次。
pub const POLL_INTERVAL_MS: i64 = 60_000;

/// 凭据字段名（与前端 `ISSUE_SYNC_FIELD` 一致）。
pub const FIELD_TOKEN: &str = "token";
pub const FIELD_PLUGIN_ID: &str = "plugin_id";
pub const FIELD_PLUGIN_SECRET: &str = "plugin_secret";
pub const FIELD_USER_KEY: &str = "user_key";
pub const GITHUB_CREDENTIAL_FIELDS: &[&str] = &[FIELD_TOKEN];
pub const FEISHU_PROJECT_CREDENTIAL_FIELDS: &[&str] =
    &[FIELD_PLUGIN_ID, FIELD_PLUGIN_SECRET, FIELD_USER_KEY];

/// 绑定选项键：飞书项目的工作项类型（GitHub 只用 `target` = `owner/repo`）。
pub const OPTION_WORK_ITEM_TYPE: &str = "work_item_type_key";
/// 飞书项目插件凭证类型的选项键与开发版取值。
pub const OPTION_PLUGIN_TOKEN_TYPE: &str = "plugin_token_type";
pub const OPTION_TOKEN_VIRTUAL: &str = "virtual";
