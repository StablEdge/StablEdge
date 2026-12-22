//! 交给系统默认程序打开地址或本地路径的唯一出口（全仓不得再直接调用 `open` crate）。
//!
//! 不用 `open::that`：它在 Windows 上固定拼 `cmd /c start "" "<目标>"`，cmd 会展开引号里的
//! `%变量名%`（环境变量的值被拼进地址发给对方网站），目标里的双引号还能跳出引号，让后面的
//! `&` 变成命令分隔符。`open::that_detached` 在开启 `shellexecute-on-windows` 特性时直接调用
//! `ShellExecuteExW`（不带环境变量替换标志），不经过 cmd。
//!
//! 地址入口不信任调用方：调用方各自更严的规则照旧，这里统一再校验一遍，且只把规范化后的
//! `url.as_str()` 交给系统，不用调用方的原始输入。
//! 模块名不叫 `system_browser`：它同时管本地路径，且 `agent_browser::system_browser` 已占用该名。

use std::io;
use std::path::Path;

use url::{Host, Url};

const ALLOWED_SCHEMES: [&str; 2] = ["http", "https"];
/// 旧实现经 cmd，受其命令行 8191 字符上限约束；保持同一量级，换了出口也不放行更长的地址。
const MAX_URL_LEN: usize = 8000;
/// 域名主机里除小写字母、数字外允许的字符（url crate 已把特殊 scheme 的域名转成小写 ASCII）。
const DOMAIN_PUNCTUATION: [char; 3] = ['.', '-', '_'];
/// url crate 正常会把这些字符百分号编码；序列化后仍出现就拒绝（纵深防御）。
const FORBIDDEN_URL_CHARS: [char; 2] = ['"', ' '];
const NUL_BYTE: u8 = 0;
const EMPTY_PATH_MESSAGE: &str = "path is empty";
const NUL_PATH_MESSAGE: &str = "path contains a NUL character";
/// Windows 「设置 › 系统 › 通知」页。
#[cfg(target_os = "windows")]
const WINDOWS_NOTIFICATION_SETTINGS_URI: &str = "ms-settings:notifications";

