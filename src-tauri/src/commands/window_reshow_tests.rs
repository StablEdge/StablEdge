use super::{centered_position, fitted_size};
use tauri::{PhysicalPosition, PhysicalSize};

fn size(width: u32, height: u32) -> PhysicalSize<u32> {
    PhysicalSize::new(width, height)
}

/// 主窗口配置下限（1100×600，1 倍屏）。
fn main_min() -> PhysicalSize<u32> {
    size(1100, 600)
}

/// 不让下限起作用，只看比例。
fn no_min() -> PhysicalSize<u32> {
    size(1, 1)
}

#[test]
fn default_window_on_full_hd_is_left_alone() {
    // 1920×1080 减去 GNOME 顶栏。
    assert_eq!(
        fitted_size(size(1280, 800), size(1920, 1048), main_min()),
        None
    );
}

#[test]
fn default_window_on_small_screen_is_shrunk_to_the_min_height() {
    // 1366×768 减去顶栏：宽 0.85×1366=1161，按面积预算高只有 562，被夹到下限 600。
    assert_eq!(
        fitted_size(size(1280, 800), size(1366, 736), main_min()),
        Some(size(1161, 600))
    );
}

#[test]
fn wayland_full_screen_work_area_respects_the_min_width() {
    // p0464c 验收：Wayland 的 work_area 是整块 1280×800。0.85×1280=1088 比下限 1100 小，
    // 旧算法给 1088×680，被夹回 1100×680，占真实工作区（约 1214×768）80.6%，又被最大化。
    let fitted = fitted_size(size(1280, 800), size(1280, 800), main_min());
    assert_eq!(fitted, Some(size(1100, 605)));
    let fitted = fitted.unwrap();
    let real_work_area = 1214.0 * 768.0;
    let ratio = f64::from(fitted.width) * f64::from(fitted.height) / real_work_area;
    assert!(ratio < 0.8, "ratio of the real work area = {ratio}");
}

#[test]
fn window_filling_the_work_area_is_shrunk_by_area_budget() {
    assert_eq!(
        fitted_size(size(1280, 768), size(1280, 768), no_min()),
        Some(size(1088, 587))
    );
}

#[test]
fn shrinking_never_grows_a_side() {
    // 窄而高：宽度 820 本来就小于工作区的 85%（850），宽不动，高按面积预算缩。
    assert_eq!(
        fitted_size(size(820, 1000), size(1000, 1000), no_min()),
        Some(size(820, 792))
    );
}

#[test]
fn restored_window_is_centered_in_the_work_area() {
    // p0464f Xorg：1280×800 的工作区扣掉左边 Dock 66、顶栏 32，是 (66,32) 起的 1214×768。
    let origin = PhysicalPosition::new(66, 32);
    let centered = centered_position(origin, size(1214, 768), size(1100, 600));
    assert_eq!(centered, PhysicalPosition::new(123, 116));
    // 右边缘 123+1100=1223，在屏宽 1280 以内。
    assert!(centered.x + 1100 <= 66 + 1214);
}

#[test]
fn window_larger_than_the_work_area_sticks_to_its_top_left() {
    let origin = PhysicalPosition::new(66, 32);
    let placed = centered_position(origin, size(1214, 688), size(1300, 700));
    assert_eq!(placed, origin);
}

#[test]
fn exactly_at_the_threshold_is_left_alone() {
    // 800×1000 = 1000×1000 的 80%，mutter 只在「超过」时最大化。
    assert_eq!(
        fitted_size(size(800, 1000), size(1000, 1000), no_min()),
        None
    );
}
