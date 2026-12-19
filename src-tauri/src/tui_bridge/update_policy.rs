//! 更新策略：宿主自己问 DAB，告诉终端客户端「有没有新版、是不是强制更新」。StablEdge Me 没有 DAB，改读
//! GitHub 上的静态策略文件（[`static_source`]），按形态分派在 [`source::fetch`]；下面说的是团队版。
//!
//! 图形版的检查、提示和挡操作的弹窗都在前端（`src/api/updatePolicy.ts`、`features/updates/`），
//! 无窗口宿主里那个弹窗没人看得见，所以桥这边自己查一份：
//! - 同一个公开接口（不带用户凭据），参数算法与 `src/api/updateTarget.ts` 一致；
//! - DAB 地址取终端登录同一张内置服务器表（[`super::servers`]），不写死任何地址；
//! - 下载页：按 `download_site_url` → `download_page_url` → 图形版「打开下载页」那个地址的顺序取，
//!   只收 https（DAB 0.4.7 对齐稿 v2 §2；常量编译期从 `updatePolicyConstants.ts` 读，不另存一份）。
//!
//! 宿主起桥时开一个后台任务：先查一次，之后每 [`REFRESH_EVERY`] 再查；查不到隔
//! [`RETRY_AFTER_FAILURE`] 重试，期间沿用上次的结果。结果放进 `hello` 应答的 `update`，变化时
//! 广播 `update_policy`。最近一次没查到、手里也没有上次的结果时 `update` 是 `{check_failed: true}`，
//! 客户端据此给一行轻提示（老客户端没有 `latest_version` 就当没有新版，不受影响）。强制更新时 `turn.send` 在宿主这边就拒绝（错误码 `UPDATE_REQUIRED`），
//! 旧客户端不认新字段也发不出消息。低于底线又没有终端包时提示带 `without_package: true`、不写版本号，
//! 只给说明页、不挡发送（同图形版）。
//!
//! 更新通道（[`channel`]）：纯终端宿主查 `role=terminal`，没回显就是 `{channel: "unavailable"}`，不提示、
//! 不强更；有新版时再调 `/artifact` 取下载地址（[`artifact`]）。`update` 里的对象都带 `channel`。

use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;

use super::protocol::{events, BridgeError};
use super::{broadcast, LOG_TARGET};
use artifact::Download;
use channel::{Channel, CHANNEL_FIELD};
use lookup::Fetched;

mod artifact;
mod channel;
mod dab_source;
mod identity;
mod lookup;
mod source;
mod static_source;

/// 与图形版同一个公开接口（nginx 别名，见 DAB `docs/api/desktop-updates.md`）。
const POLICY_PATH: &str = "/api/v1/desktop/updates/policy";
const REFRESH_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(10 * 60);
/// 整份图形版常量含团队版下载页，Me 只在单测中用它核对通道和上限。
#[cfg(any(test, not(feature = "me")))]
const CONSTANTS_SOURCE: &str = include_str!("../../../src/api/updatePolicyConstants.ts");
const ME_URLS_SOURCE: &str = include_str!("../../../src/api/meUpdateUrls.ts");
#[cfg(feature = "me")]
const DOWNLOAD_PAGE: (&str, &str) = (ME_URLS_SOURCE, "ME_DOWNLOAD_PAGE_URL =");
#[cfg(not(feature = "me"))]
const DOWNLOAD_PAGE: (&str, &str) = (CONSTANTS_SOURCE, "TEAM_DOWNLOAD_PAGE_URL =");
const QUOTE: char = '"';
const HTTPS_PREFIX: &str = "https://";
/// 「最近一次没查到」的字段名（`update` 为 `{check_failed: true}`）。
const CHECK_FAILED_FIELD: &str = "check_failed";

/// 告诉客户端的更新提示；没有新版时整个是 `null`。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct UpdateNotice {
    pub force_update: bool,
    pub latest_version: String,
    pub download_url: String,
    /// 宿主的安装来源：`installer` / `npm` / `terminal_zip`。只增的可选字段，没有时不写，
    /// 旧客户端忽略它；客户端缺字段按 `installer` 处理。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_source: Option<&'static str>,
    /// 低于底线又没有终端包（DAB `force_without_package`）时为 `true`：`latest_version` 是空串，
    /// `download_url` 是说明页，只提示、不挡 `turn.send`（同图形版 `belowFloorWithoutPackage`）。
    /// 只增的可选字段，平时不写；旧客户端没有版本号就当没有新版。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub without_package: Option<bool>,
}

mod platform;

/// 上次查到的提示和通道，以及最近一次有没有查失败（失败时提示沿用上次的）。
#[derive(Clone, Debug, PartialEq, Eq)]
struct PolicyState {
    notice: Option<UpdateNotice>,
    check_failed: bool,
    /// 上次查到的通道；还没查过时是这个宿主要查的通道。
    channel: Channel,
    /// 提示里的下载地址从哪来（纯终端通道可能是 `/artifact` 的签名地址）。
    download: Download,
}

impl PolicyState {
    const INITIAL: Self = Self {
        notice: None,
        check_failed: false,
        channel: channel::requested(),
        download: Download::Page,
    };
}

static STATE: Mutex<PolicyState> = Mutex::new(PolicyState::INITIAL);

