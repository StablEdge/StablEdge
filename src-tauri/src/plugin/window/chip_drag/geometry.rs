//! 光标换算与命中分类（纯函数，便于单测多显示器与 DPI 场景）。
//!
//! 输入全是物理像素：`GetCursorPos` 在每显示器 DPI 感知（v2）下返回虚拟桌面物理坐标，
//! Tauri 的 `inner_position` / `inner_size` 也是物理像素。副屏在主屏左侧或上方时坐标为负，
//! 这里一律按有符号整数算，不假设原点在左上。

use super::types::PluginChipDragPoint;

/// 认可的缩放比区间（Windows 100%～500%，留余量）；越界视为几何不可信。
pub(crate) const MIN_SCALE_FACTOR: f64 = 0.5;
pub(crate) const MAX_SCALE_FACTOR: f64 = 8.0;

/// 虚拟桌面上的一个物理像素点。
// 运行时只有 Windows 版 `pointer::imp::read` 构造它；其它平台只出现在类型里，按死代码放行。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PhysicalPoint {
    pub x: i32,
    pub y: i32,
}

/// 窗口客户区（物理像素）与它所在显示器的缩放比。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ClientArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// 光标 → 该窗口的视口坐标（CSS 逻辑像素）。不在客户区内、或缩放比不可信时返回 `None`。
///
/// 只按窗口所在显示器的缩放比折算，不含 WebView 自身的页面缩放；本应用不开页面缩放热键，
/// 两者一致（报告「与契约的出入」一节记有这一前提）。
pub(crate) fn viewport_point(
    cursor: PhysicalPoint,
    area: ClientArea,
) -> Option<PluginChipDragPoint> {
    if !area.scale.is_finite() || !(MIN_SCALE_FACTOR..=MAX_SCALE_FACTOR).contains(&area.scale) {
        return None;
    }
    let dx = f64::from(cursor.x) - f64::from(area.x);
    let dy = f64::from(cursor.y) - f64::from(area.y);
    if dx < 0.0 || dy < 0.0 || dx >= f64::from(area.width) || dy >= f64::from(area.height) {
        return None;
    }
    Some(PluginChipDragPoint {
        x: dx / area.scale,
        y: dy / area.scale,
    })
}

/// 光标下最上层根窗口是谁。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PointerTarget {
    Main,
    SelfWindow,
    Other,
}

/// 按根窗口句柄分类；任一句柄缺失（0）或主窗口与调用方相同（不该发生）都按 `Other`：
/// 判断不了一律按「不是主窗口」，宁可不插也不插错。
pub(crate) fn classify(top_root: usize, main_root: usize, caller_root: usize) -> PointerTarget {
    if top_root == 0 || main_root == caller_root {
        return PointerTarget::Other;
    }
    if main_root != 0 && top_root == main_root {
        PointerTarget::Main
    } else if caller_root != 0 && top_root == caller_root {
        PointerTarget::SelfWindow
    } else {
        PointerTarget::Other
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, y: i32, width: u32, height: u32, scale: f64) -> ClientArea {
        ClientArea {
            x,
            y,
            width,
            height,
            scale,
        }
    }

    fn point(x: f64, y: f64) -> Option<PluginChipDragPoint> {
        Some(PluginChipDragPoint { x, y })
    }

    #[test]
    fn primary_display_at_100_percent_is_identity() {
        let main = area(100, 50, 1200, 800, 1.0);
        assert_eq!(
            viewport_point(PhysicalPoint { x: 100, y: 50 }, main),
            point(0.0, 0.0)
        );
        assert_eq!(
            viewport_point(PhysicalPoint { x: 700, y: 450 }, main),
            point(600.0, 400.0)
        );
    }

    #[test]
    fn scaled_displays_divide_by_their_own_factor() {
        let at_150 = area(0, 0, 1800, 1200, 1.5);
        assert_eq!(
            viewport_point(PhysicalPoint { x: 300, y: 150 }, at_150),
            point(200.0, 100.0)
        );
        let at_200 = area(0, 0, 2000, 1600, 2.0);
        assert_eq!(
            viewport_point(PhysicalPoint { x: 999, y: 1 }, at_200),
            point(499.5, 0.5)
        );
    }

    /// 副屏在主屏右侧（主屏 2560 宽、副屏 150%）：坐标从副屏原点算起。
    #[test]
    fn secondary_display_offset_is_subtracted() {
        let main_on_secondary = area(2560 + 40, 30, 1500, 900, 1.5);
        assert_eq!(
            viewport_point(
                PhysicalPoint {
                    x: 2600 + 150,
                    y: 30 + 300
                },
                main_on_secondary
            ),
            point(100.0, 200.0)
        );
    }

    /// 副屏在主屏左侧 / 上方：窗口与光标都是负坐标。
    #[test]
    fn negative_coordinates_on_left_or_top_display() {
        let left = area(-1920, -200, 1600, 1000, 1.25);
        assert_eq!(
            viewport_point(
                PhysicalPoint {
                    x: -1920 + 250,
                    y: -200 + 125
                },
                left
            ),
            point(200.0, 100.0)
        );
        assert_eq!(
            viewport_point(PhysicalPoint { x: -1921, y: -100 }, left),
            None
        );
    }

    #[test]
    fn points_outside_client_area_are_rejected() {
        let main = area(0, 0, 800, 600, 1.0);
        assert_eq!(viewport_point(PhysicalPoint { x: 800, y: 10 }, main), None);
        assert_eq!(viewport_point(PhysicalPoint { x: 10, y: 600 }, main), None);
        assert_eq!(viewport_point(PhysicalPoint { x: -1, y: 10 }, main), None);
        assert_eq!(
            viewport_point(PhysicalPoint { x: 10, y: 10 }, area(0, 0, 0, 0, 1.0)),
            None
        );
    }

    #[test]
    fn untrusted_scale_factors_are_rejected() {
        let cursor = PhysicalPoint { x: 10, y: 10 };
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY, MAX_SCALE_FACTOR * 2.0] {
            assert_eq!(viewport_point(cursor, area(0, 0, 100, 100, scale)), None);
        }
    }

    #[test]
    fn extreme_coordinates_do_not_overflow() {
        let main = area(i32::MIN, i32::MIN, u32::MAX, u32::MAX, 1.0);
        let far = PhysicalPoint {
            x: i32::MAX - 1,
            y: i32::MAX - 1,
        };
        assert!(viewport_point(far, main).is_some());
    }

    #[test]
    fn classify_by_root_window() {
        assert_eq!(classify(10, 10, 20), PointerTarget::Main);
        assert_eq!(classify(20, 10, 20), PointerTarget::SelfWindow);
        assert_eq!(classify(30, 10, 20), PointerTarget::Other);
    }

    #[test]
    fn classify_unknown_handles_as_other() {
        assert_eq!(classify(0, 10, 20), PointerTarget::Other);
        assert_eq!(classify(10, 0, 0), PointerTarget::Other);
        assert_eq!(classify(10, 10, 10), PointerTarget::Other);
        assert_eq!(classify(20, 0, 20), PointerTarget::SelfWindow);
    }
}
