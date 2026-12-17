//! 岛几何：布局尺寸、右下锚点 ↔ 左上位置换算、工作区夹紧。全部是纯函数，便于单测。

use super::{HintSide, IslandLayout, IslandSize, PhysicalPoint};
use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};

/// 缺省锚点距工作区右下角的边距（逻辑像素）。
const DEFAULT_MARGIN: f64 = 24.0;

/// 提示条宽度（逻辑像素）。前端不另存这个值：`.sd-island-hint` 用 `flex: 1` 吃掉窗口里
/// 小球以外的全部宽度。
pub(super) const HINT_WIDTH: f64 = 240.0;

/// 工作区：左上角 + 尺寸（物理像素）。
pub(super) type Area = (PhysicalPosition<i32>, PhysicalSize<u32>);

/// 岛布局对应的窗口尺寸（物理像素）。
///
/// hint 布局 = 小球 + 提示条：窗口横向长出一个提示条的位置，高度仍是小球。
pub(super) fn island_size(size: IslandSize, layout: IslandLayout, scale: f64) -> PhysicalSize<u32> {
    let (w, h) = match layout {
        IslandLayout::Orb => (size.orb, size.orb),
        IslandLayout::Capsule => (size.capsule_width, size.capsule_height),
        IslandLayout::Hint => (size.orb + HINT_WIDTH, size.orb),
    };
    LogicalSize::new(w, h).to_physical(scale)
}

/// 把「右下角锚点 + 尺寸」换算成左上角位置，并夹紧到工作区内。
///
/// 返回 `(position, effective_anchor)`——夹紧后锚点可能被挪动，调用方要把新锚点回写。
pub(super) fn place_in_area(
    area: Area,
    anchor: PhysicalPoint,
    size: PhysicalSize<u32>,
) -> (PhysicalPosition<i32>, PhysicalPoint) {
    let (origin, extent) = area;
    let w = size.width as i64;
    let h = size.height as i64;
    let min_x = origin.x as i64;
    let min_y = origin.y as i64;
    let max_x = min_x + extent.width as i64;
    let max_y = min_y + extent.height as i64;
    // 窗口至少要能放进去：区域比窗口小时贴左上。
    let right = (anchor.x as i64).clamp(min_x + w.min(max_x - min_x), max_x);
    let bottom = (anchor.y as i64).clamp(min_y + h.min(max_y - min_y), max_y);
    let x = (right - w).max(min_x);
    let y = (bottom - h).max(min_y);
    (
        PhysicalPosition::new(x as i32, y as i32),
        PhysicalPoint {
            x: (x + w) as i32,
            y: (y + h) as i32,
        },
    )
}

/// hint 布局的摆法与提示条朝向。
///
/// 优先把提示条放在小球**左边**：窗口右下角仍是锚点，小球在屏幕上的位置一动不动。
/// 小球已经贴屏幕左边缘、左边放不下整条时改成**右边**：小球贴窗口左下角，提示条向右长。
/// 两种情况窗口都夹紧在工作区内——夹紧后小球的屏幕位置可能被推一点，与胶囊被夹紧时同理。
pub(super) fn place_hint(
    area: Area,
    anchor: PhysicalPoint,
    size: PhysicalSize<u32>,
    orb: PhysicalSize<u32>,
) -> (PhysicalPosition<i32>, HintSide) {
    let (origin, extent) = area;
    let min_x = origin.x as i64;
    let min_y = origin.y as i64;
    let max_x = min_x + extent.width as i64;
    let max_y = min_y + extent.height as i64;
    let w = size.width as i64;
    let h = size.height as i64;
    let bottom = (anchor.y as i64).clamp(min_y + h.min(max_y - min_y), max_y);
    let y = (bottom - h).max(min_y);
    if (anchor.x as i64) - w >= min_x {
        return (
            PhysicalPosition::new((anchor.x as i64 - w) as i32, y as i32),
            HintSide::Left,
        );
    }
    // 右侧摆法：小球贴窗口左下角 → 窗口左边 = 锚点 - 小球边长。
    let x = ((anchor.x as i64) - orb.width as i64).clamp(min_x, (max_x - w).max(min_x));
    (PhysicalPosition::new(x as i32, y as i32), HintSide::Right)
}

