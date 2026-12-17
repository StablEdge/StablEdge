use super::*;

fn rect(x: f32, y: f32, width: f32, height: f32) -> RelativeRect {
    RelativeRect {
        x,
        y,
        width,
        height,
    }
}

// 涂画面的几条只在 `focus-screen` 下有（纯终端宿主不取帧）。
#[cfg(feature = "focus-screen")]
fn white(width: u32, height: u32) -> RgbaImage {
    RgbaImage::from_pixel(width, height, Rgba([255, 255, 255, 255]))
}

#[cfg(feature = "focus-screen")]
#[test]
fn no_regions_keeps_the_whole_frame() {
    let frame = white(100, 50);
    assert_eq!(apply(frame.clone(), &FocusRegions::default()), frame);
}

#[cfg(feature = "focus-screen")]
#[test]
fn crop_keeps_only_the_relative_area() {
    let regions = FocusRegions {
        crop: Some(rect(0.5, 0.0, 0.5, 0.5)),
        masks: Vec::new(),
    };
    let out = apply(white(200, 100), &regions);
    assert_eq!(out.dimensions(), (100, 50));
}

#[cfg(feature = "focus-screen")]
#[test]
fn masks_are_painted_before_cropping_in_whole_frame_coordinates() {
    let regions = FocusRegions {
        crop: Some(rect(0.5, 0.0, 0.5, 1.0)),
        masks: vec![rect(0.5, 0.0, 0.25, 1.0)],
    };
    let out = apply(white(200, 100), &regions);
    assert_eq!(out.dimensions(), (100, 100));
    assert_eq!(*out.get_pixel(10, 10), MASK_COLOR);
    assert_eq!(*out.get_pixel(60, 10), Rgba([255, 255, 255, 255]));
}

#[cfg(feature = "focus-screen")]
#[test]
fn rects_outside_the_frame_are_clamped_or_ignored() {
    let regions = FocusRegions {
        crop: Some(rect(1.2, 0.0, 0.5, 1.0)),
        masks: vec![rect(-0.5, -0.5, 0.6, 0.6), rect(f32::NAN, 0.0, 1.0, 1.0)],
    };
    let out = apply(white(100, 100), &regions);
    assert_eq!(out.dimensions(), (100, 100));
    assert_eq!(*out.get_pixel(5, 5), MASK_COLOR);
    assert_eq!(*out.get_pixel(20, 20), Rgba([255, 255, 255, 255]));
}

#[cfg(feature = "focus-screen")]
#[test]
fn masked_changes_are_invisible_to_the_change_signature() {
    use crate::focus::change::Signature;
    let regions = FocusRegions {
        crop: None,
        masks: vec![rect(0.0, 0.0, 0.5, 1.0)],
    };
    let before = white(64, 64);
    let mut after = before.clone();
    for y in 0..64 {
        for x in 0..32 {
            after.put_pixel(x, y, Rgba([0, 0, 0, 255]));
        }
    }
    assert_eq!(
        Signature::from_rgba(&apply(before, &regions)),
        Signature::from_rgba(&apply(after, &regions))
    );
}

#[test]
fn too_many_masks_are_rejected() {
    let regions = FocusRegions {
        crop: None,
        masks: vec![rect(0.0, 0.0, 0.1, 0.1); MAX_MASKS + 1],
    };
    assert!(regions.validate().is_err());
}

#[test]
fn missing_fields_deserialize_as_empty() {
    let regions: FocusRegions = serde_json::from_str("{}").unwrap();
    assert_eq!(regions, FocusRegions::default());
}
