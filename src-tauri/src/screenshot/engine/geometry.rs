//! 框选几何纯函数（移植 `screenshot-overlay/geometry.ts`）：选区归一化、手柄命中与缩放、
//! 整体移动、工具条与尺寸标签摆放。
//!
//! 选区一律是本屏物理像素整数（[`Rect`]）；摆放函数吃浮点（[`RectF`]），调用方先把 CSS 间距
//! 换成物理像素。

/// 本屏物理像素坐标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Point {
    pub(crate) x: i32,
    pub(crate) y: i32,
}

/// 本屏物理像素尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Size {
    pub(crate) width: i32,
    pub(crate) height: i32,
}

/// 左上角 + 非负宽高（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Rect {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

impl Rect {
    pub(crate) fn right(&self) -> i32 {
        self.x + self.width
    }

    pub(crate) fn bottom(&self) -> i32 {
        self.y + self.height
    }

    pub(crate) fn to_f(self) -> RectF {
        RectF {
            x: self.x as f32,
            y: self.y as f32,
            width: self.width as f32,
            height: self.height as f32,
        }
    }
}

/// 浮点尺寸（摆放与文字测量用）。
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct SizeF {
    pub(crate) width: f32,
    pub(crate) height: f32,
}

/// 浮点矩形（绘制指令与摆放用）。
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct RectF {
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) width: f32,
    pub(crate) height: f32,
}

impl RectF {
    /// 四边各向外扩 `by`（负数向内收）。
    pub(crate) fn inflate(self, by: f32) -> Self {
        Self {
            x: self.x - by,
            y: self.y - by,
            width: self.width + by * 2.0,
            height: self.height + by * 2.0,
        }
    }
}

/// 8 个手柄。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Handle {
    Nw,
    N,
    Ne,
    E,
    Se,
    S,
    Sw,
    W,
}

impl Handle {
    pub(crate) const ALL: [Handle; 8] = [
        Handle::Nw,
        Handle::N,
        Handle::Ne,
        Handle::E,
        Handle::Se,
        Handle::S,
        Handle::Sw,
        Handle::W,
    ];

    fn moves_west(self) -> bool {
        matches!(self, Handle::Nw | Handle::Sw | Handle::W)
    }

    fn moves_east(self) -> bool {
        matches!(self, Handle::Ne | Handle::Se | Handle::E)
    }

    fn moves_north(self) -> bool {
        matches!(self, Handle::Nw | Handle::Ne | Handle::N)
    }

    fn moves_south(self) -> bool {
        matches!(self, Handle::Sw | Handle::Se | Handle::S)
    }
}

/// 命中检测时角上的手柄优先：选区很小时边中点会和角挤在一起。
const HANDLE_HIT_ORDER: [Handle; 8] = [
    Handle::Nw,
    Handle::Ne,
    Handle::Se,
    Handle::Sw,
    Handle::N,
    Handle::E,
    Handle::S,
    Handle::W,
];

/// 夹到 `[min, max]`；`max < min` 时取 `min`（和前端一致，窄屏上工具条贴左）。
pub(crate) fn clamp<T: PartialOrd + Copy>(value: T, min: T, max: T) -> T {
    if max < min {
        return min;
    }
    if value < min {
        min
    } else if value > max {
        max
    } else {
        value
    }
}

/// 把点夹进本屏范围。
pub(crate) fn clamp_point(point: Point, bounds: Size) -> Point {
    Point {
        x: clamp(point.x, 0, bounds.width),
        y: clamp(point.y, 0, bounds.height),
    }
}

/// 两个对角点 → 左上角 + 非负宽高。
pub(crate) fn normalize_rect(a: Point, b: Point) -> Rect {
    Rect {
        x: a.x.min(b.x),
        y: a.y.min(b.y),
        width: (b.x - a.x).abs(),
        height: (b.y - a.y).abs(),
    }
}

pub(crate) fn is_empty_rect(rect: Rect) -> bool {
    rect.width <= 0 || rect.height <= 0
}

/// 点在边上也算在选区内。
pub(crate) fn point_in_rect(rect: Rect, point: Point) -> bool {
    point.x >= rect.x && point.x <= rect.right() && point.y >= rect.y && point.y <= rect.bottom()
}

