//! manifest 解析与字段校验（方案 3.2、3.4、3.5 第 2 条）。先按 `Value` 查 `format` 和
//! `schemaVersion`（版本太新要提示更新，而不是报「未知字段」），再整份查外链，最后按
//! `deny_unknown_fields` 的结构体反序列化并逐字段校验。

use super::codes;
use super::color_syntax::parse_color;
use super::constants::{
    LOGIN_VEIL_MAX, LOGIN_VEIL_MIN, MAX_LOCALES, MAX_LOCALE_TAG_CHARS, MAX_TEXT_CHARS,
    REGION_BLUR_MAX, REGION_FITS, REGION_FOCUS_MAX, REGION_OPACITY_MAX, REGION_OPACITY_MIN,
    REGION_VEIL_FLOORS, REGION_VEIL_FLOORS_WITH_PANEL, REGION_VEIL_MAX, THEME_FORMAT,
    THEME_SCHEMA_VERSION, TYPE_OFFSET_MAX, TYPE_OFFSET_MIN, TYPE_SCALE_STEPS,
};
use super::error::{ThemeError, ThemeResult};
use super::manifest::{LocalizedText, Region, ThemeManifest};
use super::report::ThemeIssue;
use super::tokens::has_assistant_panel;
use serde_json::Value;

const KEY_FORMAT: &str = "format";
const KEY_SCHEMA_VERSION: &str = "schemaVersion";
/// 任何字符串值里出现这些片段整包拒（小写比较）。
const FORBIDDEN_LINK_PARTS: &[&str] = &[
    "http:",
    "https:",
    "file:",
    "data:",
    "javascript:",
    "blob:",
    "//",
];
const MAX_ICON_KEY_CHARS: usize = 64;
const NEWLINE: char = '\n';

/// 解析出结构体；格式、版本、外链、未知字段不对直接返回错误（后面的字段校验没有意义）。
pub fn parse_manifest(bytes: &[u8]) -> ThemeResult<ThemeManifest> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| ThemeError::new(codes::MANIFEST_INVALID, "manifest.json 不是合法 JSON"))?;
    let object = value
        .as_object()
        .ok_or_else(|| ThemeError::new(codes::MANIFEST_INVALID, "manifest.json 必须是对象"))?;
    if object.get(KEY_FORMAT).and_then(Value::as_str) != Some(THEME_FORMAT) {
        return Err(ThemeError::new(
            codes::MANIFEST_INVALID,
            "不是 StablEdge 主题包",
        ));
    }
    let schema = object
        .get(KEY_SCHEMA_VERSION)
        .and_then(Value::as_u64)
        .filter(|version| *version >= 1)
        .ok_or_else(|| ThemeError::new(codes::MANIFEST_INVALID, "schemaVersion 必须是正整数"))?;
    if schema > u64::from(THEME_SCHEMA_VERSION) {
        return Err(ThemeError::new(
            codes::SCHEMA_TOO_NEW,
            "这个主题需要更新版本的 StablEdge",
        ));
    }
    if let Some(found) = find_external_link(&value) {
        return Err(ThemeError::new(
            codes::EXTERNAL_LINK,
            format!("manifest 里不允许外链或内联资源：{found}"),
        ));
    }
    serde_json::from_value(value).map_err(|error| {
        ThemeError::new(
            codes::MANIFEST_INVALID,
            format!("manifest 字段不合法：{error}"),
        )
    })
}

/// 键和值都查：tokens 的键、icons 的键同样是作者写的字符串。
fn find_external_link(value: &Value) -> Option<String> {
    let hit = |text: &str| {
        let lower = text.to_ascii_lowercase();
        FORBIDDEN_LINK_PARTS
            .iter()
            .any(|part| lower.contains(part))
            .then(|| text.chars().take(MAX_TEXT_CHARS).collect::<String>())
    };
    match value {
        Value::String(text) => hit(text),
        Value::Array(items) => items.iter().find_map(find_external_link),
        Value::Object(map) => map
            .iter()
            .find_map(|(key, item)| hit(key).or_else(|| find_external_link(item))),
        _ => None,
    }
}

