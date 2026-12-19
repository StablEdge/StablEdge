//! 分好类的启动参数交给谁：文件交给 `commands::file_open`（各平台）；链接只在 Linux 上由这里
//! 补交给 deep-link 插件，Windows、macOS 上链接全由插件自己处理，和改动前一样。
//!
//! Linux 上链接为什么还要这里转一手：单实例插件开了 `deep-link` 特性，会在我们的回调之前把 argv
//! 交给 deep-link 插件，但插件只认「程序名 + 恰好一个参数」这一种形状（`handle_cli_arguments`），
//! 多个参数里夹着的链接它不管（文件管理器按 `%U` 一次交多项时就会这样）。所以只有插件已经认过的
//! 那种形状这里跳过，其余每条链接按插件认的形状单独交一次，由它照常发 `deep-link://new-url`，
//! `on_open_url` 接。
//!
//! 冷启动的链接：deep-link 插件在 Builder 构建时就读了本进程 argv 并发出事件，那时 setup 还没跑、
//! `on_open_url` 还没挂上，事件没人收。Linux 上挂上之后由 [`replay_launch_links`] 重交一次。

use std::path::Path;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_deep_link::DeepLink;

use super::{log_ignored, process_argv, process_cwd, split, APP_LINK_SCHEME, LOG_TARGET};

/// 冷启动的链接要不要在 `on_open_url` 挂上后重交。Windows、macOS 保持原样（macOS 的链接本来就
/// 不走 argv；Windows 不在这次改动范围内）。
const REPLAY_COLD_START_LINKS: bool = cfg!(target_os = "linux");

/// 第二次启动时，插件没认的形状（多个参数里夹着的链接）要不要由这里逐条补交。只在 Linux 上做：
/// Windows 的协议关联只会给「程序名 + 一个链接」，那种形状插件自己已经处理；macOS 的链接不走
/// argv。两个平台上链接的处理保持改动前的样子。
const FORWARD_UNHANDLED_LINKS: bool = cfg!(target_os = "linux");

/// 单实例回调：第二个进程带来的参数分类后交出去。文件、链接各自去重；多个进程各带一个参数时
/// 回调按到达先后各跑一次，文件那一侧的待处理队列再去一次重。链接的补交只在 Linux 上做，
/// 见 [`FORWARD_UNHANDLED_LINKS`]。
pub(crate) fn forward_second_instance<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &str) {
    let requests = split(argv, Path::new(cwd));
    log_ignored(&requests.ignored);
    tracing::info!(
        target: LOG_TARGET,
        links = requests.links.len(),
        files = requests.files.len(),
        ignored = requests.ignored.len(),
        "second launch arguments classified"
    );
    if FORWARD_UNHANDLED_LINKS && !plugin_forwards_link(argv) {
        forward_links(app, &requests.links);
    }
    crate::commands::file_open::forward_files(app, &requests.files);
}

/// 冷启动带的链接：`on_open_url` 挂上之后调（`app_lifecycle::setup`）。只在 Linux 上做事。
pub(crate) fn replay_launch_links<R: Runtime>(app: &AppHandle<R>) {
    if !REPLAY_COLD_START_LINKS {
        return;
    }
    let requests = split(&process_argv(), &process_cwd());
    forward_links(app, &requests.links);
}

/// 单实例插件（`deep-link` 特性）已经把这份 argv 交给 deep-link 插件了没有：和插件的判断
/// 同口径——除程序名外恰好一个参数、能解析成链接、协议是本应用登记的那个。
pub(crate) fn plugin_forwards_link(argv: &[String]) -> bool {
    match argv {
        [_, only] => url::Url::parse(only).is_ok_and(|link| link.scheme() == APP_LINK_SCHEME),
        _ => false,
    }
}

/// 每条链接按 deep-link 插件认的形状（程序名 + 唯一参数）交一次。链接里可能带授权码，日志不写链接本身。
fn forward_links<R: Runtime>(app: &AppHandle<R>, links: &[url::Url]) {
    if links.is_empty() {
        return;
    }
    let Some(deep_link) = app.try_state::<DeepLink<R>>() else {
        tracing::warn!(
            target: LOG_TARGET,
            count = links.len(),
            "deep-link plugin is not ready; app links dropped"
        );
        return;
    };
    for link in links {
        let argv = [String::new(), link.to_string()];
        deep_link.handle_cli_arguments(argv.iter());
    }
    tracing::info!(
        target: LOG_TARGET,
        count = links.len(),
        "app links handed to the deep-link handler"
    );
}
