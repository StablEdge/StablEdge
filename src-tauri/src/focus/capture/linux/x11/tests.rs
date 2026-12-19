//! 纯逻辑的单测：像素转换、矩形裁剪与补边、属性解析、进程父子关系。不连 X 服务器。

use super::pixels::{self, Area, PixelLayout};
use super::procfs;
use super::props;

fn layout(bpp: u8, pad: u8, msb: bool, masks: (u32, u32, u32)) -> PixelLayout {
    PixelLayout {
        bits_per_pixel: bpp,
        scanline_pad: pad,
        msb_first: msb,
        red_mask: masks.0,
        green_mask: masks.1,
        blue_mask: masks.2,
    }
}

const RGB888: (u32, u32, u32) = (0x00ff_0000, 0x0000_ff00, 0x0000_00ff);

#[test]
fn bgrx_little_endian_is_swizzled_and_made_opaque() {
    // 两个像素：红、半透明蓝（alpha 字节被忽略）。
    let data = [0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x80];
    let img = pixels::to_rgba(&data, 2, 1, &layout(32, 32, false, RGB888)).unwrap();
    assert_eq!(img.get_pixel(0, 0).0, [255, 0, 0, 255]);
    assert_eq!(img.get_pixel(1, 0).0, [0, 0, 255, 255]);
}

#[test]
fn msb_first_32bit_reads_big_endian() {
    let data = [0x00, 0x11, 0x22, 0x33];
    let img = pixels::to_rgba(&data, 1, 1, &layout(32, 32, true, RGB888)).unwrap();
    assert_eq!(img.get_pixel(0, 0).0, [0x11, 0x22, 0x33, 255]);
}

#[test]
fn rgb565_is_stretched_to_eight_bits() {
    // 0xF800 纯红，0x07E0 纯绿，小端。
    let data = [0x00, 0xf8, 0xe0, 0x07];
    let img = pixels::to_rgba(&data, 2, 1, &layout(16, 32, false, (0xf800, 0x07e0, 0x001f))).unwrap();
    assert_eq!(img.get_pixel(0, 0).0, [255, 0, 0, 255]);
    assert_eq!(img.get_pixel(1, 0).0, [0, 255, 0, 255]);
}

#[test]
fn row_padding_is_skipped() {
    // 24 位、行对齐 32 位：宽 1 的行占 4 字节（3 字节像素 + 1 字节补齐）。
    let lay = layout(24, 32, false, RGB888);
    assert_eq!(lay.stride(1), 4);
    let data = [0x01, 0x02, 0x03, 0xee, 0x04, 0x05, 0x06, 0xee];
    let img = pixels::to_rgba(&data, 1, 2, &lay).unwrap();
    assert_eq!(img.get_pixel(0, 0).0, [3, 2, 1, 255]);
    assert_eq!(img.get_pixel(0, 1).0, [6, 5, 4, 255]);
}

#[test]
fn short_data_and_odd_depths_are_errors() {
    assert!(pixels::to_rgba(&[0; 7], 2, 1, &layout(32, 32, false, RGB888)).is_err());
    assert!(pixels::to_rgba(&[0; 8], 8, 1, &layout(8, 32, false, RGB888)).is_err());
    assert!(pixels::to_rgba(&[], 0, 5, &layout(32, 32, false, RGB888)).is_err());
}

#[test]
fn huge_sizes_are_rejected_before_allocating() {
    // 65535 × 65535 是 X 能表达的最大尺寸，超过上限，不能分配也不能 panic。
    let lay = layout(32, 32, false, RGB888);
    assert!(pixels::to_rgba(&[0; 16], 65535, 65535, &lay).is_err());
}

#[test]
fn areas_intersect_and_disjoint_ones_do_not() {
    let screen = Area { x: 0, y: 0, width: 1920, height: 1080 };
    let window = Area { x: -100, y: 1000, width: 300, height: 200 };
    assert_eq!(
        window.intersect(&screen),
        Some(Area { x: 0, y: 1000, width: 200, height: 80 })
    );
    let far = Area { x: 2000, y: 0, width: 10, height: 10 };
    assert_eq!(far.intersect(&screen), None);
}

#[test]
fn partial_capture_is_padded_back_to_the_window_size() {
    let whole = Area { x: -10, y: 0, width: 4, height: 2 };
    let part = Area { x: 0, y: 0, width: 2, height: 2 };
    // 只截到了右边两列（窗口左边一截在屏幕外）。
    let white = image::RgbaImage::from_pixel(2, 2, image::Rgba([255, 255, 255, 255]));
    let shifted = Area { x: -8, ..part };
    let canvas = pixels::place_on_canvas(&whole, &shifted, &white);
    assert_eq!(canvas.dimensions(), (4, 2));
    assert_eq!(canvas.get_pixel(0, 0).0, [0, 0, 0, 255]);
    assert_eq!(canvas.get_pixel(2, 1).0, [255, 255, 255, 255]);
    assert_eq!(canvas.get_pixel(3, 0).0, [255, 255, 255, 255]);
}

#[test]
fn property_text_prefers_utf8_and_falls_back_to_latin1() {
    assert_eq!(props::text("终端 — bash\0".as_bytes()), "终端 — bash");
    assert_eq!(props::text(&[b'c', b'a', b'f', 0xe9]), "café");
    assert_eq!(props::text(b"  \0\0"), "");
}

#[test]
fn wm_class_takes_the_class_part() {
    assert_eq!(props::wm_class_name(b"gnome-terminal-server\0Gnome-terminal\0"), "Gnome-terminal");
    assert_eq!(props::wm_class_name(b"xterm\0"), "xterm");
    assert_eq!(props::wm_class_name(b""), "");
}

#[test]
fn xft_dpi_sets_the_scale() {
    let resources = "Xcursor.size:\t24\nXft.antialias:\t1\nXft.dpi:\t144\n";
    assert_eq!(props::xft_dpi(resources), Some(144.0));
    assert_eq!(props::scale_from_resources(resources), 1.5);
    assert_eq!(props::scale_from_resources("Xft.hinting:\t1\n"), 1.0);
    assert_eq!(props::scale_from_resources("Xft.dpi:\tnope\n"), 1.0);
}

#[test]
fn stat_survives_spaces_and_parens_in_the_command_name() {
    let bash = procfs::parse_stat("1234 (bash) S 1000 1234 1234 0").unwrap();
    assert_eq!((bash.ppid, bash.comm.as_str()), (1000, "bash"));
    let weird = procfs::parse_stat("42 (a (weird) name) R 7 42 42").unwrap();
    assert_eq!((weird.ppid, weird.comm.as_str()), (7, "a (weird) name"));
    let cjk = procfs::parse_stat("9 (终端 x) S 1 9 9").unwrap();
    assert_eq!((cjk.ppid, cjk.comm.as_str()), (1, "终端 x"));
    assert_eq!(procfs::parse_stat("garbage"), None);
    assert_eq!(procfs::parse_stat("5 )bad( S 1"), None);
    assert_eq!(procfs::parse_stat("5 (short)"), None);
}

#[test]
fn descendants_are_found_by_walking_parents() {
    // 1 ← 100 ← 200 ← 300；500 的父进程是 1。
    let parent = |pid: u32| match pid {
        300 => Some(200),
        200 => Some(100),
        100 => Some(1),
        500 => Some(1),
        1 => Some(0),
        _ => None,
    };
    assert!(props::is_descendant_with(300, 100, parent));
    assert!(props::is_descendant_with(100, 100, parent));
    assert!(!props::is_descendant_with(500, 100, parent));
    assert!(!props::is_descendant_with(300, 0, parent));
}
