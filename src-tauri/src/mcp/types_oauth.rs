//! 远程 MCP OAuth 2.1 的配置与视图 DTO（camelCase，经 specta 导出给前端）。
//!
//! 配置只声明「这台服务器走 OAuth」以及可选的 scope / resource；授权服务器一律按 MCP 授权规范
//! 自动发现，不写死任何厂商地址。令牌、客户端注册信息只在宿主钥匙串（`oauth.token` /
//! `oauth.client` 两个 slot），这里的视图都不带值。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 客户端注册方式。目前只有动态注册（RFC 7591，公共客户端）；留成枚举便于以后加预注册。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum McpOAuthRegistration {
    #[default]
    Dynamic,
}

/// 服务器配置里的 `oauth` 字段（导入时来自 `stabledge.oauth`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct McpOAuthConfig {
    /// 请求的 scope；为空时按 401 质询的 `scope`，再按受保护资源元数据的 `scopes_supported`。
    pub scopes: Vec<String>,
    /// RFC 8707 `resource` 参数；为空时用受保护资源元数据里的 `resource`，再退回服务器 URL。
    pub resource: Option<String>,
    pub registration: McpOAuthRegistration,
}

/// 登录状态视图（不含任何令牌值）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpOAuthStatus {
    /// 配置里声明了 OAuth。
    pub configured: bool,
    /// 钥匙串里有令牌。
    pub signed_in: bool,
    /// 运行时判定需要（重新）登录：未登录、刷新被拒或刷新后仍 401。
    pub needs_auth: bool,
    /// 访问令牌过期时间（毫秒）；服务器没给 `expires_in` 时为空。
    pub expires_at_ms: Option<i64>,
    /// 授权服务器实际授予的 scope（原样，空格分隔）。
    pub scope: Option<String>,
    /// 客户端注册时间（毫秒）。
    pub registered_at_ms: Option<i64>,
}