#[derive(Debug, thiserror::Error)]
pub(crate) enum SystemBrowserError {
    #[error("invalid url: {0}")]
    InvalidUrl(#[from] url::ParseError),
    #[error("unsupported url scheme `{0}`")]
    UnsupportedScheme(String),
    #[error("url has no host")]
    MissingHost,
    #[error("url must not carry credentials")]
    HasCredentials,
    #[error("url host contains disallowed characters")]
    InvalidHost,
    #[error("url is too long")]
    TooLong,
    #[error("url contains unsafe characters")]
    UnsafeCharacter,
    #[error("failed to launch system browser: {0}")]
    Launch(#[source] io::Error),
}

impl SystemBrowserError {
    /// 系统没能发起打开（区别于校验拒绝）：调用点据此映射回各自原有的错误码。
    pub(crate) fn is_launch_failure(&self) -> bool {
        matches!(self, Self::Launch(_))
    }
}

/// 用系统默认浏览器打开 `http` / `https` 地址；校验全部通过才发起。
pub(crate) fn open_url(url: &Url) -> Result<(), SystemBrowserError> {
    open_url_with(url, launch_url)
}

/// 先解析再走 [`open_url`]，给手里只有字符串的调用点用。
pub(crate) fn open_url_str(raw: &str) -> Result<(), SystemBrowserError> {
    open_url_str_with(raw, launch_url)
}

/// 用系统默认程序打开本地文件或目录。只拒绝空路径和含 NUL 的路径：`%`、`&`、空格在文件名里
/// 都合法，也不再经过 cmd，不做字符过滤。不要求绝对路径：`fs_open_path` 等调用点收的是前端
/// 原样下发的字符串，旧实现也接受相对路径。
pub(crate) fn open_path(path: &Path) -> io::Result<()> {
    open_path_with(path, launch_path)
}

/// 系统设置深链允许的前缀（mac 分支专属，保护清单 §51）：只给宿主写死的「打开隐私 / 通知设置」目标用。
const SETTINGS_LINK_PREFIXES: [&str; 2] = ["x-apple.systempreferences:", "ms-settings:"];

/// 打开系统设置的固定深链（`x-apple.systempreferences:…` / `ms-settings:…`）。只收 `'static` 常量，
/// 前缀不在白名单、含引号或空白时拒绝；不走 [`open_url`] 是因为这些 scheme 不是 http(s)。
pub(crate) fn open_settings_link(target: &'static str) -> Result<(), SystemBrowserError> {
    open_settings_link_with(target, launch_url)
}

fn open_settings_link_with<F>(target: &str, launch: F) -> Result<(), SystemBrowserError>
where
    F: FnOnce(&str) -> io::Result<()>,
{
    let Some(prefix) = SETTINGS_LINK_PREFIXES.iter().find(|p| target.starts_with(**p)) else {
        let scheme = target.split(':').next().unwrap_or_default();
        return Err(SystemBrowserError::UnsupportedScheme(scheme.to_owned()));
    };
    if target.len() == prefix.len()
        || target.len() > MAX_URL_LEN
        || target.chars().any(|c| FORBIDDEN_URL_CHARS.contains(&c) || c.is_control())
    {
        return Err(SystemBrowserError::UnsafeCharacter);
    }
    launch(target).map_err(SystemBrowserError::Launch)
}

/// macOS 通知设置面板的深链（mac 分支专属，保护清单 §36）。
#[cfg(target_os = "macos")]
const MACOS_NOTIFICATION_SETTINGS_URI: &str =
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension";

/// 打开系统的通知设置页，返回有没有发起。地址是写死的常量，不收调用方输入，所以不走
/// [`open_url`] 的 http / https 校验。Windows 与 macOS（mac 分支）有这样的页面地址，其它平台返回 `Ok(false)`。
pub(crate) fn open_notification_settings() -> io::Result<bool> {
    #[cfg(target_os = "windows")]
    {
        launch_url(WINDOWS_NOTIFICATION_SETTINGS_URI).map(|()| true)
    }
    #[cfg(target_os = "macos")]
    {
        open_settings_link(MACOS_NOTIFICATION_SETTINGS_URI)
            .map(|()| true)
            .map_err(|error| io::Error::other(error.to_string()))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Ok(false)
    }
}

fn launch_url(target: &str) -> io::Result<()> {
    open::that_detached(target)
}

fn launch_path(target: &Path) -> io::Result<()> {
    open::that_detached(target)
}

fn open_url_str_with<F>(raw: &str, launch: F) -> Result<(), SystemBrowserError>
where
    F: FnOnce(&str) -> io::Result<()>,
{
    open_url_with(&Url::parse(raw)?, launch)
}

fn open_url_with<F>(url: &Url, launch: F) -> Result<(), SystemBrowserError>
where
    F: FnOnce(&str) -> io::Result<()>,
{
    validate_url(url)?;
    launch(url.as_str()).map_err(SystemBrowserError::Launch)
}

fn open_path_with<F>(path: &Path, launch: F) -> io::Result<()>
where
    F: FnOnce(&Path) -> io::Result<()>,
{
    validate_path(path)?;
    launch(path)
}

fn validate_url(url: &Url) -> Result<(), SystemBrowserError> {
    if !ALLOWED_SCHEMES.contains(&url.scheme()) {
        return Err(SystemBrowserError::UnsupportedScheme(
            url.scheme().to_owned(),
        ));
    }
    let host = url.host().ok_or(SystemBrowserError::MissingHost)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(SystemBrowserError::HasCredentials);
    }
    // IPv4 / IPv6 字面量由 url crate 解析成结构化地址，序列化时自带方括号，不套域名字符规则。
    if matches!(host, Host::Domain(domain) if !is_allowed_domain(domain)) {
        return Err(SystemBrowserError::InvalidHost);
    }
    let serialized = url.as_str();
    if serialized.len() > MAX_URL_LEN {
        return Err(SystemBrowserError::TooLong);
    }
    if serialized.chars().any(is_unsafe_url_char) {
        return Err(SystemBrowserError::UnsafeCharacter);
    }
    Ok(())
}

fn is_allowed_domain(domain: &str) -> bool {
    !domain.is_empty() && domain.chars().all(is_domain_char)
}

fn is_domain_char(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || DOMAIN_PUNCTUATION.contains(&c)
}

fn is_unsafe_url_char(c: char) -> bool {
    c.is_ascii_control() || FORBIDDEN_URL_CHARS.contains(&c)
}

fn validate_path(path: &Path) -> io::Result<()> {
    let raw = path.as_os_str();
    if raw.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            EMPTY_PATH_MESSAGE,
        ));
    }
    if raw.as_encoded_bytes().contains(&NUL_BYTE) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            NUL_PATH_MESSAGE,
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "system_open_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "system_open_guard_tests.rs"]
mod guard_tests;
