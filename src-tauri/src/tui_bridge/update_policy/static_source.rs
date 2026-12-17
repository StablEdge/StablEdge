//! StablEdge Me 的更新策略来源：没有 DAB，读和图形版同一个静态文件 `update-policy.json`
//! （和 `latest.json` 一起挂在 GitHub 最新 Release 上）。只提示，不自动装。
//!
//! 读法照图形版 `src/api/staticUpdatePolicy.ts`：不带鉴权头、跟随重定向（GitHub 实测两跳 302）、
//! 不看 Content-Type、正文上限 64 KB、15 秒超时。地址取 `updatePolicyConstants.ts` 的
//! `ME_UPDATE_POLICY_URLS`，按顺序试（先 GitHub，再国内备用 stabledge.cn），第一个读到的为准；
//! 升级测试包由 build-me 经环境变量 `VITE_STABLEDGE_ME_UPDATE_POLICY_URL` 注入，只用这一个
//! （编译期读，只收 https）。
//!
//! 判断（纯函数 [`notice_for`]）：
//! - 纯终端宿主只看 `terminal: {latest_version, min_version?, targets?}`：终端包会晚于图形包补挂，
//!   没有这一段就不提示；`targets` 列这一版已挂上的终端包（`windows-x64`、`linux-deb`、`linux-rpm`），
//!   本机的键（[`local_terminal_target`]）不在里面也不提示，没有 `targets` 按全都有；
//! - 图形版宿主以终端模式跑时看顶层的 `latest_version` / `min_version`（同图形版）；
//! - 清单版本高于本机才提示，本机低于 `min_version` 才强制；下载页取顶层 `download_site_url`
//!   （只收 https、主机在白名单 [`DOWNLOAD_HOSTS`]），不合格用发行页（`ME_DOWNLOAD_PAGE_URL`）。
//!
//! 读不到（断网、404、太大、不是 JSON 对象）当没有新版，客户端不显示「查不到」（同图形版后台检查）。

use std::time::Duration;

use semver::Version;
use serde_json::Value;

use super::artifact::Download;
use super::channel::{self, Channel, InstallerKind};
use super::lookup::Fetched;
use super::{default_download_page, source, UpdateNotice, CONSTANTS_SOURCE, HTTPS_PREFIX};

/// 常量源码里地址数组的开头；数组到 `];` 为止，里面每个双引号字符串是一个地址。
const POLICY_URLS_MARKER: &str = "ME_UPDATE_POLICY_URLS: readonly string[] = [";
const ARRAY_END: &str = "];";
const QUOTE: char = '"';
const POLICY_URL_OVERRIDE: Option<&str> = option_env!("VITE_STABLEDGE_ME_UPDATE_POLICY_URL");
/// 与 `updatePolicyConstants.ts` 的 `STATIC_POLICY_*` 同值（单测核对）。
pub(super) const MAX_BYTES: usize = 64 * 1024;
pub(super) const MAX_REDIRECTS: usize = 5;
pub(super) const TIMEOUT: Duration = Duration::from_secs(15);
/// 与 `updatePolicyConstants.ts` 的 `STATIC_POLICY_DOWNLOAD_HOSTS` 同一组（单测核对）。
pub(super) const DOWNLOAD_HOSTS: [&str; 5] = [
    "github.com",
    "stabledge.com",
    "www.stabledge.com",
    "stabledge.cn",
    "www.stabledge.cn",
];

const TERMINAL_FIELD: &str = "terminal";
const TARGETS_FIELD: &str = "targets";
const LATEST_FIELD: &str = "latest_version";
const MIN_FIELD: &str = "min_version";
const DOWNLOAD_SITE_FIELD: &str = "download_site_url";
const VERSION_PREFIX: char = 'v';
/// `terminal.targets` 的取值。
pub(super) const TARGET_WINDOWS_X64: &str = "windows-x64";
pub(super) const TARGET_LINUX_DEB: &str = "linux-deb";
pub(super) const TARGET_LINUX_RPM: &str = "linux-rpm";
/// 读不到时的原因（只进日志）。
const TOO_LARGE: &str = "update policy file too large";
const NOT_AN_OBJECT: &str = "update policy file is not a JSON object";
const NO_URL: &str = "no update policy url";

/// 策略文件地址（按顺序试）：测试包注入的只用它（只收 https），否则用图形版常量里的正式地址。
pub(super) fn policy_urls() -> Vec<&'static str> {
    if let Some(url) = POLICY_URL_OVERRIDE
        .map(str::trim)
        .filter(|url| url.starts_with(HTTPS_PREFIX))
    {
        return vec![url];
    }
    constant_urls(CONSTANTS_SOURCE)
}

