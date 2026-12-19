//! 取壁纸的完整流程（只在 Linux 上编译）：定位 → 读文件元数据 → 按 `sourceKey` 查缓存 →
//! 读文件、缩小模糊。同步实现，只在阻塞线程池里调用。

use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use super::cache::{source_key, WallpaperCache};
use super::constants::{reason, SOURCE_MAX_BYTES};
use super::gsettings;
use super::locate::{self, WallpaperSource};
use super::render::render_data_url;
use super::types::BackdropWallpaper;

/// 一次取图的结果；`path` 只用来写日志。
pub struct Resolved {
    pub wallpaper: BackdropWallpaper,
    pub path: Option<String>,
    /// 这次是否真的解码了（缓存未命中）。
    pub decoded: bool,
}

pub fn resolve(cache: &mut WallpaperCache) -> Resolved {
    let read_env = |name: &str| std::env::var(name).ok();
    let source = match locate::locate(&read_env, &gsettings::get) {
        Ok(source) => source,
        Err(why) => return unresolved(why, None),
    };
    let path = Path::new(&source.path);
    let meta = match fs::metadata(path) {
        Ok(meta) if meta.is_file() => meta,
        _ => return unresolved(reason::FILE_MISSING, Some(source)),
    };
    if meta.len() > SOURCE_MAX_BYTES {
        return unresolved(reason::FILE_TOO_LARGE, Some(source));
    }
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_nanos());
    let key = source_key(&source.path, modified_nanos, meta.len(), source.dark);
    if let Some(cached) = cache.get(&key) {
        return Resolved {
            wallpaper: cached,
            path: Some(source.path),
            decoded: false,
        };
    }
    let wallpaper = match fs::read(path) {
        Ok(raw) => match render_data_url(&raw) {
            Ok(data_url) => BackdropWallpaper::ready(data_url, key.clone()),
            Err(why) => BackdropWallpaper::unavailable(why),
        },
        Err(_) => BackdropWallpaper::unavailable(reason::FILE_UNREADABLE),
    };
    cache.put(key, wallpaper.clone());
    Resolved {
        wallpaper,
        path: Some(source.path),
        decoded: true,
    }
}

fn unresolved(why: &str, source: Option<WallpaperSource>) -> Resolved {
    Resolved {
        wallpaper: BackdropWallpaper::unavailable(why),
        path: source.map(|source| source.path),
        decoded: false,
    }
}
