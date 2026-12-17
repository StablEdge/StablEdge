//! 按下与悬停的纯决策（移植 `stageModel.ts` 的 `pressAction` / `cursorFor`）。

use super::geometry::{hit_handle, point_in_rect, Handle, Point, Rect};
use super::tools::Tool;

/// 系统指针。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CursorKind {
    Cross,
    /// 文字工具在选区里：工字形。
    Text,
    Move,
    SizeNwse,
    SizeNesw,
    SizeWe,
    SizeNs,
    Arrow,
}

/// 在某点按下左键时的动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PressAction {
    Resize(Handle),
    /// 文字工具：在这点开输入。
    Text,
    /// 矩形 / 箭头 / 马赛克：开始画一笔。
    Draw,
    Move,
    /// 新建（或重新）框选。
    Create,
    None,
}

/// 按下时要看的舞台状态。
#[derive(Debug, Clone, Copy)]
pub(crate) struct PressContext {
    pub(crate) selection: Option<Rect>,
    pub(crate) tool: Option<Tool>,
    /// 已有标注：选区锁定（不移动、框外不重框），手柄仍可用。
    pub(crate) annotated: bool,
    /// 手柄命中半径（物理像素）。
    pub(crate) tolerance: f32,
}

/// 在 `point` 按下左键时的动作：手柄优先；选区里有工具就画（文字工具开输入），没工具就移动。
pub(crate) fn press_action(ctx: PressContext, point: Point) -> PressAction {
    let Some(selection) = ctx.selection else {
        return PressAction::Create;
    };
    if let Some(handle) = hit_handle(selection, point, ctx.tolerance) {
        return PressAction::Resize(handle);
    }
    let inside = point_in_rect(selection, point);
    match (inside, ctx.tool, ctx.annotated) {
        (true, Some(Tool::Text), _) => PressAction::Text,
        (true, Some(_), _) => PressAction::Draw,
        (_, _, true) => PressAction::None,
        (true, None, false) => PressAction::Move,
        (false, _, false) => PressAction::Create,
    }
}

/// 手柄对应的指针。
pub(crate) fn handle_cursor(handle: Handle) -> CursorKind {
    match handle {
        Handle::Nw | Handle::Se => CursorKind::SizeNwse,
        Handle::Ne | Handle::Sw => CursorKind::SizeNesw,
        Handle::N | Handle::S => CursorKind::SizeNs,
        Handle::E | Handle::W => CursorKind::SizeWe,
    }
}

/// 悬停时的指针，和按下后的动作对应；被别的屏认领的屏一律普通箭头。
pub(crate) fn cursor_for(action: PressAction, inactive: bool) -> CursorKind {
    if inactive {
        return CursorKind::Arrow;
    }
    match action {
        PressAction::Resize(handle) => handle_cursor(handle),
        PressAction::Text => CursorKind::Text,
        PressAction::Move => CursorKind::Move,
        PressAction::Draw | PressAction::Create => CursorKind::Cross,
        PressAction::None => CursorKind::Arrow,
    }
}

#[cfg(test)]
mod tests {
    //! 移植 `stageModel.test.ts` 的 pressAction / cursorFor 用例（线宽见 `tools.rs`，字号随 W③）。
    use super::*;

    fn press_action(
        selection: Option<Rect>,
        annotated: bool,
        tolerance: f32,
        point: Point,
    ) -> PressAction {
        with_tool(selection, None, annotated, tolerance, point)
    }

    fn with_tool(
        selection: Option<Rect>,
        tool: Option<Tool>,
        annotated: bool,
        tolerance: f32,
        point: Point,
    ) -> PressAction {
        let ctx = PressContext {
            selection,
            tool,
            annotated,
            tolerance,
        };
        super::press_action(ctx, point)
    }

    const SELECTION: Rect = Rect {
        x: 100,
        y: 100,
        width: 200,
        height: 100,
    };
    const TOLERANCE: f32 = 6.0;
    const INSIDE: Point = Point { x: 150, y: 150 };
    const OUTSIDE: Point = Point { x: 500, y: 500 };

    #[test]
    fn creates_when_there_is_no_selection() {
        assert_eq!(
            press_action(None, false, TOLERANCE, INSIDE),
            PressAction::Create
        );
    }

    #[test]
    fn handles_win_even_when_annotated() {
        let corner = Point { x: 300, y: 200 };
        assert_eq!(
            press_action(Some(SELECTION), true, TOLERANCE, corner),
            PressAction::Resize(Handle::Se)
        );
    }

    #[test]
    fn moves_inside_and_recreates_outside_until_annotated() {
        let sel = Some(SELECTION);
        assert_eq!(
            press_action(sel, false, TOLERANCE, INSIDE),
            PressAction::Move
        );
        assert_eq!(
            press_action(sel, false, TOLERANCE, OUTSIDE),
            PressAction::Create
        );
        assert_eq!(
            press_action(sel, true, TOLERANCE, OUTSIDE),
            PressAction::None
        );
        assert_eq!(
            press_action(sel, true, TOLERANCE, INSIDE),
            PressAction::None
        );
    }

    #[test]
    fn cursor_matches_the_press_action() {
        let sel = Some(SELECTION);
        let at = |point| press_action(sel, false, TOLERANCE, point);
        assert_eq!(
            cursor_for(at(Point { x: 100, y: 100 }), false),
            CursorKind::SizeNwse
        );
        assert_eq!(cursor_for(at(INSIDE), false), CursorKind::Move);
        assert_eq!(cursor_for(at(OUTSIDE), false), CursorKind::Cross);
        assert_eq!(cursor_for(at(OUTSIDE), true), CursorKind::Arrow);
    }

    #[test]
    fn tools_draw_or_type_inside_even_when_annotated() {
        let sel = Some(SELECTION);
        let at = |tool, annotated, point| with_tool(sel, Some(tool), annotated, TOLERANCE, point);
        assert_eq!(at(Tool::Rect, true, INSIDE), PressAction::Draw);
        assert_eq!(at(Tool::Text, false, INSIDE), PressAction::Text);
        assert_eq!(at(Tool::Mosaic, false, OUTSIDE), PressAction::Create);
        assert_eq!(at(Tool::Mosaic, true, OUTSIDE), PressAction::None);
        let corner = Point { x: 100, y: 100 };
        assert_eq!(
            at(Tool::Arrow, false, corner),
            PressAction::Resize(Handle::Nw)
        );
        assert_eq!(
            cursor_for(at(Tool::Text, false, INSIDE), false),
            CursorKind::Text
        );
        assert_eq!(
            cursor_for(at(Tool::Arrow, false, INSIDE), false),
            CursorKind::Cross
        );
    }

    #[test]
    fn every_handle_has_a_resize_cursor() {
        assert_eq!(handle_cursor(Handle::Ne), CursorKind::SizeNesw);
        assert_eq!(handle_cursor(Handle::Sw), CursorKind::SizeNesw);
        assert_eq!(handle_cursor(Handle::N), CursorKind::SizeNs);
        assert_eq!(handle_cursor(Handle::W), CursorKind::SizeWe);
    }
}
