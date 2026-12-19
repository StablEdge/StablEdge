//! format.rs 的单测：直接喂字节，不碰 PipeWire 对象。

use super::*;

#[test]
fn maps_only_the_offered_formats() {
    assert_eq!(layout_for(VideoFormat::BGRx), Some(PixelLayout::Bgrx));
    assert_eq!(layout_for(VideoFormat::BGRA), Some(PixelLayout::Bgra));
    assert_eq!(layout_for(VideoFormat::RGBx), Some(PixelLayout::Rgbx));
    assert_eq!(layout_for(VideoFormat::RGBA), Some(PixelLayout::Rgba));
    assert_eq!(layout_for(VideoFormat::I420), None);
    assert!(OFFERED_FORMATS.iter().all(|f| layout_for(*f).is_some()));
}

#[test]
fn zero_stride_means_tightly_packed_rows() {
    let geometry = FrameGeometry::new(2, 2, 0, 0).unwrap();
    assert_eq!(geometry.needed(), Some(16));
}

#[test]
fn rejects_unusable_geometry() {
    assert_eq!(
        FrameGeometry::new(0, 4, 0, 0),
        Err(FrameError::BadSize {
            width: 0,
            height: 4
        })
    );
    assert!(FrameGeometry::new(MAX_DIMENSION + 1, 1, 0, 0).is_err());
    assert_eq!(
        FrameGeometry::new(2, 1, 0, 7),
        Err(FrameError::BadStride {
            stride: 7,
            row_bytes: 8
        })
    );
    assert!(FrameGeometry::new(2, 1, 0, -8).is_err());
}

#[test]
fn packs_rows_skipping_offset_and_row_padding() {
    // offset 2，每行 1 像素（4 字节）后跟 2 字节填充。
    let src = [9, 9, 1, 2, 3, 4, 0, 0, 5, 6, 7, 8];
    let geometry = FrameGeometry::new(1, 2, 2, 6).unwrap();
    let mut out = vec![42; 3];
    pack_rows(&src, &geometry, &mut out).unwrap();
    assert_eq!(out, [1, 2, 3, 4, 5, 6, 7, 8]);
}

#[test]
fn crop_packs_only_the_sub_rectangle() {
    // 3×2 的帧，每像素字节都等于它的序号；取右下角 2×1。
    let src: Vec<u8> = (0..6u8).flat_map(|px| [px; 4]).collect();
    let full = FrameGeometry::new(3, 2, 0, 12).unwrap();
    let crop = full.cropped(1, 1, 2, 1).unwrap();
    let mut out = Vec::new();
    pack_rows(&src, &crop, &mut out).unwrap();
    assert_eq!(out, [[4u8; 4], [5u8; 4]].concat());
    assert_eq!(full.cropped(0, 0, 3, 2), Some(full));
}

#[test]
fn crop_outside_the_frame_is_ignored() {
    let full = FrameGeometry::new(3, 2, 0, 0).unwrap();
    assert_eq!(full.cropped(2, 0, 2, 1), None);
    assert_eq!(full.cropped(-1, 0, 1, 1), None);
    assert_eq!(full.cropped(0, 0, 0, 1), None);
}

#[test]
fn truncated_buffer_leaves_previous_frame_untouched() {
    let geometry = FrameGeometry::new(2, 2, 0, 8).unwrap();
    let mut out = vec![7; 4];
    let err = pack_rows(&[0; 15], &geometry, &mut out).unwrap_err();
    assert_eq!(
        err,
        FrameError::Truncated {
            needed: 16,
            available: 15
        }
    );
    assert_eq!(out, [7; 4]);
}

#[test]
fn converts_bgrx_and_forces_opaque_alpha() {
    let image = to_rgba(PixelLayout::Bgrx, 1, 1, &[10, 20, 30, 0]).unwrap();
    assert_eq!(image.as_raw().as_slice(), &[30, 20, 10, OPAQUE]);
    let image = to_rgba(PixelLayout::Rgba, 1, 1, &[10, 20, 30, 0]).unwrap();
    assert_eq!(image.as_raw().as_slice(), &[10, 20, 30, OPAQUE]);
    let image = to_rgba(PixelLayout::Bgra, 2, 1, &[1, 2, 3, 4, 5, 6, 7, 8]).unwrap();
    assert_eq!(
        image.as_raw().as_slice(),
        &[3, 2, 1, OPAQUE, 7, 6, 5, OPAQUE]
    );
}

#[test]
fn conversion_rejects_length_mismatch() {
    assert!(to_rgba(PixelLayout::Rgbx, 2, 1, &[0; 4]).is_none());
}
