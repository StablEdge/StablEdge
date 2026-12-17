//! origin 规范化（对齐稿 v0.1 §3.4「origin 规范化」）。
//!
//! 信任表登记和出口放行判断用同一个函数：scheme、host 小写，去掉默认端口（http 80、https 443）
//! 和路径、查询串，IDN 转 punycode（`url` 的 origin ASCII 序列化）。只认 http / https，
//! 不许带用户名密码。实现照搬 Me 的 `me_core::origins::normalize_origin`，Me 改为调用这里。

use std::fmt;

/// 规范化成 origin（`scheme://host[:port]`，默认端口省略）；不合规返回 `None`。
/// 可以直接传 `base_url` 或完整请求 URL。
pub(crate) fn normalize(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none_or(str::is_empty)
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// 已规范化的 origin。只能经 [`NormalizedOrigin::parse`] 构造，拿到它就不用再规范化一遍。
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct NormalizedOrigin(String);

impl NormalizedOrigin {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        normalize(raw).map(Self)
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for NormalizedOrigin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
#[path = "origin_tests.rs"]
mod tests;