/// 8 个手柄的中心点（浮点：奇数宽高时边中点落在半像素上，和前端一致）。
pub(crate) fn handle_center(rect: Rect, handle: Handle) -> (f32, f32) {
    let r = rect.to_f();
    let (left, top) = (r.x, r.y);
    let (right, bottom) = (r.x + r.width, r.y + r.height);
    let (mid_x, mid_y) = (r.x + r.width / 2.0, r.y + r.height / 2.0);
    match handle {
        Handle::Nw => (left, top),
        Handle::N => (mid_x, top),
        Handle::Ne => (right, top),
        Handle::E => (right, mid_y),
        Handle::Se => (right, bottom),
        Handle::S => (mid_x, bottom),
        Handle::Sw => (left, bottom),
        Handle::W => (left, mid_y),
    }
}

/// 点落在哪个手柄上（各轴距离都不超过 `tolerance`）；都不在时返回 `None`。
pub(crate) fn hit_handle(rect: Rect, point: Point, tolerance: f32) -> Option<Handle> {
    let (px, py) = (point.x as f32, point.y as f32);
    HANDLE_HIT_ORDER.into_iter().find(|&handle| {
        let (cx, cy) = handle_center(rect, handle);
        (px - cx).abs() <= tolerance && (py - cy).abs() <= tolerance
    })
}

/// 拖手柄：动被拖的那条（或两条）边，拖过对边时自动翻转，结果夹在屏内。
pub(crate) fn resize_rect(rect: Rect, handle: Handle, point: Point, bounds: Size) -> Rect {
    let target = clamp_point(point, bounds);
    let mut left = rect.x;
    let mut top = rect.y;
    let mut right = rect.right();
    let mut bottom = rect.bottom();
    if handle.moves_west() {
        left = target.x;
    }
    if handle.moves_east() {
        right = target.x;
    }
    if handle.moves_north() {
        top = target.y;
    }
    if handle.moves_south() {
        bottom = target.y;
    }
    normalize_rect(
        Point { x: left, y: top },
        Point {
            x: right,
            y: bottom,
        },
    )
}

/// 整体平移选区，不出屏。
pub(crate) fn move_rect(rect: Rect, dx: i32, dy: i32, bounds: Size) -> Rect {
    Rect {
        x: clamp(rect.x + dx, 0, bounds.width - rect.width),
        y: clamp(rect.y + dy, 0, bounds.height - rect.height),
        width: rect.width,
        height: rect.height,
    }
}

/// 工具条相对选区的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolbarPlacement {
    Below,
    Above,
    Inside,
}

/// 工具条（连同颜色行，按一整块 `panel` 算）摆放：右边与选区右边对齐、贴在选区下方外侧；
/// 下方放不下翻到上方外侧；再放不下放进选区内右下角。
pub(crate) fn place_toolbar(
    selection: RectF,
    panel: SizeF,
    viewport: SizeF,
    gap: f32,
) -> (f32, f32, ToolbarPlacement) {
    let right = selection.x + selection.width;
    let bottom = selection.y + selection.height;
    let max_x = viewport.width - panel.width;
    let outside_x = clamp(right - panel.width, 0.0, max_x);
    if bottom + gap + panel.height <= viewport.height {
        return (outside_x, bottom + gap, ToolbarPlacement::Below);
    }
    if selection.y - gap - panel.height >= 0.0 {
        return (
            outside_x,
            selection.y - gap - panel.height,
            ToolbarPlacement::Above,
        );
    }
    (
        clamp(right - gap - panel.width, 0.0, max_x),
        clamp(
            bottom - gap - panel.height,
            0.0,
            viewport.height - panel.height,
        ),
        ToolbarPlacement::Inside,
    )
}

/// 尺寸标签摆在选区左上角外侧；上方放不下时放进选区左上角内侧。
pub(crate) fn place_size_label(selection: RectF, label: SizeF, gap: f32) -> (f32, f32) {
    let above = selection.y - gap - label.height;
    let y = if above >= 0.0 {
        above
    } else {
        selection.y + gap
    };
    (selection.x.max(0.0), y)
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;
