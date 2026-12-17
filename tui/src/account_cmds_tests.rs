use std::sync::mpsc;

use serde_json::Value;

use super::*;
use crate::bridge::Fallback;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

#[test]
fn commands_follow_the_host_capabilities() {
    publish_available(&host(json!([FORGE_TOKEN])));
    assert_eq!(command_visible(FORGE_TOKEN_COMMAND), Some(true));
    assert_eq!(command_visible(LANG_COMMAND), Some(false));
    publish_available(&host(json!([UI_LOCALE_SET])));
    assert_eq!(command_visible(FORGE_TOKEN_COMMAND), Some(false));
    assert_eq!(command_visible(LANG_COMMAND), Some(true));
    assert_eq!(command_visible("help"), None, "别的命令不归这里管");
}

#[test]
fn locale_argument_maps_to_a_supported_tag_or_system() {
    assert_eq!(parse_locale("system"), Some(fields::LOCALE_SYSTEM));
    assert_eq!(parse_locale("SYSTEM"), Some(fields::LOCALE_SYSTEM));
    assert_eq!(parse_locale("en-us"), Some("en-US"));
    assert_eq!(parse_locale("en"), Some("en-US"));
    assert_eq!(parse_locale("zh-CN"), Some("zh-CN"));
    assert_eq!(parse_locale("xx-YY"), None);
}

#[test]
fn locale_list_ticks_the_current_one() {
    let check = "✓";
    let lines: Vec<String> = locale_lines(check)
        .iter()
        .map(|line| line.spans.iter().map(|s| s.content.as_ref()).collect())
        .collect();
    let current = crate::i18n::current_locale();
    let ticked: Vec<&String> = lines.iter().filter(|l| l.contains(check)).collect();
    assert_eq!(ticked.len(), 1, "只勾一项");
    assert!(ticked[0].ends_with(current));
    let tags = crate::i18n::supported_locales().len();
    assert_eq!(lines.len(), tags + 3, "标题、各语言、跟随系统、用法");
    assert!(lines.iter().any(|l| l.contains(fields::LOCALE_SYSTEM)));
}

#[test]
fn lang_needs_the_capability() {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    let before = app.transcript.blocks.len();
    app.lang_command("");
    assert_eq!(
        app.transcript.blocks.len(),
        before,
        "宿主没报 ui_locale.set 不列语言"
    );
    app.host = host(json!([UI_LOCALE_SET]));
    app.lang_command("");
    assert_eq!(app.transcript.blocks.len(), before + 1);
    app.lang_command("xx-YY");
    assert_eq!(
        app.transcript.blocks.len(),
        before + 1,
        "认不出的语言只闪一句，不发请求"
    );
}
