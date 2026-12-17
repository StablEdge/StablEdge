//! 插件窗口几何：预设位置、锚点换算、夹紧到工作区（纯函数，物理像素）。

use crate::plugin::manifest::{PluginWindowAnchor, PluginWindowPosition};

/// 层叠：相对打开者窗口左上角的偏移（逻辑像素），与工作区窗口一致。
pub(crate) const CASCADE_OFFSET: f64 = 32.0;
/// 四角预设离工作区边缘的距离（逻辑像素）。
pub(crate) const CORNER_MARGIN: f64 = 16.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    fn right(self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    fn bottom(self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    fn contains(self, x: i64, y: i64) -> bool {
        x >= i64::from(self.x) && x < self.right() && y >= i64::from(self.y) && y < self.bottom()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Size {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Point {
    pub x: i32,
    pub y: i32,
}

pub(crate) fn scaled(logical: f64, scale: f64) -> i32 {
    (logical * scale).round() as i32
}

/// 尺寸不超过工作区（不允许覆盖整个屏幕之外的区域）。
pub(crate) fn fit_size(area: Rect, size: Size) -> Size {
    Size {
        width: size.width.min(area.width),
        height: size.height.min(area.height),
    }
}

/// 把窗口左上角夹紧到工作区内：窗口整体可见；区域比窗口小时贴左上。
pub(crate) fn clamp_into(area: Rect, origin: Point, size: Size) -> Point {
    let max_x = (area.right() - i64::from(size.width)).max(i64::from(area.x));
    let max_y = (area.bottom() - i64::from(size.height)).max(i64::from(area.y));
    Point {
        x: i64::from(origin.x).clamp(i64::from(area.x), max_x) as i32,
        y: i64::from(origin.y).clamp(i64::from(area.y), max_y) as i32,
    }
}

/// 按预设算初始左上角。`opener` 是打开者窗口左上角；没有打开者时层叠退回居中。
pub(crate) fn preset_origin(
    position: PluginWindowPosition,
    area: Rect,
    size: Size,
    opener: Option<Point>,
    scale: f64,
) -> Point {
    let margin = i64::from(scaled(CORNER_MARGIN, scale));
    let left = i64::from(area.x) + margin;
    let top = i64::from(area.y) + margin;
    let right = area.right() - margin - i64::from(size.width);
    let bottom = area.bottom() - margin - i64::from(size.height);
    let center = Point {
        x: (i64::from(area.x) + (i64::from(area.width) - i64::from(size.width)) / 2) as i32,
        y: (i64::from(area.y) + (i64::from(area.height) - i64::from(size.height)) / 2) as i32,
    };
    let raw = match position {
        PluginWindowPosition::Cascade => opener
            .map(|origin| {
                let offset = scaled(CASCADE_OFFSET, scale);
                Point {
                    x: origin.x.saturating_add(offset),
                    y: origin.y.saturating_add(offset),
                }
            })
            .unwrap_or(center),
        PluginWindowPosition::Center => center,
        PluginWindowPosition::TopLeft => Point {
            x: left as i32,
            y: top as i32,
        },
        PluginWindowPosition::TopRight => Point {
            x: right as i32,
            y: top as i32,
        },
        PluginWindowPosition::BottomLeft => Point {
            x: left as i32,
            y: bottom as i32,
        },
        PluginWindowPosition::BottomRight => Point {
            x: right as i32,
            y: bottom as i32,
        },
    };
    clamp_into(area, raw, size)
}

/// 窗口上锚点所在的屏幕坐标。
pub(crate) fn anchor_point(anchor: PluginWindowAnchor, origin: Point, size: Size) -> Point {
    let (w, h) = (size.width as i32, size.height as i32);
    match anchor {
        PluginWindowAnchor::TopLeft => origin,
        PluginWindowAnchor::TopRight => Point {
            x: origin.x + w,
            y: origin.y,
        },
        PluginWindowAnchor::BottomLeft => Point {
            x: origin.x,
            y: origin.y + h,
        },
        PluginWindowAnchor::BottomRight => Point {
            x: origin.x + w,
            y: origin.y + h,
        },
        PluginWindowAnchor::Center => Point {
            x: origin.x + w / 2,
            y: origin.y + h / 2,
        },
    }
}

/// 布局切换：新尺寸下让锚点保持不动，再夹紧到工作区（越界校正）。
pub(crate) fn relayout(
    anchor: PluginWindowAnchor,
    area: Rect,
    origin: Point,
    old: Size,
    new: Size,
) -> Point {
    let fixed = anchor_point(anchor, origin, old);
    let (w, h) = (new.width as i32, new.height as i32);
    let raw = match anchor {
        PluginWindowAnchor::TopLeft => fixed,
        PluginWindowAnchor::TopRight => Point {
            x: fixed.x - w,
            y: fixed.y,
        },
        PluginWindowAnchor::BottomLeft => Point {
            x: fixed.x,
            y: fixed.y - h,
        },
        PluginWindowAnchor::BottomRight => Point {
            x: fixed.x - w,
            y: fixed.y - h,
        },
        PluginWindowAnchor::Center => Point {
            x: fixed.x - w / 2,
            y: fixed.y - h / 2,
        },
    };
    clamp_into(area, raw, new)
}

/// 记住的位置是否仍可用：窗口中心落在某块工作区内（拔掉外接显示器后回退预设）。
pub(crate) fn area_for_saved(areas: &[Rect], origin: Point, size: Size) -> Option<Rect> {
    let cx = i64::from(origin.x) + i64::from(size.width) / 2;
    let cy = i64::from(origin.y) + i64::from(size.height) / 2;
    areas.iter().copied().find(|area| area.contains(cx, cy))
}

/// 插件自定坐标：相对工作区左上角的偏移（物理像素）→ 夹紧后的屏幕坐标。
pub(crate) fn offset_in_area(area: Rect, offset: Point, size: Size) -> Point {
    let raw = Point {
        x: (i64::from(area.x) + i64::from(offset.x)).clamp(i32::MIN.into(), i32::MAX.into()) as i32,
        y: (i64::from(area.y) + i64::from(offset.y)).clamp(i32::MIN.into(), i32::MAX.into()) as i32,
    };
    clamp_into(area, raw, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };
    const SIZE: Size = Size {
        width: 400,
        height: 300,
    };

    #[test]
    fn corners_keep_margin_and_scale() {
        let p = preset_origin(PluginWindowPosition::BottomRight, AREA, SIZE, None, 2.0);
        assert_eq!(
            p,
            Point {
                x: 1920 - 32 - 400,
                y: 1040 - 32 - 300
            }
        );
        let p = preset_origin(PluginWindowPosition::TopLeft, AREA, SIZE, None, 1.0);
        assert_eq!(p, Point { x: 16, y: 16 });
    }

    #[test]
    fn cascade_follows_opener_and_falls_back_to_center() {
        let opener = Some(Point { x: 100, y: 50 });
        let p = preset_origin(PluginWindowPosition::Cascade, AREA, SIZE, opener, 1.0);
        assert_eq!(p, Point { x: 132, y: 82 });
        let p = preset_origin(PluginWindowPosition::Cascade, AREA, SIZE, None, 1.0);
        assert_eq!(p, Point { x: 760, y: 370 });
        // 打开者贴在右下角：层叠后被推回工作区。
        let far = Some(Point { x: 1900, y: 1000 });
        let p = preset_origin(PluginWindowPosition::Cascade, AREA, SIZE, far, 1.0);
        assert_eq!(p, Point { x: 1520, y: 740 });
    }

    #[test]
    fn relayout_keeps_anchor_still() {
        let origin = Point { x: 1800, y: 900 };
        let orb = Size {
            width: 64,
            height: 64,
        };
        let card = Size {
            width: 320,
            height: 200,
        };
        let p = relayout(PluginWindowAnchor::BottomRight, AREA, origin, orb, card);
        assert_eq!(
            anchor_point(PluginWindowAnchor::BottomRight, p, card),
            Point { x: 1864, y: 964 }
        );
    }

    #[test]
    fn relayout_corrects_out_of_bounds() {
        let origin = Point { x: 0, y: 0 };
        let orb = Size {
            width: 64,
            height: 64,
        };
        let card = Size {
            width: 320,
            height: 200,
        };
        let p = relayout(PluginWindowAnchor::BottomRight, AREA, origin, orb, card);
        assert_eq!(p, Point { x: 0, y: 0 });
    }

    #[test]
    fn saved_bounds_on_missing_display_are_rejected() {
        let second = Rect {
            x: 1920,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let on_second = Point { x: 2500, y: 100 };
        assert_eq!(
            area_for_saved(&[AREA, second], on_second, SIZE),
            Some(second)
        );
        assert_eq!(area_for_saved(&[AREA], on_second, SIZE), None);
    }

    #[test]
    fn custom_offsets_are_clamped_to_the_work_area() {
        let second = Rect {
            x: 1920,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let p = offset_in_area(second, Point { x: -500, y: 9000 }, SIZE);
        assert_eq!(p, Point { x: 1920, y: 740 });
        let fitted = fit_size(
            Rect {
                x: 0,
                y: 0,
                width: 300,
                height: 200,
            },
            SIZE,
        );
        assert_eq!(
            fitted,
            Size {
                width: 300,
                height: 200
            }
        );
    }
}
