//! 盯显示器时遮掉终端版自己的窗口（[`SelfExclusion`]：终端版所在的那扇窗口及它弹出的窗，
//! 加上按进程排除的那些进程的窗口）：把这些窗口当前在该显示器上的矩形换算成 0–1 的比例，
//! 当作额外蒙版。变化判定（`focus::watch` 每帧现取）与快照都用同一套，只占用户蒙版剩下的名额
//! （[`crate::focus::region::with_extra_masks`]）。

use std::sync::Arc;

use super::self_pids::SelfExclusion;
use crate::focus::capture::{self, DisplayInfo, ScreenRect};
use crate::focus::region::{RelativeRect, MAX_MASKS};
use crate::focus::watch::ExtraMasks;

/// 一块窗口矩形与显示器的交集，按显示器的比例；不相交返回 `None`。
fn relative_to(display: &DisplayInfo, rect: &ScreenRect) -> Option<RelativeRect> {
    if display.width == 0 || display.height == 0 {
        return None;
    }
    let (dx, dy) = (i64::from(display.x), i64::from(display.y));
    let (dw, dh) = (i64::from(display.width), i64::from(display.height));
    let left = i64::from(rect.left).max(dx);
    let top = i64::from(rect.top).max(dy);
    let right = i64::from(rect.right).min(dx + dw);
    let bottom = i64::from(rect.bottom).min(dy + dh);
    if right <= left || bottom <= top {
        return None;
    }
    Some(RelativeRect {
        x: (left - dx) as f32 / dw as f32,
        y: (top - dy) as f32 / dh as f32,
        width: (right - left) as f32 / dw as f32,
        height: (bottom - top) as f32 / dh as f32,
    })
}

/// 这些窗口在这块显示器上的部分（按显示器比例），最多 [`MAX_MASKS`] 块。纯函数。
pub(super) fn display_masks(display: &DisplayInfo, rects: &[ScreenRect]) -> Vec<RelativeRect> {
    rects
        .iter()
        .filter_map(|rect| relative_to(display, rect))
        .take(MAX_MASKS)
        .collect()
}

/// 现取：第 `index` 块显示器上，终端版自己的窗口。阻塞调用。
pub(super) fn current_display_masks(index: u32, exclusion: &SelfExclusion) -> Vec<RelativeRect> {
    if exclusion.is_empty() {
        return Vec::new();
    }
    let Ok(displays) = capture::list_displays() else {
        return Vec::new();
    };
    let Some(display) = displays.iter().find(|d| d.index == index) else {
        return Vec::new();
    };
    let rects = capture::visible_window_rects(&exclusion.hwnds, &exclusion.pids);
    display_masks(display, &rects)
}

/// 给显示器盯梢用的每帧蒙版来源；没有要排除的窗口与进程时不装（`None`）。
pub(super) fn provider(index: u32, exclusion: Arc<SelfExclusion>) -> Option<ExtraMasks> {
    if exclusion.is_empty() {
        return None;
    }
    Some(Arc::new(move || current_display_masks(index, &exclusion)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::focus::region::{with_extra_masks, FocusRegions};

    fn display(x: i32, y: i32, width: u32, height: u32) -> DisplayInfo {
        DisplayInfo {
            index: 0,
            x,
            y,
            width,
            height,
            scale_factor: 1.0,
            primary: true,
        }
    }

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> ScreenRect {
        ScreenRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn a_window_inside_the_display_becomes_a_ratio_rect() {
        let masks = display_masks(&display(0, 0, 2000, 1000), &[rect(500, 250, 1500, 750)]);
        assert_eq!(
            masks,
            vec![RelativeRect {
                x: 0.25,
                y: 0.25,
                width: 0.5,
                height: 0.5
            }]
        );
    }

    #[test]
    fn windows_are_clipped_to_the_display_and_other_displays_are_ignored() {
        // 第二块屏在主屏右边：窗口横跨两块屏，只算落在这块上的部分。
        let second = display(2000, 0, 1000, 1000);
        let masks = display_masks(&second, &[rect(1500, 0, 2500, 500), rect(0, 0, 100, 100)]);
        assert_eq!(
            masks,
            vec![RelativeRect {
                x: 0.0,
                y: 0.0,
                width: 0.5,
                height: 0.5
            }]
        );
        assert!(display_masks(&display(0, 0, 0, 0), &[rect(0, 0, 10, 10)]).is_empty());
    }

    #[test]
    fn extra_masks_only_take_the_room_left_by_user_masks() {
        let user = RelativeRect {
            x: 0.1,
            y: 0.1,
            width: 0.1,
            height: 0.1,
        };
        let own = RelativeRect {
            x: 0.5,
            y: 0.5,
            width: 0.2,
            height: 0.2,
        };
        let regions = FocusRegions {
            crop: None,
            masks: vec![user; MAX_MASKS - 1],
        };
        let merged = with_extra_masks(&regions, &[own, own, own]);
        assert_eq!(merged.masks.len(), MAX_MASKS);
        assert_eq!(merged.masks[..MAX_MASKS - 1], regions.masks[..]);
        assert_eq!(merged.masks[MAX_MASKS - 1], own);
        let full = FocusRegions {
            crop: None,
            masks: vec![user; MAX_MASKS],
        };
        assert_eq!(with_extra_masks(&full, &[own]).masks.len(), MAX_MASKS);
    }

    #[test]
    fn nothing_to_exclude_means_no_provider() {
        assert!(provider(0, Arc::new(SelfExclusion::default())).is_none());
        assert!(current_display_masks(0, &SelfExclusion::default()).is_empty());
        let own_window = SelfExclusion {
            hwnds: [7].into(),
            pids: Default::default(),
        };
        assert!(
            provider(0, Arc::new(own_window)).is_some(),
            "a window alone is enough to mask"
        );
    }
}