/// 缺省锚点：工作区右下角向内留边距。
pub(super) fn default_anchor(area: Area, scale: f64) -> PhysicalPoint {
    let margin = (DEFAULT_MARGIN * scale).round() as i64;
    let (origin, extent) = area;
    PhysicalPoint {
        x: (origin.x as i64 + extent.width as i64 - margin) as i32,
        y: (origin.y as i64 + extent.height as i64 - margin) as i32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area() -> Area {
        (PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1040))
    }

    #[test]
    fn anchor_inside_area_places_window_by_bottom_right() {
        let (pos, anchor) = place_in_area(
            area(),
            PhysicalPoint { x: 1800, y: 1000 },
            PhysicalSize::new(80, 80),
        );
        assert_eq!((pos.x, pos.y), (1720, 920));
        assert_eq!((anchor.x, anchor.y), (1800, 1000));
    }

    #[test]
    fn capsule_grows_up_left_from_same_anchor_and_is_clamped() {
        // 锚点贴近左上角：胶囊放不下，被推回工作区内，锚点跟着改。
        let (pos, anchor) = place_in_area(
            area(),
            PhysicalPoint { x: 100, y: 100 },
            PhysicalSize::new(400, 600),
        );
        assert_eq!((pos.x, pos.y), (0, 0));
        assert_eq!((anchor.x, anchor.y), (400, 600));
    }

    #[test]
    fn anchor_beyond_area_is_clamped_to_edge() {
        let (pos, anchor) = place_in_area(
            area(),
            PhysicalPoint { x: 5000, y: 5000 },
            PhysicalSize::new(80, 80),
        );
        assert_eq!((pos.x, pos.y), (1840, 960));
        assert_eq!((anchor.x, anchor.y), (1920, 1040));
    }

    #[test]
    fn area_smaller_than_window_sticks_to_origin() {
        let tiny = (PhysicalPosition::new(10, 20), PhysicalSize::new(50, 50));
        let (pos, _) = place_in_area(
            tiny,
            PhysicalPoint { x: 60, y: 70 },
            PhysicalSize::new(80, 80),
        );
        assert_eq!((pos.x, pos.y), (10, 20));
    }

    #[test]
    fn default_anchor_keeps_margin_scaled() {
        let a = default_anchor(area(), 2.0);
        assert_eq!((a.x, a.y), (1920 - 48, 1040 - 48));
    }

    #[test]
    fn island_size_follows_scale() {
        let s = island_size(IslandSize::DEFAULT, IslandLayout::Orb, 1.5);
        assert_eq!((s.width, s.height), (168, 168));
        let c = island_size(IslandSize::DEFAULT, IslandLayout::Capsule, 1.0);
        assert_eq!((c.width, c.height), (460, 680));
    }

    #[test]
    fn island_size_follows_preference() {
        let big = IslandSize {
            orb: 138.0,
            capsule_width: 520.0,
            capsule_height: 760.0,
        };
        let s = island_size(big, IslandLayout::Orb, 1.0);
        assert_eq!((s.width, s.height), (138, 138));
        let c = island_size(big, IslandLayout::Capsule, 1.0);
        assert_eq!((c.width, c.height), (520, 760));
        let h = island_size(big, IslandLayout::Hint, 1.0);
        assert_eq!((h.width, h.height), (138 + 240, 138));
    }

    #[test]
    fn hint_grows_to_the_left_and_keeps_the_orb_anchor() {
        let orb = PhysicalSize::new(80, 80);
        let hint = PhysicalSize::new(320, 80);
        let (pos, side) = place_hint(area(), PhysicalPoint { x: 1800, y: 1000 }, hint, orb);
        assert_eq!(side, HintSide::Left);
        // 窗口右边仍贴在锚点上，小球不动。
        assert_eq!((pos.x, pos.y), (1480, 920));
        assert_eq!(
            (pos.x + hint.width as i32, pos.y + hint.height as i32),
            (1800, 1000)
        );
    }

    #[test]
    fn hint_flips_to_the_right_when_the_orb_hugs_the_left_edge() {
        let orb = PhysicalSize::new(80, 80);
        let hint = PhysicalSize::new(320, 80);
        let (pos, side) = place_hint(area(), PhysicalPoint { x: 100, y: 1000 }, hint, orb);
        assert_eq!(side, HintSide::Right);
        // 小球贴窗口左下角：窗口左边 = 锚点 - 小球边长，再夹紧到工作区内。
        assert_eq!((pos.x, pos.y), (20, 920));
        assert_eq!(pos.x + orb.width as i32, 100);
    }

    #[test]
    fn hint_keeps_the_work_area_when_the_screen_is_narrow() {
        let tiny = (PhysicalPosition::new(0, 0), PhysicalSize::new(200, 200));
        let orb = PhysicalSize::new(80, 80);
        let hint = PhysicalSize::new(320, 80);
        let (pos, side) = place_hint(tiny, PhysicalPoint { x: 100, y: 100 }, hint, orb);
        assert_eq!(side, HintSide::Right);
        // 窗口比工作区还宽时贴左边，不与已有布局的夹紧行为分叉。
        assert_eq!((pos.x, pos.y), (0, 20));
    }
}
