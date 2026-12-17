//! 系统的文件关联拉起应用时（双击 `.seplugin` / `.sdt`），把包路径交给前端。
//!
//! 系统把文件交过来有两种写法：路径（Windows 的文件关联），或者 `file:` 链接（按桌面条目规范
//! 用 `%U` 接收文件的桌面环境，路径里的空格、中文是百分号编码的）。两种都认，见 `local_path`。
//!
//! 宿主只负责「哪些包被打开了」：请求按扩展名分成 [`OpenRequestKind`] 进待处理队列，前端按类取走
//! 后投递到对应页面；插件安装仍走既有的预览 + 权限审阅弹窗，主题导入走主题导入弹窗，都由用户
//! 确认，这里不做任何安装或导入动作。
//!
//! - 冷启动：前端第一次调 [`app_take_open_requests`] 时顺带读本进程启动参数；
//! - 已在运行：第二实例被单实例插件拦下，argv 由 `launch_args::forward_second_instance` 分类后，
//!   文件经 [`forward_files`] 入队，再逐条通知最近聚焦的工作区窗口来取；
//! - Skill 网关请求预览主题：经 [`request_open`] 走同一条队列与通知。

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::theme::constants::THEME_PACKAGE_EXTENSION;

// 窗口通知与 Tauri command 只在 GUI 宿主编译；请求识别与队列常驻。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;

pub const PLUGIN_PACKAGE_EXTENSION: &str = "seplugin";
const FILE_URL_SCHEME: &str = "file";
/// 一次框选几十个包双击时只留最近这些，免得队列无界增长。
const MAX_PENDING: usize = 8;

/// 打开请求的类别，由扩展名决定。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum OpenRequestKind {
    /// `.seplugin` 插件包。
    Plugin,
    /// `.sdt` 主题包。
    Theme,
}

impl OpenRequestKind {
    /// 按扩展名（不区分大小写）认类别；别的扩展名返回 `None`。
    pub fn of_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        if ext.eq_ignore_ascii_case(PLUGIN_PACKAGE_EXTENSION) {
            Some(Self::Plugin)
        } else if ext.eq_ignore_ascii_case(THEME_PACKAGE_EXTENSION) {
            Some(Self::Theme)
        } else {
            None
        }
    }
}

/// 一条待前端处理的打开请求，也是 `app_open_requested` 的 payload。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub kind: OpenRequestKind,
    /// 本机绝对路径。
    pub path: String,
}

static PENDING: Mutex<Vec<OpenRequest>> = Mutex::new(Vec::new());
static LAUNCH_ARGS_TAKEN: AtomicBool = AtomicBool::new(false);

/// 启动参数里的一项指的是哪个路径：`file:` 链接换成本机路径（百分号编码解开），别的原样当路径。
///
/// 链接带了主机名（指向别的机器或网络共享）、或者换不成本机路径时返回 `None`；`file://localhost/…`
/// 解析后主机名是空的，算本机。只看 `file` 这一种：`C:\…` 也能解析成链接（盘符被当成协议名），所以
/// 别的协议名一律按路径处理。
pub(crate) fn local_path(arg: &str) -> Option<PathBuf> {
    match url::Url::parse(arg) {
        Ok(link) if link.scheme() == FILE_URL_SCHEME => {
            if link.host_str().is_some_and(|host| !host.is_empty()) {
                return None;
            }
            link.to_file_path().ok()
        }
        _ => Some(PathBuf::from(arg)),
    }
}

/// 从 argv（含 argv[0]）里挑出存在的 `.seplugin` / `.sdt` 文件，相对路径按 `cwd` 解析。
pub fn open_requests(argv: &[String], cwd: &Path) -> Vec<OpenRequest> {
    argv.iter()
        .skip(1)
        .filter_map(|arg| {
            let path = local_path(arg)?;
            let kind = OpenRequestKind::of_path(&path)?;
            let absolute = if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            };
            absolute.is_file().then(|| OpenRequest {
                kind,
                path: absolute.to_string_lossy().into_owned(),
            })
        })
        .collect()
}

/// 并入队列（去重、超出上限丢最早的），返回这次新加进去的请求。
fn push_unique(pending: &mut Vec<OpenRequest>, requests: Vec<OpenRequest>) -> Vec<OpenRequest> {
    let mut added = Vec::new();
    for request in requests {
        if !pending.contains(&request) {
            pending.push(request.clone());
            added.push(request);
        }
    }
    let overflow = pending.len().saturating_sub(MAX_PENDING);
    pending.drain(..overflow);
    added.retain(|request| pending.contains(request));
    added
}

/// 取走某一类（`None` 为全部）请求，其余留在队列里等对应页面来取。
fn take_matching(
    pending: &mut Vec<OpenRequest>,
    kind: Option<OpenRequestKind>,
) -> Vec<OpenRequest> {
    let Some(kind) = kind else {
        return std::mem::take(pending);
    };
    let (taken, kept) = std::mem::take(pending)
        .into_iter()
        .partition(|request| request.kind == kind);
    *pending = kept;
    taken
}

/// 不开放插件的平台上不收插件包：这一类不入队，前端不会弹安装审阅框。
fn enqueue(mut requests: Vec<OpenRequest>) -> Vec<OpenRequest> {
    if !crate::plugin::availability::open() {
        let before = requests.len();
        requests.retain(|request| request.kind != OpenRequestKind::Plugin);
        if requests.len() != before {
            tracing::info!(
                count = before - requests.len(),
                "plugins are closed on this platform; plugin packages not queued"
            );
        }
    }
    if requests.is_empty() {
        return requests;
    }
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    push_unique(&mut pending, requests)
}

#[cfg(test)]
#[path = "file_open_tests.rs"]
mod tests;