fn text_issue(field: &str, message: &str) -> ThemeIssue {
    ThemeIssue::new(codes::TEXT_INVALID, message, Some(field.to_string()))
}

/// 纯文本：≤ 200 字，除换行外不许控制字符。
fn check_text(text: &str, field: &str, errors: &mut Vec<ThemeIssue>) {
    if text.chars().count() > MAX_TEXT_CHARS {
        errors.push(text_issue(field, "文字超过 200 字"));
    }
    if text.chars().any(|c| c.is_control() && c != NEWLINE) {
        errors.push(text_issue(field, "文字里有控制字符"));
    }
}

fn check_localized(map: &LocalizedText, field: &str, required: bool, errors: &mut Vec<ThemeIssue>) {
    if required && map.values().all(|text| text.trim().is_empty()) {
        errors.push(text_issue(field, "至少要有一种语言的名字"));
    }
    if map.len() > MAX_LOCALES {
        errors.push(text_issue(field, "语言太多"));
    }
    for (locale, text) in map {
        let valid_tag = !locale.is_empty()
            && locale.len() <= MAX_LOCALE_TAG_CHARS
            && locale
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-');
        if !valid_tag {
            errors.push(text_issue(field, "语言代码不合法"));
        }
        check_text(text, &format!("{field}.{locale}"), errors);
    }
}

/// 版本号：点分数字（允许 4 段，如 0.4.5.1）。
pub fn parse_app_version(raw: &str) -> Option<Vec<u64>> {
    let parts: Option<Vec<u64>> = raw
        .trim()
        .split('.')
        .map(|part| part.parse().ok())
        .collect();
    parts.filter(|parts| !parts.is_empty())
}

fn version_greater(left: &[u64], right: &[u64]) -> bool {
    let len = left.len().max(right.len());
    let at = |parts: &[u64], index: usize| parts.get(index).copied().unwrap_or(0);
    for index in 0..len {
        match at(left, index).cmp(&at(right, index)) {
            std::cmp::Ordering::Greater => return true,
            std::cmp::Ordering::Less => return false,
            std::cmp::Ordering::Equal => {}
        }
    }
    false
}

fn issue(code: &str, message: impl Into<String>, field: &str) -> ThemeIssue {
    ThemeIssue::new(code, message, Some(field.to_string()))
}

/// 文字、版本、字号、区块、登录页、启动动画、图标键。token 与布局另有模块。
pub fn check_fields(manifest: &ThemeManifest, app_version: &str, errors: &mut Vec<ThemeIssue>) {
    check_localized(&manifest.name, "name", true, errors);
    check_localized(&manifest.description, "description", false, errors);
    for (field, value) in [
        ("author", &manifest.author),
        ("version", &manifest.version),
        ("id", &manifest.id),
    ] {
        if let Some(text) = value {
            check_text(text, field, errors);
        }
    }
    if let Some(min) = &manifest.min_app_version {
        match (parse_app_version(min), parse_app_version(app_version)) {
            (Some(required), Some(current)) if version_greater(&required, &current) => {
                errors.push(issue(
                    codes::APP_TOO_OLD,
                    "这个主题需要更新版本的 StablEdge",
                    "minAppVersion",
                ))
            }
            (None, _) => errors.push(issue(
                codes::MANIFEST_INVALID,
                "版本号不合法",
                "minAppVersion",
            )),
            _ => {}
        }
    }
    if let Some(typography) = &manifest.typography {
        for (step, offset) in &typography.offset {
            if !TYPE_SCALE_STEPS.contains(&step.as_str()) {
                errors.push(issue(
                    codes::MANIFEST_INVALID,
                    "不认识的字号档",
                    "typography.offset",
                ));
            } else if !(TYPE_OFFSET_MIN..=TYPE_OFFSET_MAX).contains(offset) {
                errors.push(issue(
                    codes::MANIFEST_INVALID,
                    "字号偏移要在 -2～+4",
                    "typography.offset",
                ));
            }
        }
    }
    let panel = has_assistant_panel(&manifest.tokens);
    for (name, region) in &manifest.regions {
        check_region(name, region, panel, errors);
    }
    check_login_and_splash(manifest, errors);
    if let Some(icons) = &manifest.icons {
        let valid_key = |key: &String| {
            !key.is_empty()
                && key.len() <= MAX_ICON_KEY_CHARS
                && key
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        };
        if !icons
            .by_name
            .keys()
            .chain(icons.by_slot.keys())
            .all(valid_key)
        {
            errors.push(issue(
                codes::MANIFEST_INVALID,
                "图标名或图标位不合法",
                "icons",
            ));
        }
    }
}

