//! 命令 `window_backdrop_wallpaper` 的返回体。

use serde::Serialize;

use super::constants::reason;

// 每个平台只构造其中一部分变体（Linux 不产出 `NotApplicable`，其他平台只产出它），
// 但前端类型要一份完整的枚举，未构造的变体在各自平台上属于预期内。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BackdropWallpaperStatus {
    /// 已取到壁纸并做好模糊小图。
    Ready,
    /// Linux 上取不到或处理不了，原因见 `reason`；前端照旧走实色兜底。
    Unavailable,
    /// 非 Linux：不取壁纸。
    NotApplicable,
}

/// 只含模糊后的小图与摘要，不含壁纸文件路径。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackdropWallpaper {
    pub status: BackdropWallpaperStatus,
    /// 原因码，见 `constants::reason`；`ready` 时为 `ok`。
    pub reason: String,
    /// `ready` 时为 `data:image/jpeg;base64,...`，否则为 `null`。
    pub data_url: Option<String>,
    /// 壁纸路径 + 修改时间 + 大小 + 明暗的摘要；不变就不用换图。只在 `ready` 时给出。
    pub source_key: Option<String>,
}

// 构造函数只有 Linux 的取图流程（与单测）用得到。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl BackdropWallpaper {
    pub fn ready(data_url: String, source_key: String) -> Self {
        Self {
            status: BackdropWallpaperStatus::Ready,
            reason: reason::OK.to_owned(),
            data_url: Some(data_url),
            source_key: Some(source_key),
        }
    }

    pub fn unavailable(why: &str) -> Self {
        Self {
            status: BackdropWallpaperStatus::Unavailable,
            reason: why.to_owned(),
            data_url: None,
            source_key: None,
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub fn not_applicable() -> Self {
        Self {
            status: BackdropWallpaperStatus::NotApplicable,
            reason: reason::NOT_LINUX.to_owned(),
            data_url: None,
            source_key: None,
        }
    }
}
