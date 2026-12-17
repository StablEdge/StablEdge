//! 一次查询：问策略接口，按回显定通道；纯终端通道有新版时再问 `/artifact` 要下载地址
//! （没有包的 `without_package` 提示不问，直接用说明页）。
//!
//! HTTP 由调用方注入（`get(路径, 查询参数)` → 应答 JSON），单测不出网。

use std::future::Future;

use chrono::{DateTime, Utc};
use serde_json::Value;

use super::artifact::{self, Download};
use super::channel::{self, Channel, InstallerKind};
use super::platform::{Query, Target};
use super::{notice_from, source, UpdateNotice, POLICY_PATH};
use crate::tui_bridge::LOG_TARGET;

/// 查什么、怎么退。
pub(super) struct Lookup<'a> {
    /// 这个宿主要查的通道（[`channel::requested`]）。
    pub(super) channel: Channel,
    /// 策略接口的平台参数（[`super::platform::query`]），通道参数在这里补。
    pub(super) query: Query,
    pub(super) target: &'a Target,
    /// 纯终端包的包类型（[`channel::terminal_installer_kind`]）。
    pub(super) installer_kind: Option<InstallerKind>,
    /// 策略没给下载页时用的常量下载页。
    pub(super) fallback_page: &'a str,
    pub(super) now: DateTime<Utc>,
}

/// 一次查询的结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Fetched {
    pub(super) channel: Channel,
    /// 有新版时的提示（`download_url` 是下载页；签名地址在 `download` 里）。
    pub(super) notice: Option<UpdateNotice>,
    pub(super) download: Download,
}

impl Fetched {
    fn without_notice(channel: Channel) -> Self {
        Self {
            channel,
            notice: None,
            download: Download::Page,
        }
    }
}

/// 问一次。策略接口调不通算查失败（`Err`）；`/artifact` 调不通不算，只退回下载页。
pub(super) async fn resolve<F, Fut>(get: F, lookup: Lookup<'_>) -> Result<Fetched, String>
where
    F: Fn(&'static str, Query) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let query = channel::policy_query(lookup.query, lookup.channel, lookup.installer_kind);
    let body = get(POLICY_PATH, query).await?;
    let channel = channel::echoed(&body, lookup.channel);
    if channel == Channel::Unavailable {
        // 旧 DAB 会忽略 `role` 照图形版回答：整份应答都不用，免得被引去下载图形版的包。
        tracing::info!(target: LOG_TARGET, "terminal update channel unavailable");
        return Ok(Fetched::without_notice(channel));
    }
    let Some(notice) = notice_from(&body, lookup.fallback_page).map(source::tag) else {
        return Ok(Fetched::without_notice(channel));
    };
    let download = if channel == Channel::Terminal && notice.without_package != Some(true) {
        let version = notice.latest_version.as_str();
        let query = artifact::query(&body, version, lookup.target, lookup.installer_kind);
        let response = get(artifact::ARTIFACT_PATH, query).await;
        artifact::outcome(response, version, lookup.installer_kind, lookup.now)
    } else {
        Download::Page
    };
    Ok(Fetched {
        channel,
        notice: Some(notice),
        download,
    })
}

#[cfg(test)]
#[path = "lookup_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "without_package_tests.rs"]
mod without_package_tests;
