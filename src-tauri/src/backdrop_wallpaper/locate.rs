//! 找到桌面当前显示的那张壁纸（纯逻辑，各平台都能单测）。
//!
//! 环境变量与 gsettings 都经参数传入：正式调用传 `std::env::var` 与真实的 gsettings 子进程，
//! 单测传固定表。按系统明暗取图，不按应用自己的主题：桌面上显示的是跟系统走的那张。

use super::constants::{
    reason, COLOR_SCHEME_DARK, DESKTOP_SEPARATOR, ENV_CURRENT_DESKTOP, ENV_OVERRIDE,
    ENV_OVERRIDE_OFF, FILE_URI_LOCALHOST, FILE_URI_PREFIX, HEX_RADIX, KEY_COLOR_SCHEME,
    KEY_PICTURE_OPTIONS, KEY_PICTURE_URI, KEY_PICTURE_URI_DARK, PATH_ROOT, PERCENT,
    PICTURE_OPTIONS_NONE, SCHEMA_BACKGROUND, SCHEMA_INTERFACE, SLIDESHOW_EXTENSION,
    SUPPORTED_DESKTOP,
};

/// 按变量名取值。
pub type EnvReader<'a> = &'a dyn Fn(&str) -> Option<String>;
/// 按 `(schema, key)` 取 `gsettings get` 的原始输出；命令不存在 / 失败 / 超时为 `None`。
pub type GsettingsReader<'a> = &'a dyn Fn(&str, &str) -> Option<String>;

/// 找到的壁纸文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WallpaperSource {
    /// 本机绝对路径（只进日志，不回给前端）。
    pub path: String,
    /// 系统是否偏好暗色（参与 `sourceKey`，明暗切换时前端会换图）。
    pub dark: bool,
}

/// 环境变量覆盖 → GNOME 桌面判断 → gsettings 取图；失败时返回原因码。
pub fn locate(
    env: EnvReader<'_>,
    gsettings: GsettingsReader<'_>,
) -> Result<WallpaperSource, &'static str> {
    if let Some(value) = env(ENV_OVERRIDE) {
        let value = value.trim();
        if value.eq_ignore_ascii_case(ENV_OVERRIDE_OFF) {
            return Err(reason::DISABLED_BY_ENV);
        }
        if !value.is_empty() {
            return Ok(WallpaperSource {
                path: value.to_owned(),
                dark: system_prefers_dark(gsettings),
            });
        }
    }
    if !is_supported_desktop(env(ENV_CURRENT_DESKTOP).as_deref()) {
        return Err(reason::DESKTOP_UNSUPPORTED);
    }
    let options =
        gsettings(SCHEMA_BACKGROUND, KEY_PICTURE_OPTIONS).ok_or(reason::GSETTINGS_UNAVAILABLE)?;
    if parse_gsettings_string(&options) == PICTURE_OPTIONS_NONE {
        return Err(reason::PICTURE_DISABLED);
    }
    let dark = system_prefers_dark(gsettings);
    let uri = picture_uri(gsettings, dark).ok_or(reason::GSETTINGS_UNAVAILABLE)?;
    if uri.is_empty() {
        return Err(reason::PICTURE_UNSET);
    }
    let path = uri_to_path(&uri)?;
    if is_slideshow(&path) {
        return Err(reason::SLIDESHOW_UNSUPPORTED);
    }
    Ok(WallpaperSource { path, dark })
}

/// `XDG_CURRENT_DESKTOP` 冒号分隔的任一段是 GNOME（Ubuntu 为 `ubuntu:GNOME`）。
pub fn is_supported_desktop(value: Option<&str>) -> bool {
    value.is_some_and(|desktops| {
        desktops
            .split(DESKTOP_SEPARATOR)
            .any(|name| name.trim().eq_ignore_ascii_case(SUPPORTED_DESKTOP))
    })
}

/// 读不到 `color-scheme`（GNOME 42 以前没有这个键）按亮色处理。
fn system_prefers_dark(gsettings: GsettingsReader<'_>) -> bool {
    gsettings(SCHEMA_INTERFACE, KEY_COLOR_SCHEME)
        .is_some_and(|raw| parse_gsettings_string(&raw) == COLOR_SCHEME_DARK)
}

/// 暗色取 `picture-uri-dark`；它为空时桌面同样显示 `picture-uri`，跟着退回。
fn picture_uri(gsettings: GsettingsReader<'_>, dark: bool) -> Option<String> {
    if dark {
        let dark_uri = gsettings(SCHEMA_BACKGROUND, picture_key(true))
            .map(|raw| parse_gsettings_string(&raw))
            .unwrap_or_default();
        if !dark_uri.is_empty() {
            return Some(dark_uri);
        }
    }
    gsettings(SCHEMA_BACKGROUND, picture_key(false)).map(|raw| parse_gsettings_string(&raw))
}

pub fn picture_key(dark: bool) -> &'static str {
    if dark {
        KEY_PICTURE_URI_DARK
    } else {
        KEY_PICTURE_URI
    }
}

/// `gsettings get` 打印的是 GVariant 文本：字符串带单引号（内容含单引号时改用双引号），
/// 反斜杠转义。没有引号的（枚举以外的类型）原样去空白返回。
pub fn parse_gsettings_string(raw: &str) -> String {
    let text = raw.trim();
    let quote = match text.chars().next() {
        Some(first @ ('\'' | '"')) if text.len() >= 2 && text.ends_with(first) => first,
        _ => return text.to_owned(),
    };
    let inner = &text[quote.len_utf8()..text.len() - quote.len_utf8()];
    let mut out = String::with_capacity(inner.len());
    let mut escaped = inner.chars();
    while let Some(c) = escaped.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match escaped.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    out
}

/// `file:///a/b%20c.png` → `/a/b c.png`；也接受 `file://localhost/...` 与直接写的绝对路径。
/// 其他 scheme（`resource://` 等）与远程主机不支持。
pub fn uri_to_path(uri: &str) -> Result<String, &'static str> {
    let encoded = if let Some(rest) = strip_prefix_ignore_case(uri, FILE_URI_PREFIX) {
        let rest = strip_prefix_ignore_case(rest, FILE_URI_LOCALHOST).unwrap_or(rest);
        if !rest.starts_with(PATH_ROOT) {
            return Err(reason::URI_UNSUPPORTED);
        }
        rest
    } else if uri.starts_with(PATH_ROOT) {
        uri
    } else {
        return Err(reason::URI_UNSUPPORTED);
    };
    percent_decode(encoded).ok_or(reason::URI_INVALID)
}

fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &text[prefix.len()..])
}

/// `%XX` 解码；残缺的转义或解出来不是 UTF-8 时返回 `None`。
pub fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != PERCENT {
            out.push(bytes[index]);
            index += 1;
            continue;
        }
        // from_str_radix 认前导 `+`，先确认两位都是十六进制数字。
        let hex = text.get(index + 1..index + 3)?;
        if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        out.push(u8::from_str_radix(hex, HEX_RADIX).ok()?);
        index += 3;
    }
    String::from_utf8(out).ok()
}

fn is_slideshow(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(SLIDESHOW_EXTENSION))
}
