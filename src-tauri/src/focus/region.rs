//! 画面屏蔽：锁定的画面里只看裁切框内，蒙版盖住的地方不看。
//!
//! 坐标都是相对整幅画面的比例（0~1）：窗口拉大缩小后同一块区域仍对得上。蒙版先按整幅画面
//! 涂成纯色，再裁切；涂成固定颜色的格子每帧都一样，变化检测自然看不到它，发给 agent 的截图
//! 里也只剩一块色块。
//!
//! 涂画面的部分只在 `focus-screen` 特性下编译；纯终端宿主只用这里的类型解析请求。

#[cfg(feature = "focus-screen")]
use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

/// 一次最多这么多块蒙版；再多不如换个裁切框。
pub const MAX_MASKS: usize = 16;

/// 蒙版涂的颜色。
#[cfg(feature = "focus-screen")]
const MASK_COLOR: Rgba<u8> = Rgba([32, 32, 32, 255]);

/// 画面上的一块矩形，按整幅画面的比例（0~1，左上角为原点）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct RelativeRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[cfg(feature = "focus-screen")]
impl RelativeRect {
    /// 换算到 `width`×`height` 的画面上：越界部分截掉，截完不足一像素返回 `None`。
    fn to_pixels(self, width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
        let span = |start: f32, length: f32, total: u32| {
            if !start.is_finite() || !length.is_finite() {
                return None;
            }
            let from = (start.clamp(0.0, 1.0) * total as f32).round() as u32;
            let to = ((start + length).clamp(0.0, 1.0) * total as f32).round() as u32;
            (to > from).then_some((from, to - from))
        };
        let (x, w) = span(self.x, self.width, width)?;
        let (y, h) = span(self.y, self.height, height)?;
        Some((x, y, w, h))
    }
}

/// 一个锁定画面的屏蔽设置。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct FocusRegions {
    /// 只看这块；为空看整幅。
    #[serde(default)]
    pub crop: Option<RelativeRect>,
    /// 这些地方不看。
    #[serde(default)]
    pub masks: Vec<RelativeRect>,
}

impl FocusRegions {
    pub fn validate(&self) -> Result<(), String> {
        if self.masks.len() > MAX_MASKS {
            return Err(format!("蒙版最多 {MAX_MASKS} 块"));
        }
        Ok(())
    }
}

/// 在用户蒙版之后追加 `extra`，总数不超过 [`MAX_MASKS`]：名额不够时用户自己画的优先。
#[cfg(feature = "focus-screen")]
pub fn with_extra_masks(regions: &FocusRegions, extra: &[RelativeRect]) -> FocusRegions {
    let room = MAX_MASKS.saturating_sub(regions.masks.len());
    let mut merged = regions.clone();
    merged.masks.extend(extra.iter().copied().take(room));
    merged
}

/// 涂蒙版、裁切。裁切框落在画面外时保留整幅，免得盯着一块空白。
#[cfg(feature = "focus-screen")]
pub fn apply(mut frame: RgbaImage, regions: &FocusRegions) -> RgbaImage {
    let (width, height) = frame.dimensions();
    for mask in &regions.masks {
        let Some((x, y, w, h)) = mask.to_pixels(width, height) else {
            continue;
        };
        for row in y..y + h {
            for col in x..x + w {
                frame.put_pixel(col, row, MASK_COLOR);
            }
        }
    }
    match regions.crop.and_then(|crop| crop.to_pixels(width, height)) {
        Some((x, y, w, h)) if (w, h) != (width, height) => {
            image::imageops::crop_imm(&frame, x, y, w, h).to_image()
        }
        _ => frame,
    }
}

#[cfg(test)]
#[path = "region/tests.rs"]
mod tests;
