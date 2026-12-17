//! 提示里带宿主的安装来源 `install_source`（[`crate::install_source`]，只增的可选字段）：
//! npm 装的提示运行更新命令，纯终端 zip 提示到下载页下新 zip，安装包照旧。强制更新时
//! `turn.send` 的拒绝文案同样按来源选。
//!
//! 策略从哪来也在这里按形态分派（[`fetch`]）：团队版问 DAB，StablEdge Me 读静态策略文件。

use super::super::protocol::{codes, BridgeError};
use super::super::text::keys;
use super::lookup::Fetched;
use super::{dab_source, static_source, UpdateNotice};
use crate::install_source::{self, InstallSource};

/// 问一次：StablEdge Me 读静态策略文件，团队版问 DAB。
pub(super) async fn fetch() -> Result<Fetched, String> {
    if cfg!(feature = "me") {
        static_source::fetch().await
    } else {
        dab_source::fetch().await
    }
}

/// 没查到时要不要让客户端看到「暂时查不到新版本」：Me 同图形版后台检查，读不到就当没有新版。
pub(super) const REPORTS_FAILURE: bool = !cfg!(feature = "me");

/// 查到的提示带上宿主的安装来源（`fetch` 里用）。
pub(super) fn tag(notice: UpdateNotice) -> UpdateNotice {
    UpdateNotice {
        install_source: Some(install_source::current().wire_name()),
        ..notice
    }
}

/// 强制更新时拒绝发送的错误：按宿主的安装来源选文案。
pub(super) fn required(notice: &UpdateNotice) -> BridgeError {
    required_error(notice, install_source::current())
}

/// 强制更新时拒绝发送的错误：更新办法按安装来源选文案。
fn required_error(notice: &UpdateNotice, source: InstallSource) -> BridgeError {
    let version = ("version", notice.latest_version.as_str());
    let url = ("url", notice.download_url.as_str());
    let (key, params) = match source {
        InstallSource::Npm => (
            keys::UPDATE_REQUIRED_NPM,
            [
                version,
                ("command", stabledge_tui_client::NPM_UPDATE_COMMAND),
            ],
        ),
        InstallSource::TerminalZip => (keys::UPDATE_REQUIRED_ZIP, [version, url]),
        InstallSource::Installer => (keys::UPDATE_REQUIRED, [version, url]),
    };
    super::super::text::localized(codes::UPDATE_REQUIRED, key, &params)
}

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;
