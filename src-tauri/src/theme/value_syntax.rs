//! token 取值语法（方案 3.4）：只认闭集写法，其余一律拒。颜色见 `color_syntax`。

use super::color_syntax::{parse_color, parse_number, split_top_level, ColorExpr};
use super::constants::{
    MAX_SHADOW_BLUR_PX, MAX_SHADOW_LAYERS, MAX_SHADOW_OFFSET_PX, MAX_SHADOW_SPREAD_PX,
    MAX_TOKEN_VALUE_CHARS,
};
use super::token_spec::{TokenKind, UserThemeTokenSpec};

const PX_SUFFIX: &str = "px";
const PERCENT_SUFFIX: &str = "%";
const KEYWORD_NONE: &str = "none";
const KEYWORD_INSET: &str = "inset";
const BARE_ZERO: &str = "0";
const SHADOW_MIN_LENGTHS: usize = 2;
const SHADOW_MAX_LENGTHS: usize = 4;

/// 一个 token 取值的校验结果。
#[derive(Debug, Clone, PartialEq)]
pub enum ParsedValue {
    Color(ColorExpr),
    /// 长度、数值、百分比：都只留数字，单位由 token 类型决定。
    Scalar(f64),
    /// 阴影只留里面引用到的变量名（成环检查要看）。
    Shadow(Vec<String>),
}

impl ParsedValue {
    pub fn references(&self) -> Vec<String> {
        match self {
            Self::Color(expr) => {
                let mut out = Vec::new();
                expr.references(&mut out);
                out
            }
            Self::Scalar(_) => Vec::new(),
            Self::Shadow(refs) => refs.clone(),
        }
    }
}

/// 按白名单条目的类型与范围校验取值；失败返回原因（给导入报告看）。
pub fn parse_token_value(spec: &UserThemeTokenSpec, raw: &str) -> Result<ParsedValue, String> {
    let value = raw.trim();
    if value.is_empty() || value.chars().count() > MAX_TOKEN_VALUE_CHARS {
        return Err("取值为空或过长".into());
    }
    if value.chars().any(char::is_control) {
        return Err("取值含控制字符".into());
    }
    match spec.kind {
        TokenKind::Color => parse_color(value).map(ParsedValue::Color),
        TokenKind::Length => {
            let number = parse_length(value).ok_or("长度只接受带 px 的数字")?;
            check_range(spec, number).map(ParsedValue::Scalar)
        }
        TokenKind::Number => {
            let number = parse_number(value).ok_or("只接受纯数字")?;
            check_range(spec, number).map(ParsedValue::Scalar)
        }
        TokenKind::Percent => {
            let number = value
                .strip_suffix(PERCENT_SUFFIX)
                .and_then(parse_number)
                .ok_or("只接受百分比")?;
            check_range(spec, number).map(ParsedValue::Scalar)
        }
        TokenKind::Shadow => parse_shadow(value).map(ParsedValue::Shadow),
    }
}

fn check_range(spec: &UserThemeTokenSpec, number: f64) -> Result<f64, String> {
    if spec.min.is_some_and(|min| number < min) || spec.max.is_some_and(|max| number > max) {
        return Err(format!(
            "超出范围 {}～{}",
            spec.min.map_or_else(String::new, |v| v.to_string()),
            spec.max.map_or_else(String::new, |v| v.to_string())
        ));
    }
    Ok(number)
}

fn parse_length(raw: &str) -> Option<f64> {
    raw.strip_suffix(PX_SUFFIX).and_then(parse_number)
}

/// 阴影里裸 `0` 也算长度。
fn parse_shadow_length(raw: &str) -> Option<f64> {
    if raw == BARE_ZERO {
        return Some(0.0);
    }
    parse_length(raw)
}

/// 括号内的空白不切分。
fn split_words(raw: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut depth = 0i32;
    let mut start: Option<usize> = None;
    for (index, c) in raw.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if c.is_whitespace() && depth == 0 {
            if let Some(begin) = start.take() {
                words.push(&raw[begin..index]);
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    if let Some(begin) = start {
        words.push(&raw[begin..]);
    }
    words
}

fn parse_shadow(raw: &str) -> Result<Vec<String>, String> {
    if raw.eq_ignore_ascii_case(KEYWORD_NONE) {
        return Ok(Vec::new());
    }
    let layers = split_top_level(raw);
    if layers.len() > MAX_SHADOW_LAYERS {
        return Err(format!("阴影最多 {MAX_SHADOW_LAYERS} 层"));
    }
    let mut refs = Vec::new();
    for layer in layers {
        parse_shadow_layer(layer)?.references(&mut refs);
    }
    Ok(refs)
}

fn parse_shadow_layer(layer: &str) -> Result<ColorExpr, String> {
    let mut words = split_words(layer);
    if words.first() == Some(&KEYWORD_INSET) {
        words.remove(0);
    }
    let color = parse_color(words.pop().ok_or("阴影层缺颜色")?)?;
    if !(SHADOW_MIN_LENGTHS..=SHADOW_MAX_LENGTHS).contains(&words.len()) {
        return Err("阴影层要 2～4 个长度".into());
    }
    let lengths: Vec<f64> = words
        .iter()
        .map(|word| parse_shadow_length(word).ok_or("阴影长度只接受 px"))
        .collect::<Result<_, _>>()?;
    if lengths[0].abs() > MAX_SHADOW_OFFSET_PX || lengths[1].abs() > MAX_SHADOW_OFFSET_PX {
        return Err(format!("阴影偏移不超过 {MAX_SHADOW_OFFSET_PX}px"));
    }
    if lengths
        .get(2)
        .is_some_and(|blur| *blur < 0.0 || *blur > MAX_SHADOW_BLUR_PX)
    {
        return Err(format!("阴影模糊在 0～{MAX_SHADOW_BLUR_PX}px"));
    }
    if lengths
        .get(3)
        .is_some_and(|spread| spread.abs() > MAX_SHADOW_SPREAD_PX)
    {
        return Err(format!("阴影扩散不超过 {MAX_SHADOW_SPREAD_PX}px"));
    }
    Ok(color)
}

#[cfg(test)]
#[path = "value_syntax_tests.rs"]
mod tests;
