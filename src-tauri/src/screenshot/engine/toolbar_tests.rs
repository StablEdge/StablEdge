//! 工具条尺寸照 Tailwind 类名逐项算（100% 缩放）：主条 302 × 42、颜色行 98 × 28、笔触行 102 × 38。

use super::*;

/// 按钮表收全了每个工具、颜色、笔触档和三个固定按钮，各一次；编号和按钮能来回转。
#[test]
fn every_button_has_its_own_ordinal() {
    let mut all: Vec<ToolbarButton> = Tool::ALL.into_iter().map(ToolbarButton::Tool).collect();
    all.extend([
        ToolbarButton::Undo,
        ToolbarButton::Cancel,
        ToolbarButton::Done,
    ]);
    all.extend(Ink::ALL.into_iter().map(ToolbarButton::Ink));
    all.extend(Brush::ALL.into_iter().map(ToolbarButton::Brush));
    assert_eq!(all, ToolbarButton::ALL.to_vec());
    for (ordinal, button) in ToolbarButton::ALL.into_iter().enumerate() {
        assert_eq!(button.ordinal(), ordinal);
        assert_eq!(ToolbarButton::from_ordinal(ordinal), Some(button));
    }
    assert_eq!(ToolbarButton::from_ordinal(ToolbarButton::ALL.len()), None);
}

const VIEWPORT: Size = Size {
    width: 1920,
    height: 1080,
};
const SELECTION: Rect = Rect {
    x: 400,
    y: 300,
    width: 600,
    height: 400,
};

fn button_rect(layout: &ToolbarLayout, wanted: ToolbarButton) -> RectF {
    layout
        .buttons
        .iter()
        .find(|(button, _)| *button == wanted)
        .map(|(_, rect)| *rect)
        .expect("button laid out")
}

#[test]
fn the_main_bar_matches_the_web_toolbar() {
    let layout = layout(SELECTION, None, 1.0, VIEWPORT);
    assert_eq!((layout.panel.width, layout.panel.height), (302.0, 42.0));
    assert_eq!(layout.buttons.len(), 8);
    assert_eq!(layout.separators.len(), 2);
    assert!(layout.row.is_none());
    // 右边和选区右边对齐，贴在选区下方 8px。
    assert_eq!((layout.bounds.x, layout.bounds.y), (698.0, 708.0));
    let first = button_rect(&layout, ToolbarButton::Tool(Tool::Rect));
    assert_eq!((first.x, first.y, first.width), (703.0, 713.0, 32.0));
}

#[test]
fn shape_tools_add_the_ink_row_under_the_bar() {
    let layout = layout(SELECTION, Some(Tool::Arrow), 1.0, VIEWPORT);
    let (kind, row) = layout.row.expect("ink row");
    assert_eq!(kind, RowKind::Ink);
    assert_eq!((row.width, row.height), (98.0, 28.0));
    assert_eq!(row.y - layout.panel.y, 48.0);
    assert_eq!(layout.bounds.height, 76.0);
    let red = button_rect(&layout, ToolbarButton::Ink(Ink::Red));
    assert_eq!((red.x - row.x, red.y - row.y, red.width), (9.0, 7.0, 14.0));
}

#[test]
fn the_mosaic_brush_adds_the_brush_row() {
    let layout = layout(SELECTION, Some(Tool::Mosaic), 1.0, VIEWPORT);
    let (kind, row) = layout.row.expect("brush row");
    assert_eq!(kind, RowKind::Brush);
    assert_eq!((row.width, row.height), (102.0, 38.0));
    let large = button_rect(&layout, ToolbarButton::Brush(Brush::Large));
    assert_eq!(large.x - row.x, 7.0 + 2.0 * 30.0);
    assert!(layout_with(Tool::MosaicBox).row.is_none());
}

fn layout_with(tool: Tool) -> ToolbarLayout {
    layout(SELECTION, Some(tool), 1.0, VIEWPORT)
}

#[test]
fn sizes_scale_and_the_corner_snaps_to_whole_pixels() {
    let layout = layout(SELECTION, None, 1.25, VIEWPORT);
    assert_eq!(layout.panel.width, 302.0 * 1.25);
    assert_eq!(layout.bounds.x, layout.bounds.x.round());
}

#[test]
fn hits_find_buttons_and_the_block_swallows_gaps() {
    let layout = layout(SELECTION, Some(Tool::Rect), 1.0, VIEWPORT);
    let undo = button_rect(&layout, ToolbarButton::Undo);
    let inside = Point {
        x: (undo.x + 4.0) as i32,
        y: (undo.y + 4.0) as i32,
    };
    assert_eq!(layout.hit(inside), Some(ToolbarButton::Undo));
    // 主条和颜色行之间的空隙：归工具条，但不是按钮。
    let gap = Point {
        x: layout.panel.x as i32 + 10,
        y: (layout.panel.y + layout.panel.height + 2.0) as i32,
    };
    assert!(layout.contains(gap));
    assert_eq!(layout.hit(gap), None);
    assert!(!layout.contains(Point { x: 10, y: 10 }));
}

#[test]
fn no_room_below_moves_the_block_above() {
    let low = Rect {
        y: 1000,
        height: 60,
        ..SELECTION
    };
    let layout = layout(low, None, 1.0, VIEWPORT);
    assert_eq!(layout.bounds.y, 1000.0 - 8.0 - 42.0);
}

#[test]
fn every_button_has_a_label() {
    assert_eq!(ToolbarButton::Undo.label_key(), "toolbar.undo");
    assert_eq!(ToolbarButton::Ink(Ink::Green).label_key(), "color.green");
    assert_eq!(
        ToolbarButton::Brush(Brush::Small).label_key(),
        "brush.small"
    );
}
