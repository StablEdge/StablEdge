use super::*;

const WIDTH: u32 = 160;
const HEIGHT: u32 = 96;

fn blank() -> image::RgbaImage {
    image::RgbaImage::from_pixel(WIDTH, HEIGHT, image::Rgba([20, 20, 20, 255]))
}

/// 在 (x, y) 起画一块 w×h 的白色，模拟一行新文字或一个光标。
fn paint(mut image: image::RgbaImage, x: u32, y: u32, w: u32, h: u32) -> image::RgbaImage {
    for py in y..(y + h).min(HEIGHT) {
        for px in x..(x + w).min(WIDTH) {
            image.put_pixel(px, py, image::Rgba([230, 230, 230, 255]));
        }
    }
    image
}

fn sig(image: &image::RgbaImage) -> Signature {
    Signature::from_rgba(image)
}

#[test]
fn identical_frames_have_no_diff() {
    let a = sig(&blank());
    let d = diff(&a, &a.clone(), 12);
    assert_eq!(d.changed_cells, 0);
    assert_eq!(d.region, None);
    assert_eq!(d.total_cells, 10 * 6);
}

#[test]
fn a_new_line_of_text_is_located_by_its_cells() {
    // 一行字只占格子的一部分像素，平均亮度照样被拉动，外接矩形落在那一行上。
    let before = sig(&blank());
    let after = sig(&paint(blank(), 20, 40, 60, 6));
    let d = diff(&before, &after, 12);
    assert!(d.changed_cells >= 4);
    assert_eq!(
        d.region,
        Some(PixelRect {
            x: 16,
            y: 32,
            width: 80 - 16,
            height: 16,
        })
    );
}

#[test]
fn a_resized_target_counts_as_a_full_change() {
    let before = sig(&blank());
    let after = sig(&image::RgbaImage::from_pixel(
        80,
        48,
        image::Rgba([20, 20, 20, 255]),
    ));
    let d = diff(&before, &after, 12);
    assert_eq!(d.changed_cells, d.total_cells);
    assert_eq!(d.region.map(|r| (r.width, r.height)), Some((80, 48)));
}

#[test]
fn the_first_frame_is_only_a_baseline() {
    let mut tracker = ChangeTracker::new(TrackerConfig::default());
    assert_eq!(tracker.observe(sig(&blank())), None);
}

#[test]
fn a_change_is_reported_once_it_settles() {
    let mut tracker = ChangeTracker::new(TrackerConfig::default());
    let changed = paint(blank(), 0, 0, 64, 16);
    assert_eq!(tracker.observe(sig(&blank())), None);
    // 变了的这一帧还在动，不报；连续两帧不动才报。
    assert_eq!(tracker.observe(sig(&changed)), None);
    assert_eq!(tracker.observe(sig(&changed)), None);
    let event = tracker.observe(sig(&changed)).expect("settled change");
    assert!(!event.forced);
    assert_eq!(event.region.y, 0);
    // 报过之后它就是新基线，同样的画面不会再报。
    for _ in 0..5 {
        assert_eq!(tracker.observe(sig(&changed)), None);
    }
}

#[test]
fn a_blinking_cursor_never_triggers() {
    let mut tracker = ChangeTracker::new(TrackerConfig::default());
    let on = paint(blank(), 100, 50, 4, 12);
    tracker.observe(sig(&blank()));
    for round in 0..30 {
        let frame = if round % 2 == 0 { &on } else { &blank() };
        assert_eq!(tracker.observe(sig(frame)), None, "第 {round} 帧");
    }
}

#[test]
fn a_continuously_scrolling_log_is_forced_out() {
    // 构建日志一直在滚：每帧都在动，攒够 max_pending_frames 帧也得报一次。
    let config = TrackerConfig::default();
    let mut tracker = ChangeTracker::new(config);
    tracker.observe(sig(&blank()));
    let mut reported = None;
    for frame_index in 0..config.max_pending_frames {
        let line_y = (frame_index * 8) % HEIGHT;
        let frame = paint(paint(blank(), 0, line_y, WIDTH, 6), 0, 0, WIDTH, 6);
        if let Some(event) = tracker.observe(sig(&frame)) {
            reported = Some((frame_index, event));
            break;
        }
    }
    let (frame_index, event) = reported.expect("forced report");
    assert_eq!(frame_index + 1, config.max_pending_frames);
    assert!(event.forced);
}

#[test]
fn reset_makes_the_next_frame_a_new_baseline() {
    let mut tracker = ChangeTracker::new(TrackerConfig::default());
    tracker.observe(sig(&blank()));
    tracker.reset();
    let other = paint(blank(), 0, 0, WIDTH, HEIGHT);
    for _ in 0..5 {
        assert_eq!(tracker.observe(sig(&other)), None);
    }
}
