//! Windows Terminal 的 JSON fragment：让 WT 的标签页显示 StablEdge 的 logo 和标题，
//! 并在 WT 的下拉菜单里多一项能直接打开终端版。
//!
//! 写到 `%LOCALAPPDATA%\Microsoft\Windows Terminal\Fragments\<渠道目录>\`，里面两个文件：
//! - `stabledge-tui.json`：一个 profile（名字、命令行、图标、标签标题）；
//! - `stabledge.ico`：编进本程序的 logo（[`ICON`]），profile 的 `icon` 用它的绝对路径。
//!
//! 渠道目录名 = profile 名 = 标签标题 = [`channel`]（产品名，即宿主的数据根目录名：正式版
//! `StablEdge`、内部版 `StablEdge Internal`），两个渠道各写各的目录，`commandline` 不会互相覆盖。
//! 取值链路：可执行文件（宿主 crate 的 `src/bin/stabledge_tui.rs`）启动时把宿主的
//! `stabledge_storage_locator::DATA_DIR_NAME` 经 [`set_channel`] 传进来；没传（只有单测会这样）
//! 时退回客户端找桥文件用的同名值 `bridge::DATA_DIR_NAME`。安装包卸载时删
//! `$LOCALAPPDATA\Microsoft\Windows Terminal\Fragments\${PRODUCTNAME}`，名字必须与此一致。卸载时删掉整个渠道目录即可
//! （[`remove`]，命令行 `--remove-wt-profile`）。
//!
//! 核对过的 WT 行为（microsoft/terminal 源码 `CascadiaSettingsSerialization.cpp`、`CascadiaSettings.cpp`）：
//! - fragment 只在 WT 启动、重载设置时读；已经开着的 WT 不会马上看到新写的文件；
//! - `new-tab --profile <名字>` 找不到这个 profile 时静默忽略（落到「按命令行」的默认 profile），
//!   不弹错误，所以 fragment 在就带 `--profile`，标题另用 `--title` 兜底；
//! - 便携版 WT 照样读 `%LOCALAPPDATA%` 下的 fragment（加载时按已知文件夹找，不看是否便携），
//!   不用另改便携版的 settings.json；
//! - 绝对路径的 `icon` 新旧版本都认（1.24 起相对路径按 fragment 目录解析，绝对路径不受影响）。
//!
//! 只在内容不同时才写；失败只记日志（[`super::launch_log`]），不影响转交。

// 非 Windows 上不写 fragment，下面的纯函数只有单测用到。
#![cfg_attr(not(windows), allow(dead_code))]

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::json;

static CHANNEL: OnceLock<&'static str> = OnceLock::new();

/// 设一次渠道名（宿主的数据根目录名）；重复设置时保留第一次的值。
pub fn set_channel(name: &'static str) {
    let _ = CHANNEL.set(name);
}

/// 渠道名：fragment 目录名、profile 名、标签标题都用它（取值链路见模块文档）。
pub fn channel() -> &'static str {
    CHANNEL
        .get()
        .copied()
        .unwrap_or(crate::bridge::DATA_DIR_NAME)
}

/// fragment 文件名（目录里只认 `.json`）。
pub const FRAGMENT_FILE: &str = "stabledge-tui.json";
/// logo 文件名，与 fragment 同目录。
pub const ICON_FILE: &str = "stabledge.ico";
/// `%LOCALAPPDATA%` 之下的 fragment 根目录（WT 文档规定的「仅当前用户」位置）。
const FRAGMENTS_ROOT: [&str; 3] = ["Microsoft", "Windows Terminal", "Fragments"];
/// 从 WT 下拉菜单直接打开时的起始目录（WT 会展开环境变量）。
const STARTING_DIRECTORY: &str = "%USERPROFILE%";
/// 编进本程序的 logo（与图形版同一份）。
pub const ICON: &[u8] = include_bytes!("../../../src-tauri/icons/icon.ico");
#[cfg(windows)]
const LOCAL_APP_DATA_ENV: &str = "LOCALAPPDATA";
/// 设了它就是 e2e：不碰真实用户的 WT 设置。
#[cfg(windows)]
const E2E_DATA_DIR_ENV: &str = crate::bridge::E2E_DATA_DIR_ENV;

/// 本渠道的 fragment 目录（纯函数）：`<LOCALAPPDATA>\Microsoft\Windows Terminal\Fragments\<channel>`。
pub fn fragment_dir(local_app_data: &OsStr, channel: &str) -> PathBuf {
    FRAGMENTS_ROOT
        .iter()
        .fold(PathBuf::from(local_app_data), |dir, part| dir.join(part))
        .join(channel)
}

/// fragment 内容（纯函数）：一个名为 `name` 的 profile，命令行是 `exe`，图标是 `icon`。
///
/// 不写 `guid`：WT 按「fragment 目录名 + profile 名」生成稳定的 guid，两个渠道不会撞。
/// `suppressApplicationTitle`：标签标题固定为 `name`（终端版自己也不发 OSC 改标题）。
pub fn fragment_json(name: &str, exe: &Path, icon: &Path) -> String {
    let profile = json!({
        "name": name,
        "commandline": format!("\"{}\"", exe.display()),
        "icon": icon.display().to_string(),
        "tabTitle": name,
        "suppressApplicationTitle": true,
        "startingDirectory": STARTING_DIRECTORY,
    });
    let doc = json!({ "profiles": [profile] });
    let mut text = serde_json::to_string_pretty(&doc).unwrap_or_default();
    text.push('\n');
    text
}

/// 内容和现有文件一样就不写（返回 `Ok(false)`），否则建目录、写入（`Ok(true)`）。
pub fn write_if_changed(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, bytes)?;
    Ok(true)
}

/// 本渠道 fragment 目录；取不到 `%LOCALAPPDATA%` 时为 `None`。
#[cfg(windows)]
fn own_dir() -> Option<PathBuf> {
    std::env::var_os(LOCAL_APP_DATA_ENV).map(|base| fragment_dir(&base, channel()))
}

/// 写好（或确认已是最新的）logo 和 fragment，返回可以交给 `--profile` 的 profile 名；
/// 写不了（e2e、取不到目录、写失败）返回 `None`，调用方只带 `--title`。
/// 转交 WT 的两条路径（双击转交、`--from-gui`）都在起 WT 之前调它。
#[cfg(windows)]
pub fn ensure(exe: &Path) -> Option<&'static str> {
    if std::env::var_os(E2E_DATA_DIR_ENV).is_some() {
        return None;
    }
    let Some(dir) = own_dir() else {
        super::launch_log::write("wt profile: LOCALAPPDATA is not set");
        return None;
    };
    let icon = dir.join(ICON_FILE);
    let fragment = dir.join(FRAGMENT_FILE);
    let name = channel();
    let written = write_if_changed(&icon, ICON)
        .and_then(|_| write_if_changed(&fragment, fragment_json(name, exe, &icon).as_bytes()));
    match written {
        Ok(_) => Some(name),
        Err(error) => {
            super::launch_log::write(&format!(
                "wt profile: write {} failed: {error}",
                dir.display()
            ));
            None
        }
    }
}

/// 删掉本渠道的 fragment 目录（`--remove-wt-profile`）。目录本来就不在也算成功。
#[cfg(windows)]
pub fn remove() -> std::io::Result<()> {
    let Some(dir) = own_dir() else {
        return Ok(());
    };
    match std::fs::remove_dir_all(&dir) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// 非 Windows：没有 Windows Terminal，什么都不用删。
#[cfg(not(windows))]
pub fn remove() -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
#[path = "wt_profile_tests.rs"]
mod tests;
