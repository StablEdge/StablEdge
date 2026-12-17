//! 主题色与 `src/index.css` 逐个比对。只实现这几个 token 用得到的最小 CSS 子集：
//! 注释、`--name: value;`、`var(--x)`、`#rrggbb` / `#rgb`、`rgb()` / `rgba()`。

use std::collections::HashMap;

use super::*;

const INDEX_CSS: &str = include_str!("../../../../src/index.css");

/// 选择器所在块的正文（选择器必须顶格写在行首）。
fn block<'a>(css: &'a str, selector: &str) -> &'a str {
    let head = format!("\n{selector} {{");
    let start = css.find(&head).expect("selector block") + head.len();
    let mut depth = 1usize;
    for (offset, ch) in css[start..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return &css[start..start + offset];
                }
            }
            _ => {}
        }
    }
    panic!("unterminated block {selector}");
}

fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("/*") {
        out.push_str(&rest[..open]);
        let close = rest[open..].find("*/").expect("closed comment");
        rest = &rest[open + close + 2..];
    }
    out.push_str(rest);
    out
}

fn variables(body: &str, into: &mut HashMap<String, String>) {
    for decl in strip_comments(body).split(';') {
        let Some((name, value)) = decl.trim().split_once(':') else {
            continue;
        };
        if let Some(name) = name.trim().strip_prefix("--") {
            into.insert(name.to_owned(), value.trim().to_owned());
        }
    }
}

fn resolve<'a>(vars: &'a HashMap<String, String>, name: &str) -> &'a str {
    let value = vars.get(name).unwrap_or_else(|| panic!("--{name} missing"));
    match value
        .strip_prefix("var(--")
        .and_then(|rest| rest.strip_suffix(')'))
    {
        Some(next) => resolve(vars, next.trim()),
        None => value,
    }
}

fn parse_color(value: &str) -> Color {
    if let Some(hex) = value.strip_prefix('#') {
        let hex: String = if hex.len() == 3 {
            hex.chars().flat_map(|c| [c, c]).collect()
        } else {
            hex.to_owned()
        };
        let byte = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex color");
        return Color::rgb(byte(0), byte(2), byte(4));
    }
    let inner = value
        .strip_prefix("rgba(")
        .or_else(|| value.strip_prefix("rgb("))
        .and_then(|rest| rest.strip_suffix(')'))
        .unwrap_or_else(|| panic!("unsupported color {value}"));
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    let channel = |at: usize| parts[at].parse::<u8>().expect("color channel");
    let alpha = parts
        .get(3)
        .map_or(1.0, |a| a.parse::<f32>().expect("alpha"));
    Color::rgba(channel(0), channel(1), channel(2), alpha)
}

fn theme(dark: bool) -> HashMap<String, String> {
    let mut vars = HashMap::new();
    variables(block(INDEX_CSS, ":root"), &mut vars);
    if dark {
        variables(block(INDEX_CSS, ".dark"), &mut vars);
    }
    vars
}

fn assert_matches(palette: &Palette, dark: bool) {
    let vars = theme(dark);
    let expected = [
        ("overlay-scrim", palette.scrim),
        ("scrim-soft", palette.scrim_soft),
        ("on-scrim", palette.on_scrim),
        ("wna-primary", palette.brand),
        ("wna-primary-bg", palette.brand_soft),
        ("surface-overlay", palette.surface_overlay),
        ("surface-hover", palette.surface_hover),
        ("border-default", palette.line),
        ("fg-muted", palette.fg_muted),
        ("danger", palette.danger),
        ("success", palette.success),
    ];
    for (token, color) in expected {
        let css = parse_color(resolve(&vars, token));
        assert_eq!(css, color, "--{token} (dark = {dark})");
    }
}

#[test]
fn light_palette_matches_index_css() {
    assert_matches(&LIGHT, false);
}

#[test]
fn dark_palette_matches_index_css() {
    assert_matches(&DARK, true);
}

#[test]
fn parser_handles_short_hex_and_rgba() {
    assert_eq!(parse_color("#fff"), Color::rgb(255, 255, 255));
    assert_eq!(
        parse_color("rgba(60, 137, 255, 0.15)"),
        Color::rgba(60, 137, 255, 0.15)
    );
}
