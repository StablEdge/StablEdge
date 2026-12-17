//! 纯终端通道的下载地址：策略接口不给下载地址（签名地址 600 秒就过期，策略又会被缓存），
//! 拿到 `latest_version`（Linux 还有 `latest_revision`）以后再调 `/artifact` 取。
//!
//! - 回显的 `role` / `version` / `installer_kind` 和请求的不一致：不给任何下载地址
//!   （[`Download::Withheld`]），只记 warn，版本提示照旧；
//! - 调不通、回了错误、地址不是 https：退回下载页（`download_site_url` → `download_page_url` → 常量）；
//! - 签名地址快过期或过期以后，也退回下载页。

use chrono::{DateTime, Utc};
use serde_json::Value;

use super::channel::{self, InstallerKind, INSTALLER_KIND_FIELD, ROLE_FIELD, ROLE_TERMINAL};
use super::platform::{self, Query, Target};
use super::HTTPS_PREFIX;
use crate::tui_bridge::LOG_TARGET;

/// 按版本取包的公开接口（nginx 别名，与 npm 启动器 `release-api.mjs` 同一条）。
pub(super) const ARTIFACT_PATH: &str = "/api/v1/desktop/updates/artifact";
const VERSION_FIELD: &str = "version";
const REVISION_PARAM: &str = "revision";
const LATEST_REVISION_FIELD: &str = "latest_revision";
const URL_FIELD: &str = "url";
const EXPIRES_AT_FIELD: &str = "expires_at";
/// DAB 签名地址的默认有效期（`expires_at` 读不出时按它算）。
const DEFAULT_URL_TTL_SECS: i64 = 600;
/// 离过期不到这么久就不再给出去，留出用户点开的时间。
const EXPIRY_MARGIN_SECS: i64 = 30;

/// `/artifact` 给的签名地址和它的过期时间。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ArtifactLink {
    pub(super) url: String,
    pub(super) expires_at: DateTime<Utc>,
}

/// 提示里的下载地址从哪来。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Download {
    /// 下载页（图形版通道、`/artifact` 调不通、签名地址过期）。
    Page,
    /// `/artifact` 给的签名地址，过期前用它。
    Artifact(ArtifactLink),
    /// 回显和请求的不一致：不给任何下载地址。
    Withheld,
}

impl Download {
    /// 这一刻给客户端的下载地址；`page` 是下载页。
    pub(super) fn url_at<'a>(&'a self, page: &'a str, now: DateTime<Utc>) -> &'a str {
        match self {
            Self::Artifact(link)
                if link.expires_at - chrono::Duration::seconds(EXPIRY_MARGIN_SECS) > now =>
            {
                &link.url
            }
            Self::Page | Self::Artifact(_) => page,
            Self::Withheld => "",
        }
    }
}

/// `/artifact` 的查询参数：版本、平台、`role=terminal`，策略给了修订号就带 `revision`，
/// 有包类型就带 `installer_kind`（Windows 不带，取 zip）。
pub(super) fn query(
    policy: &Value,
    version: &str,
    target: &Target,
    installer_kind: Option<InstallerKind>,
) -> Query {
    let mut query = vec![(VERSION_FIELD, version.to_owned())];
    query.extend(platform::artifact_query(target));
    query.push((ROLE_FIELD, ROLE_TERMINAL.to_owned()));
    if let Some(revision) = policy.get(LATEST_REVISION_FIELD).and_then(Value::as_u64) {
        query.push((REVISION_PARAM, revision.to_string()));
    }
    if let Some(kind) = installer_kind {
        query.push((INSTALLER_KIND_FIELD, kind.wire_name().to_owned()));
    }
    query
}

/// 为什么没用 `/artifact` 的地址（只进日志）。
#[derive(Debug, PartialEq, Eq)]
enum Rejected {
    /// 回显和请求的不一致（可能是错的包）：不给任何下载地址。
    Mismatch(&'static str),
    /// 地址用不了：退回下载页。
    Unusable(&'static str),
}

/// 回显的包类型：没有或 `null` 为 `Some(None)`（压缩包），认不出的取值为 `None`。
fn echoed_kind(response: &Value) -> Option<Option<InstallerKind>> {
    match response.get(INSTALLER_KIND_FIELD) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(text)) => InstallerKind::from_wire(text).map(Some),
        Some(_) => None,
    }
}

/// `/artifact` 应答 → 签名地址。
fn link_from(
    response: &Value,
    version: &str,
    installer_kind: Option<InstallerKind>,
    now: DateTime<Utc>,
) -> Result<ArtifactLink, Rejected> {
    if !channel::role_is(response, ROLE_TERMINAL) {
        return Err(Rejected::Mismatch(ROLE_FIELD));
    }
    let echoed_version = response.get(VERSION_FIELD).and_then(Value::as_str);
    if echoed_version.map(str::trim) != Some(version) {
        return Err(Rejected::Mismatch(VERSION_FIELD));
    }
    if echoed_kind(response) != Some(installer_kind) {
        return Err(Rejected::Mismatch(INSTALLER_KIND_FIELD));
    }
    let url = response
        .get(URL_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| url.starts_with(HTTPS_PREFIX))
        .ok_or(Rejected::Unusable(URL_FIELD))?;
    let expires_at = response
        .get(EXPIRES_AT_FIELD)
        .and_then(Value::as_str)
        .and_then(|text| DateTime::parse_from_rfc3339(text.trim()).ok())
        .map(|at| at.with_timezone(&Utc))
        .unwrap_or_else(|| now + chrono::Duration::seconds(DEFAULT_URL_TTL_SECS));
    Ok(ArtifactLink {
        url: url.to_owned(),
        expires_at,
    })
}

/// `/artifact` 的结果 → 下载地址从哪来。不一致记 warn，调不通只记 info；都不影响版本提示。
pub(super) fn outcome(
    response: Result<Value, String>,
    version: &str,
    installer_kind: Option<InstallerKind>,
    now: DateTime<Utc>,
) -> Download {
    let response = match response {
        Ok(response) => response,
        Err(error) => {
            tracing::info!(target: LOG_TARGET, %error, "terminal artifact lookup failed");
            return Download::Page;
        }
    };
    match link_from(&response, version, installer_kind, now) {
        Ok(link) => Download::Artifact(link),
        Err(Rejected::Mismatch(mismatched)) => {
            tracing::warn!(target: LOG_TARGET, mismatched, "terminal artifact echo mismatch");
            Download::Withheld
        }
        Err(Rejected::Unusable(unusable)) => {
            tracing::info!(target: LOG_TARGET, unusable, "terminal artifact unusable");
            Download::Page
        }
    }
}
