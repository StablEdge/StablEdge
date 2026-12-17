//! 颜色取值语法（方案 3.4 第一行）：十六进制、`rgb()/rgba()`、`hsl()/hsla()`、`transparent`、
//! `color-mix(in srgb, …)` 与 `var(--白名单变量)`。解析成表达式树，对比度和成环检查都在树上做。

const PERCENT_SUFFIX: &str = "%";
const KEYWORD_TRANSPARENT: &str = "transparent";
const MIX_SPACE: &str = "in srgb";
const VAR_PREFIX: &str = "--";
const PERCENT_FULL: f64 = 100.0;

/// 十六进制、`rgb()`、`hsl()` 这类直接写分量的颜色单独成块。
#[path = "color_channels.rs"]
mod channels;
use channels::{parse_hex, parse_hsl, parse_rgb};

/// 解析后的颜色。引用只记名字，取值时由调用方给出解析函数。
#[derive(Debug, Clone, PartialEq)]
pub enum ColorExpr {
    /// 0～1 的 sRGB 分量加不透明度。
    Rgba([f64; 4]),
    Var(String),
    Mix {
        first: Box<ColorExpr>,
        first_pct: Option<f64>,
        second: Box<ColorExpr>,
        second_pct: Option<f64>,
    },
}

impl ColorExpr {
    /// 收集引用到的变量名（含 `color-mix` 内部）。
    pub fn references(&self, out: &mut Vec<String>) {
        match self {
            Self::Rgba(_) => {}
            Self::Var(name) => out.push(name.clone()),
            Self::Mix { first, second, .. } => {
                first.references(out);
                second.references(out);
            }
        }
    }

    /// 求值；`resolve` 返回被引用变量的颜色，取不到时整体返回 `None`。
    pub fn evaluate(&self, resolve: &mut dyn FnMut(&str) -> Option<[f64; 4]>) -> Option<[f64; 4]> {
        match self {
            Self::Rgba(value) => Some(*value),
            Self::Var(name) => resolve(name),
            Self::Mix {
                first,
                first_pct,
                second,
                second_pct,
            } => {
                let a = first.evaluate(resolve)?;
                let b = second.evaluate(resolve)?;
                let (pa, pb) = mix_weights(*first_pct, *second_pct);
                let total = pa + pb;
                if total <= 0.0 {
                    return None;
                }
                let (wa, wb) = (pa / total, pb / total);
                let mut out = [0.0; 4];
                for (index, slot) in out.iter_mut().enumerate() {
                    *slot = a[index] * wa + b[index] * wb;
                }
                Some(out)
            }
        }
    }
}

fn mix_weights(first: Option<f64>, second: Option<f64>) -> (f64, f64) {
    match (first, second) {
        (Some(a), Some(b)) => (a, b),
        (Some(a), None) => (a, PERCENT_FULL - a),
        (None, Some(b)) => (PERCENT_FULL - b, b),
        (None, None) => (PERCENT_FULL / 2.0, PERCENT_FULL / 2.0),
    }
}

/// 纯数字：可带负号和小数点，不收指数、正号与其他字符。
pub fn parse_number(raw: &str) -> Option<f64> {
    let body = raw.strip_prefix('-').unwrap_or(raw);
    if body.is_empty() || !body.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return None;
    }
    if body.matches('.').count() > 1 || body == "." {
        return None;
    }
    raw.parse::<f64>().ok().filter(|value| value.is_finite())
}

pub fn parse_color(raw: &str) -> Result<ColorExpr, String> {
    parse_color_inner(raw.trim(), true)
}

fn parse_color_inner(raw: &str, allow_mix: bool) -> Result<ColorExpr, String> {
    let lower = raw.to_ascii_lowercase();
    if lower == KEYWORD_TRANSPARENT {
        return Ok(ColorExpr::Rgba([0.0; 4]));
    }
    if let Some(hex) = lower.strip_prefix('#') {
        return parse_hex(hex).ok_or_else(|| "十六进制颜色只接受 #rgb、#rrggbb、#rrggbbaa".into());
    }
    let (name, inner) = split_function(&lower).ok_or("不认识的颜色写法")?;
    match name {
        "var" => parse_var(inner).map(ColorExpr::Var),
        "rgb" | "rgba" => parse_rgb(inner).ok_or_else(|| "rgb() 参数不合法".into()),
        "hsl" | "hsla" => parse_hsl(inner).ok_or_else(|| "hsl() 参数不合法".into()),
        "color-mix" if allow_mix => parse_mix(inner),
        _ => Err(format!("不允许的函数 {name}()")),
    }
}

/// `name(inner)`：名字只含小写字母和连字符，括号必须包住整个剩余部分。
fn split_function(raw: &str) -> Option<(&str, &str)> {
    let open = raw.find('(')?;
    let name = &raw[..open];
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
        return None;
    }
    let inner = raw[open + 1..].strip_suffix(')')?;
    let mut depth = 0i32;
    for c in inner.chars() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth < 0 {
                    return None;
                }
            }
            _ => {}
        }
    }
    (depth == 0).then_some((name, inner))
}

fn parse_var(inner: &str) -> Result<String, String> {
    let name = inner.trim();
    let valid = name.starts_with(VAR_PREFIX)
        && name.len() > VAR_PREFIX.len()
        && name[VAR_PREFIX.len()..]
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if valid {
        Ok(name.to_string())
    } else {
        Err("var() 只接受一个变量名，不收回落值".into())
    }
}

/// 顶层逗号切分（跳过括号内的逗号）。
pub fn split_top_level(raw: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (index, c) in raw.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(raw[start..index].trim());
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(raw[start..].trim());
    parts
}

/// `<颜色> [N%]`：百分比只能在末尾，与颜色之间至少一个空白。
fn mix_operand(raw: &str) -> Result<(ColorExpr, Option<f64>), String> {
    if let Some((color, pct)) = raw.rsplit_once(char::is_whitespace) {
        if let Some(number) = pct.strip_suffix(PERCENT_SUFFIX).and_then(parse_number) {
            if !(0.0..=PERCENT_FULL).contains(&number) {
                return Err("color-mix 百分比超出 0～100".into());
            }
            return Ok((parse_color_inner(color.trim(), false)?, Some(number)));
        }
    }
    Ok((parse_color_inner(raw, false)?, None))
}

fn parse_mix(inner: &str) -> Result<ColorExpr, String> {
    let parts = split_top_level(inner);
    if parts.len() != 3 || parts[0] != MIX_SPACE {
        return Err("color-mix 只接受 (in srgb, 颜色 N%, 颜色)".into());
    }
    let (first, first_pct) = mix_operand(parts[1])?;
    let (second, second_pct) = mix_operand(parts[2])?;
    Ok(ColorExpr::Mix {
        first: Box::new(first),
        first_pct,
        second: Box::new(second),
        second_pct,
    })
}
