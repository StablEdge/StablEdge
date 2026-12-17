//! 凭据元数据（类型 / 来源，§11.1.1）的字符串常量与推断规则。值永远只在钥匙串里。

/// 导入 `"stabledge": { "credentials": { "<键>": { "kind", "source" } } }` 的字段名。
pub const SE_FIELD_CREDENTIALS: &str = "credentials";
pub const META_FIELD_KIND: &str = "kind";
pub const META_FIELD_SOURCE: &str = "source";

/// `Authorization` 请求头（比较时忽略大小写）。
pub const AUTHORIZATION_HEADER: &str = "Authorization";
/// Bearer 方案前缀；Bearer 类型写入时只填令牌，宿主补上这个前缀（比较时忽略大小写）。
pub const BEARER_SCHEME: &str = "Bearer ";

/// 名称像 API Key 的判定：大写、`-` 换 `_` 后完全相同，或以后缀结尾。
pub const API_KEY_NAME_EXACT: &[&str] = &["API_KEY", "APIKEY", "X_API_KEY", "X_APIKEY"];
pub const API_KEY_NAME_SUFFIXES: &[&str] = &["_API_KEY", "_APIKEY"];
