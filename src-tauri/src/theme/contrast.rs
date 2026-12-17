//! 对比度护栏（方案 3.5 第 7 条）：`--fg`/`--surface`、`--on-accent`/`--wna-primary` 要 4.5:1，
//! `--fg-muted`/`--surface` 要 3:1。只标红、不拦（Q6）。主题没覆盖的变量取官方值。

use super::color_syntax::parse_color;
use super::manifest::ThemeBase;
use super::report::ContrastResult;
use super::tokens::{ParsedMode, MODE_DARK, MODE_LIGHT};
use super::value_syntax::ParsedValue;

const FG: &str = "--fg";
const FG_MUTED: &str = "--fg-muted";
const SURFACE: &str = "--surface";
const ON_ACCENT: &str = "--on-accent";
const PRIMARY: &str = "--wna-primary";
const RATIO_TEXT: f64 = 4.5;
const RATIO_MUTED: f64 = 3.0;
const PAIRS: &[(&str, &str, f64)] = &[
    (FG, SURFACE, RATIO_TEXT),
    (ON_ACCENT, PRIMARY, RATIO_TEXT),
    (FG_MUTED, SURFACE, RATIO_MUTED),
];
/// 引用链最多跟几层（白名单内成环已在 `tokens` 拦掉，这里只防御）。
const MAX_RESOLVE_DEPTH: usize = 8;
const LUMINANCE_OFFSET: f64 = 0.05;
const ROUND_FACTOR: f64 = 100.0;

/// 官方明暗取值，出处 `src/index.css`：明色在 `:root`（13、20、22、29、31、111 行），
/// 暗色在 `.dark`（319、324、327、329、376 行）。`--wna-primary` 明色是 `var(--brand-500)`。
const OFFICIAL_LIGHT: &[(&str, &str)] = &[
    (FG, "#18181b"),
    (FG_MUTED, "#5f5f69"),
    (SURFACE, "#ffffff"),
    (ON_ACCENT, "#ffffff"),
    (PRIMARY, "#1677ff"),
];
const OFFICIAL_DARK: &[(&str, &str)] = &[
    (FG, "#d8d8de"),
    (FG_MUTED, "#9a9aa4"),
    (SURFACE, "#09090b"),
    (ON_ACCENT, "#ffffff"),
    (PRIMARY, "#3c89ff"),
];

/// 按主题声明的基底算明 / 暗两组对比度。
pub fn check_contrast(
    base: ThemeBase,
    light: &ParsedMode,
    dark: &ParsedMode,
) -> Vec<ContrastResult> {
    let mut out = Vec::new();
    if base != ThemeBase::Dark {
        out.extend(check_mode(MODE_LIGHT, light, OFFICIAL_LIGHT));
    }
    if base != ThemeBase::Light {
        out.extend(check_mode(MODE_DARK, dark, OFFICIAL_DARK));
    }
    out
}

fn check_mode(mode: &str, parsed: &ParsedMode, official: &[(&str, &str)]) -> Vec<ContrastResult> {
    let surface = official_color(official, SURFACE).unwrap_or([1.0, 1.0, 1.0, 1.0]);
    PAIRS
        .iter()
        .map(|(fg, bg, minimum)| {
            let ratio = resolve(bg, parsed, official, 0).and_then(|bg_color| {
                let bg_color = composite(bg_color, surface);
                let fg_color = composite(resolve(fg, parsed, official, 0)?, bg_color);
                Some(round2(contrast_ratio(fg_color, bg_color)))
            });
            ContrastResult {
                mode: mode.to_string(),
                foreground: (*fg).to_string(),
                background: (*bg).to_string(),
                ratio,
                minimum: *minimum,
                passed: ratio.is_some_and(|value| value >= *minimum),
            }
        })
        .collect()
}

fn official_color(official: &[(&str, &str)], name: &str) -> Option<[f64; 4]> {
    let raw = official.iter().find(|(key, _)| *key == name)?.1;
    parse_color(raw).ok()?.evaluate(&mut |_| None)
}

fn resolve(
    name: &str,
    parsed: &ParsedMode,
    official: &[(&str, &str)],
    depth: usize,
) -> Option<[f64; 4]> {
    if depth > MAX_RESOLVE_DEPTH {
        return None;
    }
    match parsed.get(name) {
        Some(ParsedValue::Color(expr)) => {
            expr.evaluate(&mut |target| resolve(target, parsed, official, depth + 1))
        }
        Some(_) => None,
        None => official_color(official, name),
    }
}

/// `top` 按不透明度盖在不透明的 `bottom` 上。
fn composite(top: [f64; 4], bottom: [f64; 4]) -> [f64; 4] {
    let alpha = top[3];
    let blend = |index: usize| top[index] * alpha + bottom[index] * (1.0 - alpha);
    [blend(0), blend(1), blend(2), 1.0]
}

fn channel_luminance(value: f64) -> f64 {
    if value <= 0.039_28 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

/// WCAG 2.x 相对亮度。
fn luminance(color: [f64; 4]) -> f64 {
    0.2126 * channel_luminance(color[0])
        + 0.7152 * channel_luminance(color[1])
        + 0.0722 * channel_luminance(color[2])
}

pub fn contrast_ratio(a: [f64; 4], b: [f64; 4]) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    let (hi, lo) = if la >= lb { (la, lb) } else { (lb, la) };
    (hi + LUMINANCE_OFFSET) / (lo + LUMINANCE_OFFSET)
}

fn round2(value: f64) -> f64 {
    (value * ROUND_FACTOR).round() / ROUND_FACTOR
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::color_syntax::ColorExpr;

    fn color(raw: &str) -> ParsedValue {
        ParsedValue::Color(parse_color(raw).unwrap())
    }

    #[test]
    fn official_values_pass() {
        let results = check_contrast(ThemeBase::Both, &ParsedMode::new(), &ParsedMode::new());
        assert_eq!(results.len(), PAIRS.len() * 2);
        assert!(results
            .iter()
            .filter(|r| r.foreground != ON_ACCENT)
            .all(|r| r.passed));
    }

    #[test]
    fn low_contrast_is_flagged_and_references_resolve() {
        let mut light = ParsedMode::new();
        light.insert(FG.into(), color("#eeeeee"));
        light.insert(
            FG_MUTED.into(),
            ParsedValue::Color(ColorExpr::Var(FG.into())),
        );
        let results = check_contrast(ThemeBase::Light, &light, &ParsedMode::new());
        assert_eq!(results.len(), PAIRS.len());
        let fg = results.iter().find(|r| r.foreground == FG).unwrap();
        assert!(!fg.passed);
        assert!(fg.ratio.unwrap() < RATIO_TEXT);
        let muted = results.iter().find(|r| r.foreground == FG_MUTED).unwrap();
        assert_eq!(muted.ratio, fg.ratio);
    }

    #[test]
    fn black_on_white_is_21() {
        let ratio = contrast_ratio([0.0, 0.0, 0.0, 1.0], [1.0, 1.0, 1.0, 1.0]);
        assert!((ratio - 21.0).abs() < 1e-9);
    }
}
