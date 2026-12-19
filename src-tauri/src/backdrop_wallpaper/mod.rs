//! Linux 窗口背景的「模糊壁纸垫底」（仿 Mica）：取当前桌面壁纸，缩小并模糊成小 JPEG 交给前端，
//! 前端把它当作窗口最底层的不透明图层，上面照旧盖半透明底色。
//!
//! GNOME 不给应用提供「模糊窗口后面内容」的能力，只半透明会把后面窗口的文字透上来；
//! 垫一张模糊壁纸能有透明质感，又不会透出其他窗口。
//!
//! - 先看 `STABLEDGE_BACKDROP_WALLPAPER`（`off` 关闭 / 文件路径直接用）；
//! - 否则只认 GNOME 系桌面，按系统明暗经 `gsettings` 取 `picture-uri(-dark)`；
//! - 解码、缩小、模糊在阻塞线程池里做，进程内按 `sourceKey` 缓存。
//!
//! Windows / macOS 直接返回 `not_applicable`，行为与以前一致。定位、摘要、缓存与图片处理
//! 都是纯函数，各平台都能单测；子进程与文件读取只在 Linux 上编译。

// 纯逻辑在非 Linux 上只有单测会用到，正式编译里属于预期内的未用代码。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod cache;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod constants;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod locate;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod render;
mod types;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod webp_header;

#[cfg(target_os = "linux")]
mod gsettings;
#[cfg(target_os = "linux")]
mod resolve;
#[cfg(test)]
mod tests;

pub use types::BackdropWallpaper;

/// 当前壁纸的模糊小图。每次调用都重新读 gsettings 与文件修改时间（很便宜），
/// 壁纸或系统明暗变了下一次就能拿到新图；同一张图命中缓存，不重复解码。
#[cfg(target_os = "linux")]
pub async fn current() -> BackdropWallpaper {
    match tauri::async_runtime::spawn_blocking(linux::current_blocking).await {
        Ok(wallpaper) => wallpaper,
        Err(error) => {
            tracing::warn!(
                target: "backdrop_wallpaper",
                %error,
                "backdrop wallpaper task failed"
            );
            BackdropWallpaper::unavailable(constants::reason::TASK_FAILED)
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub async fn current() -> BackdropWallpaper {
    BackdropWallpaper::not_applicable()
}

#[cfg(target_os = "linux")]
mod linux {
    use std::sync::{Mutex, PoisonError};

    use super::cache::WallpaperCache;
    use super::resolve::{resolve, Resolved};
    use super::types::BackdropWallpaper;

    struct State {
        cache: WallpaperCache,
        /// 上一次写进日志的结论；结论没变就不再记，免得每次窗口聚焦都刷一行。
        last_logged: Option<(String, Option<String>)>,
    }

    /// 整个流程串行：多个窗口同时来要时，后来的等前一个解完直接命中缓存。
    static STATE: Mutex<State> = Mutex::new(State {
        cache: WallpaperCache::new(),
        last_logged: None,
    });

    pub(super) fn current_blocking() -> BackdropWallpaper {
        let mut state = STATE.lock().unwrap_or_else(PoisonError::into_inner);
        let resolved = resolve(&mut state.cache);
        let outcome = (
            resolved.wallpaper.reason.clone(),
            resolved.wallpaper.source_key.clone(),
        );
        if resolved.decoded || state.last_logged.as_ref() != Some(&outcome) {
            trace(&resolved);
            state.last_logged = Some(outcome);
        }
        resolved.wallpaper
    }

    fn trace(resolved: &Resolved) {
        let wallpaper = &resolved.wallpaper;
        tracing::info!(
            target: "backdrop_wallpaper",
            status = ?wallpaper.status,
            reason = %wallpaper.reason,
            path = ?resolved.path,
            source_key = ?wallpaper.source_key,
            data_url_len = wallpaper.data_url.as_ref().map_or(0, String::len),
            decoded = resolved.decoded,
            "backdrop wallpaper resolved"
        );
    }
}
