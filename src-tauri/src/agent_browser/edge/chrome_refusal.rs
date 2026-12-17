//! `chrome_locate` 没找到能用的浏览器时给模型的工具错误：稳定的 code 加一句说明怎么办。
//!
//! 错误码沿用首版只认 Google Chrome 时的名字，前端按码选文案（`docs/error-codes.md` §191）。
//! 本机路径只进日志，不写进这里的话。

use std::path::PathBuf;

use super::ChromeLookup;
use crate::agent_browser::backend::BackendResult;
use crate::agent_browser::cookies::notes::tagged;
use crate::agent_browser::AgentBrowserError;

/// 候选表里一个能用的都没找到（没装，或同名命令确认不了是它）。工具错误，message 以 `[CODE]` 开头。
pub const CODE_NOT_INSTALLED: &str = "AGENT_BROWSER_CHROME_NOT_INSTALLED";
pub const NOTE_NOT_INSTALLED: &str =
    "这台电脑上没有找到 Google Chrome，也没有找到 Chromium，后台浏览器用不了。请告诉用户安装 Google Chrome（或系统软件源里的 Chromium）后再试，装好后不需要重启应用。在此之前读公开网页可改用 fetch_page。请不要原样重试";
/// 找到了，但都低于各自的最低主版本。
pub const CODE_TOO_OLD: &str = "AGENT_BROWSER_CHROME_TOO_OLD";
/// 找到了，但打包方式不支持（见 `UNSUPPORTED_PACKAGINGS`，目前是 snap）。
pub const CODE_PACKAGING_UNSUPPORTED: &str = "AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED";

/// 把查找结果变成可执行文件路径，或一条说明怎么办的工具错误。
pub fn exe_from_lookup(lookup: ChromeLookup) -> BackendResult<PathBuf> {
    let message = match lookup {
        ChromeLookup::Found(install) => return Ok(install.exe),
        ChromeLookup::NotInstalled => tagged(CODE_NOT_INSTALLED, NOTE_NOT_INSTALLED),
        ChromeLookup::TooOld {
            browser,
            major_version,
            min_major,
            ..
        } => tagged(
            CODE_TOO_OLD,
            &too_old_note(browser, major_version, min_major),
        ),
        ChromeLookup::UnsupportedPackaging {
            browser, packaging, ..
        } => tagged(
            CODE_PACKAGING_UNSUPPORTED,
            &packaging_note(browser, packaging.name, packaging.advice_browser),
        ),
    };
    Err(AgentBrowserError::Unsupported(message))
}

fn too_old_note(browser: &str, major_version: u32, min_major: u32) -> String {
    format!(
        "这台电脑上的 {browser} 版本太旧（现在是 {major_version}，需要 {min_major} 或更新），后台浏览器用不了。请告诉用户升级 {browser}（或安装新版 Google Chrome）后再试，升级后不需要重启应用。在此之前读公开网页可改用 fetch_page。请不要原样重试"
    )
}

fn packaging_note(browser: &str, packaging: &str, advice: &str) -> String {
    format!(
        "这台电脑上的 {browser} 是 {packaging} 版，读不到应用的资料目录，后台浏览器用不了。请告诉用户安装 {advice} 后再试，装好后不需要重启应用。在此之前读公开网页可改用 fetch_page。请不要原样重试"
    )
}
