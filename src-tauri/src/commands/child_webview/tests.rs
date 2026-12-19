use super::backdrop::backdrop_rgba;
use super::Slot;
use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, Rect};

fn physical(x: i32, y: i32, width: u32, height: u32) -> Rect {
    Rect {
        position: PhysicalPosition::new(x, y).into(),
        size: PhysicalSize::new(width, height).into(),
    }
}

#[test]
fn physical_rect_is_divided_by_the_widget_scale() {
    let slot = Slot::from_rect(&physical(300, 120, 800, 600), 2);
    assert_eq!(
        slot,
        Slot {
            x: 150,
            y: 60,
            width: 400,
            height: 300
        }
    );
}

#[test]
fn scale_one_keeps_physical_numbers() {
    let slot = Slot::from_rect(&physical(300, 120, 800, 600), 1);
    assert_eq!(
        slot,
        Slot {
            x: 300,
            y: 120,
            width: 800,
            height: 600
        }
    );
}

#[test]
fn unusable_scale_falls_back_to_one() {
    let expected = Slot::from_rect(&physical(300, 120, 800, 600), 1);
    assert_eq!(Slot::from_rect(&physical(300, 120, 800, 600), 0), expected);
    assert_eq!(Slot::from_rect(&physical(300, 120, 800, 600), -3), expected);
}

#[test]
fn empty_size_is_raised_to_one_pixel() {
    let slot = Slot::from_rect(&physical(0, 0, 0, 0), 2);
    assert_eq!((slot.width, slot.height), (1, 1));
    // 1×1 的视图在 4 倍缩放下四舍五入也不能掉到 0（隐藏视图在 Linux 上不进叠放容器，不经这里）。
    let slot = Slot::from_rect(&physical(0, 0, 1, 1), 4);
    assert_eq!((slot.width, slot.height), (1, 1));
}

#[test]
fn opaque_background_is_laid_under_the_page_as_is() {
    // 浅色空白页的主题底色 #f5f5f5、网页白：原样垫底（U-15）。
    let theme = [245.0 / 255.0, 245.0 / 255.0, 245.0 / 255.0, 255.0 / 255.0];
    assert_eq!(backdrop_rgba(theme), Some(theme));
    let white = [1.0, 1.0, 1.0, 1.0];
    assert_eq!(backdrop_rgba(white), Some(white));
}

#[test]
fn non_opaque_background_is_not_backed() {
    // 谁要透明就让它透明：全透明、半透明都不垫。
    assert_eq!(backdrop_rgba([0.0, 0.0, 0.0, 0.0]), None);
    assert_eq!(backdrop_rgba([1.0, 1.0, 1.0, 0.5]), None);
}

#[test]
fn linux_child_views_get_the_backdrop_and_theme_changes_redraw_it() {
    // 建好就挂垫底、换底色后重画；只在 Linux 路径上。
    let stack = include_str!("gtk_stack.rs");
    assert!(stack.contains("super::backdrop::install(&view);"));
    let background = include_str!("../browser_tab/page_background.rs");
    let refresh = "if let Err(e) = crate::commands::child_webview::refresh_backdrop(webview)";
    assert!(background.contains(&format!("#[cfg(target_os = \"linux\")]\n    {refresh}")));
}

#[test]
fn logical_rect_passes_through_whatever_the_scale() {
    let rect = Rect {
        position: LogicalPosition::new(150.0, 60.0).into(),
        size: LogicalSize::new(400.0, 300.0).into(),
    };
    let expected = Slot {
        x: 150,
        y: 60,
        width: 400,
        height: 300,
    };
    assert_eq!(Slot::from_rect(&rect, 1), expected);
    assert_eq!(Slot::from_rect(&rect, 2), expected);
}
