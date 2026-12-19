//! `sourceKey` 摘要与进程内结果缓存（纯逻辑，各平台都能单测）。

use std::fmt::Write as _;

use sha2::{Digest, Sha256};

use super::constants::{CACHE_CAPACITY, SOURCE_KEY_BYTES, SOURCE_KEY_VERSION};
use super::types::BackdropWallpaper;

/// 路径 + 修改时间 + 大小 + 明暗 + 图片参数版本的摘要。只回摘要，不把用户的文件路径交给前端。
pub fn source_key(path: &str, modified_nanos: u128, len: u64, dark: bool) -> String {
    let mut hasher = Sha256::new();
    hasher.update(SOURCE_KEY_VERSION.as_bytes());
    hasher.update([0u8]);
    hasher.update(path.as_bytes());
    hasher.update([0u8]);
    hasher.update(modified_nanos.to_le_bytes());
    hasher.update(len.to_le_bytes());
    hasher.update([u8::from(dark)]);
    let digest = hasher.finalize();
    digest.iter().take(SOURCE_KEY_BYTES).fold(
        String::with_capacity(SOURCE_KEY_BYTES * 2),
        |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        },
    )
}

/// 最近用过的几张图（亮 / 暗各一张）；同一张图重复调用不重复解码。
/// 解不开的结果也缓存：不支持的格式没必要每次聚焦都把大文件再读一遍。
#[derive(Default)]
pub struct WallpaperCache {
    entries: Vec<(String, BackdropWallpaper)>,
}

impl WallpaperCache {
    /// `const`：要放进 `static Mutex`。
    pub const fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    pub fn get(&self, key: &str) -> Option<BackdropWallpaper> {
        self.entries
            .iter()
            .find(|(cached, _)| cached == key)
            .map(|(_, wallpaper)| wallpaper.clone())
    }

    pub fn put(&mut self, key: String, wallpaper: BackdropWallpaper) {
        self.entries.retain(|(cached, _)| *cached != key);
        if self.entries.len() >= CACHE_CAPACITY {
            self.entries.remove(0);
        }
        self.entries.push((key, wallpaper));
    }
}