fn state() -> std::sync::MutexGuard<'static, PolicyState> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 这一刻给客户端的提示：下载地址按 [`Download::url_at`] 取（签名地址过期就退回下载页）。
fn effective(state: &PolicyState, now: DateTime<Utc>) -> Option<UpdateNotice> {
    let notice = state.notice.as_ref()?;
    Some(UpdateNotice {
        download_url: state.download.url_at(&notice.download_url, now).to_owned(),
        ..notice.clone()
    })
}

/// 只有一个字段的对象。
fn object_with(field: &str, value: Value) -> Value {
    Value::Object([(field.to_owned(), value)].into_iter().collect())
}

/// 状态 → `update`：通道不可用给 `{channel: "unavailable"}`；有提示给提示；没有提示且最近一次
/// 没查到给 `{check_failed: true}`；否则 `null`。对象都带 `channel`。
fn render_at(state: &PolicyState, now: DateTime<Utc>) -> Value {
    let mut value = match effective(state, now) {
        Some(notice) => serde_json::to_value(notice).unwrap_or(Value::Null),
        None if state.channel == Channel::Unavailable => Value::Object(Default::default()),
        None if state.check_failed => object_with(CHECK_FAILED_FIELD, Value::Bool(true)),
        None => Value::Null,
    };
    if let Some(object) = value.as_object_mut() {
        object.insert(CHANNEL_FIELD.to_owned(), state.channel.wire_name().into());
    }
    value
}

fn render(state: &PolicyState) -> Value {
    render_at(state, Utc::now())
}

/// `hello` 里的 `update`：没有新版（或还没查过）为 `null`。
pub(super) fn current() -> Value {
    render(&state())
}

/// 强制更新时拒绝；通道不可用时没有提示，永远不挡；没有包（`without_package`）只提示、不挡。
fn guard(state: &PolicyState, now: DateTime<Utc>) -> Result<(), BridgeError> {
    match effective(state, now) {
        Some(notice) if notice.force_update && notice.without_package != Some(true) => {
            Err(source::required(&notice))
        }
        _ => Ok(()),
    }
}

/// `turn.send` 前调用：强制更新时拒绝。
pub(super) fn guard_send() -> Result<(), BridgeError> {
    guard(&state(), Utc::now())
}

/// 图形版「打开下载页」的地址（从常量源码里取）。
fn default_download_page() -> &'static str {
    let (source, marker) = DOWNLOAD_PAGE;
    constant_url(source, marker)
}

/// 常量源码里 `<名字> =` 后面的第一个双引号字符串（可以换行）；找不到为空串。
fn constant_url(source: &'static str, marker: &str) -> &'static str {
    let Some(start) = source.find(marker) else {
        return "";
    };
    let rest = &source[start + marker.len()..];
    let Some(open) = rest.find(QUOTE) else {
        return "";
    };
    let body = &rest[open + 1..];
    body.find(QUOTE).map_or("", |close| &body[..close])
}

/// 策略应答 → 提示。认两种：`update_available == true` 且带版本号的新版；低于底线又没有包
/// （`update_available == false && force_update == true`），这时不写版本号、标 `without_package`，
/// 只给说明页。下载页 / 说明页只接受 https。
fn notice_from(response: &Value, fallback_page: &str) -> Option<UpdateNotice> {
    let flag = |name: &str| response.get(name).and_then(Value::as_bool);
    let force_update = flag("force_update") == Some(true);
    let without_package = flag("update_available") == Some(false) && force_update;
    let version = match flag("update_available") {
        _ if without_package => "",
        Some(true) => response
            .get("latest_version")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())?,
        _ => return None,
    };
    let https_field = |name: &str| {
        response
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|url| url.starts_with(HTTPS_PREFIX))
    };
    let page = https_field("download_site_url")
        .or_else(|| https_field("download_page_url"))
        .unwrap_or(fallback_page);
    Some(UpdateNotice {
        force_update,
        latest_version: version.to_owned(),
        download_url: page.to_owned(),
        install_source: None,
        without_package: without_package.then_some(true),
    })
}

/// 改状态；告诉客户端的 `update` 变了就广播（第一次查到「没有新版」不广播）。
fn apply(change: impl FnOnce(&mut PolicyState)) {
    let (before, after) = {
        let mut guard = state();
        let before = render(&guard);
        change(&mut guard);
        (before, render(&guard))
    };
    if before != after {
        broadcast::publish(events::UPDATE_POLICY, after);
    }
}

/// 查到了：记下新结果（提示、通道、下载地址），清掉失败标记。
fn store(fetched: Fetched) {
    apply(|state| {
        state.notice = fetched.notice;
        state.channel = fetched.channel;
        state.download = fetched.download;
        state.check_failed = false;
    });
}

/// 没查到：提示沿用上次的，只记下失败（手里没有提示时客户端才看得到）。
fn mark_failed() {
    apply(|state| state.check_failed = true);
}

/// 起桥时调用一次：后台定时查。自检模式不查（不出网）。
pub(super) fn spawn_refresh() {
    if super::is_self_check() {
        return;
    }
    crate::runtime::spawn_background(async move {
        loop {
            let wait = match source::fetch().await {
                Ok(fetched) => {
                    store(fetched);
                    REFRESH_EVERY
                }
                Err(error) => {
                    tracing::info!(target: LOG_TARGET, %error, "update policy check failed");
                    if source::REPORTS_FAILURE {
                        mark_failed();
                    }
                    RETRY_AFTER_FAILURE
                }
            };
            tokio::time::sleep(wait).await;
        }
    });
}

#[cfg(test)]
#[path = "update_policy_tests.rs"]
mod tests;
