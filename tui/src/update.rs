//! 宿主转来的更新提示（`hello` 的 `update`、推送 `update_policy`）。
//!
//! 宿主自己查更新策略（`src-tauri/src/tui_bridge/update_policy.rs`），这里只负责解析和文案：
//! 强制更新时状态栏标红、不让发消息；不强制时状态栏一行轻提示，不挡操作。
//! 宿主最近一次没查到（`{check_failed: true}`）时状态栏灰字「暂时查不到新版本」，也不挡操作。
//!
//! 更新办法看宿主的安装来源（`install_source`，旧宿主不带，按安装包处理）：
//! - `npm`：提示运行 [`NPM_UPDATE_COMMAND`]；
//! - `terminal_zip`：提示到下载页下载新的纯终端 zip；
//! - `installer`：照旧给下载页。
//!
//! 更新通道 `channel`（对齐稿 v2 9.2 第 3 条）：缺字段按 `gui`；`terminal`、`gui` 照上面办；
//! `unavailable` 时不判强更、状态栏不提示，只在 `/status` 里说一行（[`UNAVAILABLE_TEXT`]）。

use serde_json::Value;

/// 安装来源环境变量（npm 启动器设置）。与宿主 `src-tauri/src/install_source.rs` 的
/// `INSTALL_SOURCE_ENV` 一致（宿主单测核对）。
pub const INSTALL_SOURCE_ENV: &str = "STABLEDGE_INSTALL_SOURCE";
/// npm 装的终端版怎么更新：命令原样显示，不翻译。包名按形态（Me 的包是 `stabledge-me`，对齐稿 v1 §4）。
pub const NPM_UPDATE_COMMAND: &str = if cfg!(feature = "me") {
    "npm update -g stabledge-me"
} else {
    "npm update -g stabledge"
};
/// 怎么用 npm 装终端版（图形包 `seme` 找不到终端版时提示，`headless::forward`）。同上，原样显示。
pub const NPM_INSTALL_COMMAND: &str = if cfg!(feature = "me") {
    "npm i -g stabledge-me"
} else {
    "npm i -g stabledge"
};
/// `install_source` 的取值（与宿主 `install_source::InstallSource::wire_name` 一致）；npm 这个值也是
/// npm 启动器给 [`INSTALL_SOURCE_ENV`] 设的值（`npm/launcher-core/lib/run.mjs` 的 `INSTALL_SOURCE_NPM`）。
const WIRE_NPM: &str = "npm";
/// 给子进程设 npm 来源时用的值（图形包 `seme` 转交 npm 来源的终端版，`headless::forward`）。
pub const NPM_SOURCE: &str = WIRE_NPM;

/// [`INSTALL_SOURCE_ENV`] 的值是不是 npm 启动器设的。
pub fn is_npm_source(value: Option<&str>) -> bool {
    value.is_some_and(|value| value.trim().eq_ignore_ascii_case(WIRE_NPM))
}

/// 本进程是不是 npm 启动器拉起的（纯终端客户端用；宿主拉起时会去掉这个环境变量）。
pub fn launched_by_npm() -> bool {
    is_npm_source(std::env::var(INSTALL_SOURCE_ENV).ok().as_deref())
}
const WIRE_TERMINAL_ZIP: &str = "terminal_zip";

/// 宿主的安装来源，决定提示哪种更新办法。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InstallSource {
    /// 安装包装的；缺字段、认不出的值也按它处理。
    #[default]
    Installer,
    Npm,
    TerminalZip,
}

impl InstallSource {
    fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim) {
            Some(WIRE_NPM) => Self::Npm,
            Some(WIRE_TERMINAL_ZIP) => Self::TerminalZip,
            _ => Self::Installer,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateNotice {
    pub force: bool,
    pub version: String,
    pub download_url: String,
    pub source: InstallSource,
}

impl UpdateNotice {
    /// `null` 或缺字段（没有新版）、更新通道不可用时为 `None`。
    pub fn parse(value: &Value) -> Option<Self> {
        if channel_unavailable(value) {
            return None;
        }
        let version = value
            .get("latest_version")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())?;
        Some(Self {
            force: value.get("force_update").and_then(Value::as_bool) == Some(true),
            version: version.to_owned(),
            download_url: value
                .get("download_url")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned(),
            source: InstallSource::parse(value.get("install_source").and_then(Value::as_str)),
        })
    }

    /// 状态栏右端的短提示。npm 版不强制时顺带给出更新命令（没有别的地方能看到它）。
    pub fn status_text(&self) -> String {
        if self.force {
            t!("tui:update.forced", version = self.version)
        } else if self.source == InstallSource::Npm {
            t!(
                "tui:update.availableNpm",
                version = self.version,
                command = NPM_UPDATE_COMMAND
            )
        } else {
            t!("tui:update.available", version = self.version)
        }
    }

    /// 拒绝发送时卡片里的说明。
    pub fn required_message(&self) -> String {
        match (self.source, self.download_url.is_empty()) {
            (InstallSource::Npm, _) => t!(
                "tui:update.requiredNpm",
                version = self.version,
                command = NPM_UPDATE_COMMAND
            ),
            (InstallSource::TerminalZip, true) => {
                t!("tui:update.requiredZip", version = self.version)
            }
            (InstallSource::TerminalZip, false) => t!(
                "tui:update.requiredZipWithUrl",
                version = self.version,
                url = self.download_url
            ),
            (InstallSource::Installer, true) => t!("tui:update.required", version = self.version),
            (InstallSource::Installer, false) => t!(
                "tui:update.requiredWithUrl",
                version = self.version,
                url = self.download_url
            ),
        }
    }
}

/// 卡片标题（语言键，渲染时 `t()`）。
pub const REQUIRED_TITLE: &str = "tui:update.requiredTitle";
/// 「暂时查不到新版本，稍后会再试」（语言键）。
pub const CHECK_FAILED_TEXT: &str = "tui:update.checkFailed";
/// 宿主 `update` 里「最近一次没查到」的字段名。
const CHECK_FAILED_FIELD: &str = "check_failed";
/// 更新通道的字段名和「不可用」的取值（另两个取值 `terminal`、`gui` 不用特别处理）。
const CHANNEL_FIELD: &str = "channel";
const CHANNEL_UNAVAILABLE: &str = "unavailable";
/// `/status` 里那一行「更新通道不可用，请到官网查看新版本」（语言键）。
pub const UNAVAILABLE_TEXT: &str = "tui:update.channelUnavailable";

/// `update` 是不是 `{check_failed: true}`（带了版本号就按更新提示算，不算失败；通道不可用时也不算）。
pub fn check_failed(value: &Value) -> bool {
    value.get(CHECK_FAILED_FIELD).and_then(Value::as_bool) == Some(true)
        && !channel_unavailable(value)
        && UpdateNotice::parse(value).is_none()
}

/// 更新通道不可用（`channel: "unavailable"`）。缺字段按 `gui`，不算。
pub fn channel_unavailable(value: &Value) -> bool {
    value
        .get(CHANNEL_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        == Some(CHANNEL_UNAVAILABLE)
}

#[cfg(test)]
#[path = "update_tests.rs"]
mod tests;
