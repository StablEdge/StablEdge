//! 远程 MCP OAuth 2.1（MCP 授权规范：RFC 9728 / 8414 / 7591 / 7636 / 8707）的常量。
//!
//! 全部是协议规定的路径、参数名与宿主自定的时长上限；不含任何厂商地址。

use std::time::Duration;

/// 对外键命名空间：`oauth:<名>`。只有宿主内部能读写，用户命令与 `${secret:…}` 引用都拒绝。
pub const OAUTH_SECRET_NAMESPACE: &str = "oauth:";
/// 钥匙串 slot 前缀（凭据定位器组件不许 `:`）。环境变量 slot 只含大写，不会以小写 `oauth.` 开头。
pub const OAUTH_SECRET_SLOT_PREFIX: &str = "oauth.";
/// 令牌集（access / refresh / 过期时间 / 端点）。
pub const OAUTH_KEY_TOKEN: &str = "oauth:token";
/// 动态注册得到的客户端信息（client_id 等）。
pub const OAUTH_KEY_CLIENT: &str = "oauth:client";
/// `oauth:` 之后名字的长度上限（只允许 `[a-z0-9_-]`）。
pub const OAUTH_SLOT_NAME_MAX_LEN: usize = 32;
/// 单条 OAuth 存储值上限（JSON）：访问令牌可能是较长的 JWT，比普通密钥上限大。
pub const OAUTH_VALUE_MAX_BYTES: usize = 32 * 1024;

/// 过期前多久主动刷新。
pub const OAUTH_REFRESH_SKEW_MS: i64 = 5 * 60 * 1000;
/// 刷新响应丢失（网络断在半路）时，旧 refresh token 在这段时间内允许再用一次。
pub const OAUTH_REFRESH_REPLAY_WINDOW_MS: i64 = 30 * 60 * 1000;
/// 浏览器授权回调的最长等待。
pub const OAUTH_CALLBACK_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// 回调连接读请求头的超时（防止半开连接拖住监听）。
pub const OAUTH_CALLBACK_READ_TIMEOUT: Duration = Duration::from_secs(10);
/// 回调请求头最大字节数。
pub const OAUTH_CALLBACK_MAX_HEAD_BYTES: usize = 16 * 1024;
/// loopback 回调路径（重定向 URI = `http://127.0.0.1:<随机端口>/callback`）。
pub const OAUTH_CALLBACK_PATH: &str = "/callback";
/// loopback 主机：只绑 IPv4 回环，不用 `localhost`（规避解析到别处）。
pub const OAUTH_LOOPBACK_HOST: &str = "127.0.0.1";

/// 发现 / 注册 / 换令牌 / 吊销单个请求的总超时。
pub const OAUTH_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// 元数据与令牌响应体上限。
pub const OAUTH_RESPONSE_MAX_BYTES: usize = 64 * 1024;

/// RFC 9728 受保护资源元数据。
pub const WELL_KNOWN_PROTECTED_RESOURCE: &str = "/.well-known/oauth-protected-resource";
/// RFC 8414 授权服务器元数据。
pub const WELL_KNOWN_AUTHORIZATION_SERVER: &str = "/.well-known/oauth-authorization-server";
/// OpenID Connect Discovery（MCP 规范要求客户端同时尝试）。
pub const WELL_KNOWN_OPENID_CONFIGURATION: &str = "/.well-known/openid-configuration";

/// PKCE code_verifier 随机字节数（base64url 后 43 字符，RFC 7636 下限）。
pub const PKCE_VERIFIER_BYTES: usize = 32;
/// state 随机字节数。
pub const OAUTH_STATE_BYTES: usize = 32;
pub const PKCE_METHOD_S256: &str = "S256";

/// 动态注册时报的客户端名称（产品名，不是厂商名）。
pub const OAUTH_CLIENT_NAME: &str = "StablEdge";
pub const GRANT_AUTHORIZATION_CODE: &str = "authorization_code";
pub const GRANT_REFRESH_TOKEN: &str = "refresh_token";
pub const RESPONSE_TYPE_CODE: &str = "code";
pub const TOKEN_AUTH_METHOD_NONE: &str = "none";
pub const TOKEN_TYPE_BEARER: &str = "bearer";
/// `WWW-Authenticate` 质询里的 Bearer 方案名。
pub const AUTH_SCHEME_BEARER: &str = "bearer";

/// 回调页面（固定文案，不插值服务器内容）。
pub const OAUTH_CALLBACK_HTML_OK: &str = "<!doctype html><meta charset=\"utf-8\"><title>StablEdge</title><p>授权完成，可以关闭此页面并回到 StablEdge。</p>";
pub const OAUTH_CALLBACK_HTML_FAIL: &str = "<!doctype html><meta charset=\"utf-8\"><title>StablEdge</title><p>授权未完成，请回到 StablEdge 重试。</p>";

/// SE 扩展字段：导入 `"stabledge": { "oauth": true | { "scopes": [...], "resource": "..." } }`。
pub const SE_FIELD_OAUTH: &str = "oauth";
/// 启动指纹里的 OAuth 配置键（只在声明了 OAuth 时写入，已信任的服务器升级后指纹不变）。
pub const FINGERPRINT_FIELD_OAUTH: &str = "oauth";
/// scope 单项长度上限与个数上限。
pub const OAUTH_SCOPE_MAX_LEN: usize = 256;
pub const OAUTH_SCOPES_MAX: usize = 32;
