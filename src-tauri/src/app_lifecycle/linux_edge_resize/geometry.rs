//! `linux_edge_resize` 的热区几何：四边四角各占多宽、某点落在哪个热区。纯计算，不碰 GTK 事件。

use gtk::gdk;

/// 热区单位是 GDK 坐标（已是逻辑像素）。参照 Windows 上 DWM 的隐形缩放边 4 + 4 = 8 个逻辑像素，
/// 但它在可见边**外面**；Linux 窗口外面什么都没有，热区只能压在页面里，所以按贴边的东西分档。
///
/// 上边、左边：侧栏两侧留白 0.5rem = 8px（`src/shared/ui/sidebarGutter.ts`），取 6 留 2 像素余量；
/// 标题栏左侧内边距 16px，右上角按钮（44×36）只让出最外一条。
const EDGE_GRIP: f64 = 6.0;

/// 右边、下边：贴边的滚动条在这两侧。全局细滚动条 6px（`src/index.css` 的 `::-webkit-scrollbar`，
/// 对话消息列表），主滚动区 12px（`--pane-scrollbar-size`）。取 5，和上游 1 倍屏那圈一样，不比现在多吃。
const SCROLLBAR_EDGE_GRIP: f64 = 5.0;

/// 四角沿两条边各延伸 12（= Linux 窗口圆角半径 `--window-corner-radius`）。
const CORNER_REACH: f64 = 12.0;

/// 四角往里的厚度：取 DWM 的 8，左下角正好到侧栏留白为止。
const CORNER_DEPTH: f64 = 8.0;

/// tauri-runtime-wry 那个按下处理用的边宽：5 × 缩放倍数（GDK 坐标已是逻辑像素，它又乘了一次）。
/// 我们放过去的按下它照样会开始缩放、又去不掉，所以热区至少盖住它那一圈，光标才和实际行为一致。
const UPSTREAM_INSET: i32 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Edge {
    North,
    South,
    West,
    East,
    NorthWest,
    NorthEast,
    SouthWest,
    SouthEast,
}

impl Edge {
    /// 交给窗口管理器的方向，和悬停时的 CSS 光标名（GDK 按光标主题解析）。
    pub(super) fn parts(self) -> (gdk::WindowEdge, &'static str) {
        match self {
            Edge::North => (gdk::WindowEdge::North, "n-resize"),
            Edge::South => (gdk::WindowEdge::South, "s-resize"),
            Edge::West => (gdk::WindowEdge::West, "w-resize"),
            Edge::East => (gdk::WindowEdge::East, "e-resize"),
            Edge::NorthWest => (gdk::WindowEdge::NorthWest, "nw-resize"),
            Edge::NorthEast => (gdk::WindowEdge::NorthEast, "ne-resize"),
            Edge::SouthWest => (gdk::WindowEdge::SouthWest, "sw-resize"),
            Edge::SouthEast => (gdk::WindowEdge::SouthEast, "se-resize"),
        }
    }
}

/// 热区尺寸：上左边宽、右下边宽，四角沿边延伸的长度和往里的厚度。
#[derive(Clone, Copy, Debug)]
pub(super) struct Grip {
    edge: f64,
    scroll_edge: f64,
    reach: f64,
    depth: f64,
}

impl Grip {
    pub(super) fn for_scale(scale: i32) -> Self {
        let upstream = f64::from(UPSTREAM_INSET.saturating_mul(scale.max(1)));
        let edge = EDGE_GRIP.max(upstream);
        let depth = CORNER_DEPTH.max(edge);
        Self {
            edge,
            scroll_edge: SCROLLBAR_EDGE_GRIP.max(upstream),
            reach: CORNER_REACH.max(depth),
            depth,
        }
    }
}

/// 纯函数，便于单测：`(x, y)` 是相对窗口左上角的坐标，落在哪条边或哪个角的热区里。
/// 沿两条边都离角不到 `reach`、且离其中一条边不到 `depth` 的算角（L 形）。
pub(super) fn edge_at(x: f64, y: f64, width: f64, height: f64, grip: Grip) -> Option<Edge> {
    if !(0.0..width).contains(&x) || !(0.0..height).contains(&y) {
        return None;
    }
    let in_depth =
        x < grip.depth || y < grip.depth || x >= width - grip.depth || y >= height - grip.depth;
    let (west, east) = (x < grip.reach, x >= width - grip.reach);
    let (north, south) = (y < grip.reach, y >= height - grip.reach);
    let corner = match (north, south, west, east) {
        (true, _, true, _) => Some(Edge::NorthWest),
        (true, _, _, true) => Some(Edge::NorthEast),
        (_, true, true, _) => Some(Edge::SouthWest),
        (_, true, _, true) => Some(Edge::SouthEast),
        _ => None,
    };
    if in_depth && corner.is_some() {
        corner
    } else if y < grip.edge {
        Some(Edge::North)
    } else if y >= height - grip.scroll_edge {
        Some(Edge::South)
    } else if x < grip.edge {
        Some(Edge::West)
    } else if x >= width - grip.scroll_edge {
        Some(Edge::East)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;