/// `ME_UPDATE_POLICY_URLS` 数组里的 https 地址，保持原顺序；找不到为空。
fn constant_urls(source: &'static str) -> Vec<&'static str> {
    let Some(start) = source.find(POLICY_URLS_MARKER) else {
        return Vec::new();
    };
    let rest = &source[start + POLICY_URLS_MARKER.len()..];
    let block = &rest[..rest.find(ARRAY_END).unwrap_or(0)];
    block
        .split(QUOTE)
        .skip(1)
        .step_by(2)
        .filter(|url| url.starts_with(HTTPS_PREFIX))
        .collect()
}

/// 本机终端包在 `terminal.targets` 里的键；认不出的平台为 `None`（文件带 `targets` 时就不提示）。
/// Windows 只有 x64 包；Linux 按包类型（Linux 线的 [`channel::terminal_installer_kind`]）。
pub(super) fn local_terminal_target() -> Option<&'static str> {
    if cfg!(all(windows, target_arch = "x86_64")) {
        return Some(TARGET_WINDOWS_X64);
    }
    channel::terminal_installer_kind().map(|kind| match kind {
        InstallerKind::Deb => TARGET_LINUX_DEB,
        InstallerKind::Rpm => TARGET_LINUX_RPM,
    })
}

/// 读一次；读到了按本机版本算出提示（下载地址只有下载页，没有签名地址）。
pub(super) async fn fetch() -> Result<Fetched, String> {
    let channel = channel::requested();
    let file = first_file(&policy_urls()).await?;
    let notice = notice_for(
        &file,
        channel,
        env!("CARGO_PKG_VERSION"),
        local_terminal_target(),
        default_download_page(),
    );
    Ok(Fetched {
        channel,
        notice: notice.map(source::tag),
        download: Download::Page,
    })
}

/// 策略文件 → 提示（纯函数）。没有新版、本平台的包还没挂、字段不合格都为 `None`。
pub(super) fn notice_for(
    file: &Value,
    channel: Channel,
    current_version: &str,
    local_target: Option<&str>,
    fallback_page: &str,
) -> Option<UpdateNotice> {
    let section = if channel == Channel::Gui {
        file
    } else {
        let section = file.get(TERMINAL_FIELD).filter(|s| s.is_object())?;
        if !listed(section, local_target) {
            return None;
        }
        section
    };
    let latest = version_of(section.get(LATEST_FIELD))?;
    let current = parse_version(current_version)?;
    if !latest.cmp_precedence(&current).is_gt() {
        return None;
    }
    let below_floor =
        version_of(section.get(MIN_FIELD)).is_some_and(|min| current.cmp_precedence(&min).is_lt());
    Some(UpdateNotice {
        force_update: below_floor,
        latest_version: latest.to_string(),
        download_url: download_page_of(file, fallback_page),
        install_source: None,
        without_package: None,
    })
}

/// 本机的包挂上了没有：没有 `targets` 按全都有；`targets` 不是数组或本机没有键时按没挂。
fn listed(section: &Value, local_target: Option<&str>) -> bool {
    let Some(targets) = section.get(TARGETS_FIELD).filter(|t| !t.is_null()) else {
        return true;
    };
    let (Some(targets), Some(local)) = (targets.as_array(), local_target) else {
        return false;
    };
    targets
        .iter()
        .any(|target| target.as_str().map(str::trim) == Some(local))
}

fn version_of(value: Option<&Value>) -> Option<Version> {
    parse_version(value?.as_str()?)
}

/// 「主.次.修订」加可选预发布、构建后缀，可带前缀 `v`；别的按没给。
fn parse_version(raw: &str) -> Option<Version> {
    let raw = raw.trim();
    Version::parse(raw.strip_prefix(VERSION_PREFIX).unwrap_or(raw)).ok()
}

/// 顶层 `download_site_url`：https、不带账号端口、主机在白名单才用，否则用发行页。
fn download_page_of(file: &Value, fallback_page: &str) -> String {
    file.get(DOWNLOAD_SITE_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|raw| allowed_page(raw))
        .unwrap_or(fallback_page)
        .to_owned()
}

fn allowed_page(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url
            .host_str()
            .is_some_and(|host| DOWNLOAD_HOSTS.contains(&host.to_ascii_lowercase().as_str()))
}

/// 按顺序读，第一个读到的为准；都读不到时返回最后一个的原因。
async fn first_file(urls: &[&str]) -> Result<Value, String> {
    let mut last = Err(NO_URL.to_owned());
    for url in urls {
        last = get_file(url).await;
        if last.is_ok() {
            break;
        }
    }
    last
}

/// GET 公开文件：跟随重定向、不看 Content-Type、超过上限就停；非 2xx、不是 JSON 对象算读不到。
/// 错误里不带地址。
async fn get_file(url: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::limited(MAX_REDIRECTS))
        .build()
        .map_err(|e| e.without_url().to_string())?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err(TOO_LARGE.to_owned());
        }
        body.extend_from_slice(&chunk);
    }
    match serde_json::from_slice::<Value>(&body) {
        Ok(file) if file.is_object() => Ok(file),
        _ => Err(NOT_AN_OBJECT.to_owned()),
    }
}

#[cfg(test)]
#[path = "static_source_tests.rs"]
mod tests;
