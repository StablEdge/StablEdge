use super::*;

/// 测试里的短超时：只需远小于正式常量。
const SHORT_WAIT: Duration = Duration::from_millis(50);
/// 行尾填充用的字节：出现在解出来的图里就说明填充没去掉。
const PAD: u8 = 0xEE;
const RED: [u8; 4] = [255, 0, 0, 255];
const GREEN: [u8; 4] = [0, 255, 0, 255];
const BLUE: [u8; 4] = [0, 0, 255, 255];
const HALF_WHITE: [u8; 4] = [255, 255, 255, 128];

fn decode(png: &[u8]) -> image::RgbaImage {
    image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .unwrap()
        .to_rgba8()
}

/// 2×2、四个分量、每行 12 字节（8 字节像素 + 4 字节填充），最后一行不带填充。
fn padded_rgba() -> Vec<u8> {
    [&RED[..], &GREEN, &[PAD; 4], &BLUE, &HALF_WHITE].concat()
}

fn frame(pixels: Vec<u8>, width: i32, height: i32, rowstride: i32, channels: i32) -> Frame {
    Frame {
        pixels: glib::Bytes::from_owned(pixels),
        width,
        height,
        rowstride,
        channels,
        bits: BITS_PER_SAMPLE,
    }
}

#[test]
fn wait_maps_each_outcome() {
    let (tx, rx) = mpsc::channel::<Outcome<String>>();
    tx.send(Ok("{}".to_string())).unwrap();
    assert_eq!(wait(&rx, SHORT_WAIT, EVAL_API).unwrap(), "{}");

    tx.send(Err("boom".to_string())).unwrap();
    assert!(matches!(
        wait(&rx, SHORT_WAIT, EVAL_API),
        Err(AgentBrowserError::Internal(m)) if m.contains("boom") && m.contains(EVAL_API)
    ));

    assert!(matches!(
        wait(&rx, SHORT_WAIT, EVAL_API),
        Err(AgentBrowserError::Timeout(s)) if s == SHORT_WAIT.as_secs()
    ));

    drop(tx);
    assert!(matches!(
        wait(&rx, SHORT_WAIT, SNAPSHOT_API),
        Err(AgentBrowserError::Internal(m)) if m.contains("dropped") && m.contains(SNAPSHOT_API)
    ));
}

#[test]
fn undefined_result_reads_as_json_null() {
    assert_eq!(json_or_null(None), "null");
    assert_eq!(
        json_or_null(Some(r#"{"ok":true}"#.to_string())),
        r#"{"ok":true}"#
    );
    // `null` 不是信封，上层按失败处理，和 WebView2 上页面正在跳转时一样。
    assert!(crate::agent_browser::dom::parse_envelope(&json_or_null(None)).is_err());
}

#[test]
fn png_keeps_pixels_and_drops_row_padding() {
    let png = png_from_rows(&padded_rgba(), 2, 2, 12, RGBA_CHANNELS).unwrap();
    let image = decode(&png);
    assert_eq!(image.dimensions(), (2, 2));
    assert_eq!(image.get_pixel(0, 0).0, RED);
    assert_eq!(image.get_pixel(1, 0).0, GREEN);
    assert_eq!(image.get_pixel(0, 1).0, BLUE);
    assert_eq!(image.get_pixel(1, 1).0, HALF_WHITE);
}

#[test]
fn png_accepts_rows_without_alpha() {
    // 2×1、三个分量、行尾没有填充。
    let pixels = [&RED[..3], &BLUE[..3]].concat();
    let image = decode(&png_from_rows(&pixels, 2, 1, 6, RGB_CHANNELS).unwrap());
    assert_eq!(image.dimensions(), (2, 1));
    assert_eq!(image.get_pixel(0, 0).0, RED);
    assert_eq!(image.get_pixel(1, 0).0, BLUE);
}

#[test]
fn png_rejects_buffers_that_do_not_match_the_geometry() {
    let pixels = padded_rgba();
    // 少一个字节。
    assert!(png_from_rows(&pixels[..pixels.len() - 1], 2, 2, 12, RGBA_CHANNELS).is_err());
    // 每行字节数比一行像素还短。
    assert!(png_from_rows(&pixels, 2, 2, 7, RGBA_CHANNELS).is_err());
    // 没有宽或高。
    assert!(png_from_rows(&pixels, 0, 2, 12, RGBA_CHANNELS).is_err());
    assert!(png_from_rows(&pixels, 2, 0, 12, RGBA_CHANNELS).is_err());
    // GdkPixbuf 不会给两个分量的图。
    assert!(png_from_rows(&pixels, 2, 2, 12, 2).is_err());
}

#[test]
fn encode_png_checks_what_the_pixbuf_reported() {
    let good = frame(padded_rgba(), 2, 2, 12, 4);
    assert_eq!(decode(&encode_png(&good).unwrap()).dimensions(), (2, 2));

    assert!(encode_png(&frame(padded_rgba(), -2, 2, 12, 4)).is_err());
    assert!(encode_png(&frame(padded_rgba(), 2, 0, 12, 4)).is_err());

    let deep = Frame { bits: 16, ..good };
    assert!(encode_png(&deep).is_err());
}
