//! 直接写出分量的颜色：`#rgb/#rrggbb/#rrggbbaa`、`rgb()/rgba()`、`hsl()/hsla()`，都落成 0～1 的 sRGB。

use super::{parse_number, ColorExpr, PERCENT_FULL, PERCENT_SUFFIX};

const DEG_SUFFIX: &str = "deg";
const RGB_MAX: f64 = 255.0;
const HUE_TURN: f64 = 360.0;
const HEX_RADIX: u32 = 16;

pub(super) fn parse_hex(hex: &str) -> Option<ColorExpr> {
    let digits: Vec<u8> = hex
        .chars()
        .map(|c| c.to_digit(HEX_RADIX).map(|d| d as u8))
        .collect::<Option<_>>()?;
    let channel = |hi: u8, lo: u8| f64::from(hi * 16 + lo) / RGB_MAX;
    let rgba = match digits.len() {
        3 => [
            channel(digits[0], digits[0]),
            channel(digits[1], digits[1]),
            channel(digits[2], digits[2]),
            1.0,
        ],
        6 | 8 => {
            let alpha = if digits.len() == 8 {
                channel(digits[6], digits[7])
            } else {
                1.0
            };
            [
                channel(digits[0], digits[1]),
                channel(digits[2], digits[3]),
                channel(digits[4], digits[5]),
                alpha,
            ]
        }
        _ => return None,
    };
    Some(ColorExpr::Rgba(rgba))
}

/// 分量：逗号或空白分隔，可带 `/ 不透明度`。
fn split_components(inner: &str) -> (Vec<&str>, Option<&str>) {
    let (main, alpha) = match inner.split_once('/') {
        Some((main, alpha)) => (main, Some(alpha.trim())),
        None => (inner, None),
    };
    let parts = main
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|part| !part.is_empty())
        .collect();
    (parts, alpha)
}

fn component(raw: &str, scale: f64) -> Option<f64> {
    let value = match raw.strip_suffix(PERCENT_SUFFIX) {
        Some(pct) => parse_number(pct)? / PERCENT_FULL,
        None => parse_number(raw)? / scale,
    };
    (0.0..=1.0).contains(&value).then_some(value)
}

fn alpha_of(parts: &[&str], index: usize, slash: Option<&str>) -> Option<f64> {
    match (parts.get(index).copied(), slash) {
        (Some(_), Some(_)) => None,
        (Some(raw), None) | (None, Some(raw)) => component(raw, 1.0),
        (None, None) => Some(1.0),
    }
}

pub(super) fn parse_rgb(inner: &str) -> Option<ColorExpr> {
    let (parts, slash) = split_components(inner);
    if !(3..=4).contains(&parts.len()) {
        return None;
    }
    let r = component(parts[0], RGB_MAX)?;
    let g = component(parts[1], RGB_MAX)?;
    let b = component(parts[2], RGB_MAX)?;
    Some(ColorExpr::Rgba([r, g, b, alpha_of(&parts, 3, slash)?]))
}

pub(super) fn parse_hsl(inner: &str) -> Option<ColorExpr> {
    let (parts, slash) = split_components(inner);
    if !(3..=4).contains(&parts.len()) {
        return None;
    }
    let hue_raw = parts[0].strip_suffix(DEG_SUFFIX).unwrap_or(parts[0]);
    let hue = parse_number(hue_raw)?.rem_euclid(HUE_TURN) / HUE_TURN;
    let sat = parts[1]
        .strip_suffix(PERCENT_SUFFIX)
        .and_then(parse_number)?
        / PERCENT_FULL;
    let light = parts[2]
        .strip_suffix(PERCENT_SUFFIX)
        .and_then(parse_number)?
        / PERCENT_FULL;
    if !(0.0..=1.0).contains(&sat) || !(0.0..=1.0).contains(&light) {
        return None;
    }
    let [r, g, b] = hsl_to_rgb(hue, sat, light);
    Some(ColorExpr::Rgba([r, g, b, alpha_of(&parts, 3, slash)?]))
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> [f64; 3] {
    if s == 0.0 {
        return [l, l, l];
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let channel = |t: f64| {
        let t = t.rem_euclid(1.0);
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    [channel(h + 1.0 / 3.0), channel(h), channel(h - 1.0 / 3.0)]
}
