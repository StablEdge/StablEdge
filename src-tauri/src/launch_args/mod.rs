//! 启动参数分三类：应用链接（`stabledge://`）、文件路径、其它（忽略并记一条日志）。
//!
//! 参数有两个来处：冷启动时本进程自己的 argv；应用已在运行时，第二个进程被单实例插件拦下、
//! 把它的 argv 和工作目录转给第一个实例。两处共用这里的分类，再各自交出去：文件交给
//! `commands::file_open`（只收插件安装包，各平台）；链接只在 Linux 上由这里补交给 deep-link 插件
//! （它发 `deep-link://new-url`，`app_lifecycle::setup` 里的 `on_open_url` 接），Windows、macOS 上
//! 链接仍全由插件自己处理，和改动前一样。见 [`dispatch`]。
//!
//! 文件路径的几种写法：绝对路径原样用（Windows 的文件关联、GNOME 的 `xdg-open` / `gio open` /
//! 文件管理器双击都给原样字节）；`file://` 链接换成本机路径（按桌面条目规范用 `%U` 的桌面环境，
//! 空格、中文是百分号编码的）；相对路径按给出它的那个进程的工作目录解析。这里只解析、去重，
//! 不判断文件在不在、是什么类型：那是收文件的一方的事。

pub(crate) mod activation_token;
mod dispatch;

#[cfg(test)]
mod tests;

pub(crate) use dispatch::{forward_second_instance, replay_launch_links};

use std::path::{Path, PathBuf};

use crate::security::redaction::redact_sensitive;

/// 应用登记的链接协议，和 `tauri.conf.json` 里 `plugins.deep-link.desktop.schemes` 一致（单测核对）。
pub(crate) const APP_LINK_SCHEME: &str = "stabledge";
const FILE_URL_SCHEME: &str = "file";
/// 命令行开关（`--autostart` 之类）的开头。文件管理器交来的都是绝对路径，不会以它开头。
const FLAG_PREFIX: char = '-';
/// Windows 盘符被 `url` 解析成只有一个字母的协议名（`C:\…` → `c`），这种要当路径。
const DRIVE_LETTER_SCHEME_LEN: usize = 1;

pub(crate) const LOG_TARGET: &str = "stabledge::launch_args";

/// 一项参数为什么不收。只进日志，不弹错。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IgnoreReason {
    Empty,
    Flag,
    /// `file://` 链接带了别的主机名（别的机器、网络共享），或换不成本机路径。
    NotLocalFile,
    /// 不是本应用的链接，也不是 `file:`（`https:`、`mailto:` 之类）。
    OtherScheme,
    /// 相对路径，但不知道给出它的进程的工作目录（单实例插件在工作目录不是 UTF-8 时给空串）。
    RelativeWithoutCwd,
}

/// 一项参数的分类结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LaunchArg {
    AppLink(url::Url),
    /// 已是绝对路径；没查过在不在。
    File(PathBuf),
    Ignored(IgnoreReason),
}

/// 一整份 argv 分完类、去完重的结果，各类内部保持参数原来的先后。
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct LaunchRequests {
    pub links: Vec<url::Url>,
    pub files: Vec<PathBuf>,
    pub ignored: Vec<(String, IgnoreReason)>,
}

/// 一项参数指的是哪个路径（`file:` 链接换成本机路径）；和打开请求共用一份，见 `commands::file_open`。
pub(crate) use crate::commands::file_open::local_path;

/// 给一项参数分类；相对路径按 `cwd`（给出这项参数的进程的工作目录）解析。
pub(crate) fn classify(arg: &str, cwd: &Path) -> LaunchArg {
    if arg.trim().is_empty() {
        return LaunchArg::Ignored(IgnoreReason::Empty);
    }
    if arg.starts_with(FLAG_PREFIX) {
        return LaunchArg::Ignored(IgnoreReason::Flag);
    }
    if let Ok(link) = url::Url::parse(arg) {
        let scheme = link.scheme();
        if scheme == APP_LINK_SCHEME {
            return LaunchArg::AppLink(link);
        }
        if scheme != FILE_URL_SCHEME && scheme.len() > DRIVE_LETTER_SCHEME_LEN {
            return LaunchArg::Ignored(IgnoreReason::OtherScheme);
        }
    }
    let Some(path) = local_path(arg) else {
        return LaunchArg::Ignored(IgnoreReason::NotLocalFile);
    };
    resolve(path, cwd)
}

/// 绝对路径原样；相对路径拼上工作目录，并去掉 `.` 这一段（同一个文件写成 `./a` 和 `a` 要去得了重）。
/// `..` 不按字面消掉：中间有符号链接时字面消掉会指到别处。
fn resolve(path: PathBuf, cwd: &Path) -> LaunchArg {
    if path.is_absolute() {
        return LaunchArg::File(path);
    }
    if cwd.as_os_str().is_empty() {
        return LaunchArg::Ignored(IgnoreReason::RelativeWithoutCwd);
    }
    LaunchArg::File(cwd.join(path).components().collect())
}

/// 把 argv（含 argv[0] 程序本身）分类、去重。
pub(crate) fn split(argv: &[String], cwd: &Path) -> LaunchRequests {
    let mut requests = LaunchRequests::default();
    for arg in argv.iter().skip(1) {
        match classify(arg, cwd) {
            LaunchArg::AppLink(link) => {
                if !requests.links.contains(&link) {
                    requests.links.push(link);
                }
            }
            LaunchArg::File(path) => {
                if !requests.files.contains(&path) {
                    requests.files.push(path);
                }
            }
            LaunchArg::Ignored(reason) => requests.ignored.push((arg.clone(), reason)),
        }
    }
    requests
}

/// 本进程的 argv。不用 `std::env::args`：参数不是 UTF-8 时它会 panic，这里换成近似字符串，
/// 对应的路径找不到，按「不存在」忽略。
pub(crate) fn process_argv() -> Vec<String> {
    std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

/// 本进程的工作目录；取不到时为空，相对路径随之按 [`IgnoreReason::RelativeWithoutCwd`] 忽略。
pub(crate) fn process_cwd() -> PathBuf {
    std::env::current_dir().unwrap_or_default()
}

/// 不收的参数各记一条（脱敏后）。
pub(crate) fn log_ignored(ignored: &[(String, IgnoreReason)]) {
    for (arg, reason) in ignored {
        tracing::info!(
            target: LOG_TARGET,
            ?reason,
            arg = %redact_sensitive(arg),
            "launch argument ignored"
        );
    }
}