fn range_ok(value: Option<f64>, min: f64, max: f64) -> bool {
    value.is_none_or(|value| value.is_finite() && (min..=max).contains(&value))
}

fn veil_floor(floors: &[(&str, f64)], name: &str) -> Option<f64> {
    let found = floors.iter().find(|(region, _)| *region == name);
    found.map(|(_, floor)| *floor)
}

fn check_region(name: &str, region: &Region, panel: bool, errors: &mut Vec<ThemeIssue>) {
    let field = format!("regions.{name}");
    let Some(base_floor) = veil_floor(REGION_VEIL_FLOORS, name) else {
        errors.push(issue(codes::MANIFEST_INVALID, "不认识的区块", &field));
        return;
    };
    let panel_floors = panel.then_some(REGION_VEIL_FLOORS_WITH_PANEL);
    let panel_floor = panel_floors.and_then(|floors| veil_floor(floors, name));
    let floor = panel_floor.unwrap_or(base_floor);
    let valid = range_ok(region.opacity, REGION_OPACITY_MIN, REGION_OPACITY_MAX)
        && range_ok(region.blur, 0.0, REGION_BLUR_MAX)
        && range_ok(region.veil, floor, REGION_VEIL_MAX)
        && range_ok(region.focus_x, 0.0, REGION_FOCUS_MAX)
        && range_ok(region.focus_y, 0.0, REGION_FOCUS_MAX)
        && region
            .fit
            .as_deref()
            .is_none_or(|fit| REGION_FITS.contains(&fit));
    if !valid {
        errors.push(issue(
            codes::MANIFEST_INVALID,
            "区块背景参数超出范围",
            &field,
        ));
    }
}

fn check_login_and_splash(manifest: &ThemeManifest, errors: &mut Vec<ThemeIssue>) {
    if let Some(background) = manifest.login.as_ref().and_then(|l| l.background.as_ref()) {
        if !range_ok(background.veil, LOGIN_VEIL_MIN, LOGIN_VEIL_MAX) {
            errors.push(issue(
                codes::MANIFEST_INVALID,
                "登录页遮罩不能低于 0.3",
                "login.background.veil",
            ));
        }
    }
    if let Some(background) = manifest.splash.as_ref().and_then(|s| s.background.as_ref()) {
        for (field, value) in [
            ("splash.background.light", &background.light),
            ("splash.background.dark", &background.dark),
        ] {
            let invalid = value.as_deref().is_some_and(|raw| match parse_color(raw) {
                Ok(expr) => {
                    let mut refs = Vec::new();
                    expr.references(&mut refs);
                    !refs.is_empty()
                }
                Err(_) => true,
            });
            if invalid {
                errors.push(issue(
                    codes::TOKEN_VALUE_INVALID,
                    "启动动画底色只收字面颜色",
                    field,
                ));
            }
        }
    }
}

#[cfg(test)]
#[path = "manifest_check_tests.rs"]
mod tests;
