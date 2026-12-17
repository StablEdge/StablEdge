//! 定位、摘要与缓存的单元测试（纯函数，各平台都跑）。

use std::collections::HashMap;

use super::cache::{source_key, WallpaperCache};
use super::constants::reason;
use super::locate::{
    is_supported_desktop, locate, parse_gsettings_string, percent_decode, picture_key, uri_to_path,
    WallpaperSource,
};
use super::types::{BackdropWallpaper, BackdropWallpaperStatus};

const LIGHT_URI: &str = "'file:///usr/share/backgrounds/warty-final-ubuntu.png'";
const DARK_URI: &str = "'file:///usr/share/backgrounds/ubuntu-dark.png'";

/// 一台正常的 Ubuntu GNOME：亮色、两张壁纸都设了、按「缩放」铺。
fn ubuntu_settings() -> HashMap<(&'static str, &'static str), String> {
    HashMap::from([
        (
            ("org.gnome.desktop.interface", "color-scheme"),
            "'default'".to_owned(),
        ),
        (
            ("org.gnome.desktop.background", "picture-options"),
            "'zoom'".to_owned(),
        ),
        (
            ("org.gnome.desktop.background", "picture-uri"),
            LIGHT_URI.to_owned(),
        ),
        (
            ("org.gnome.desktop.background", "picture-uri-dark"),
            DARK_URI.to_owned(),
        ),
    ])
}

fn ubuntu_env() -> HashMap<&'static str, String> {
    HashMap::from([("XDG_CURRENT_DESKTOP", "ubuntu:GNOME".to_owned())])
}

fn run(
    env: &HashMap<&'static str, String>,
    settings: &HashMap<(&'static str, &'static str), String>,
) -> Result<WallpaperSource, &'static str> {
    let read_env = |name: &str| env.get(name).cloned();
    let read_settings = |schema: &str, key: &str| {
        settings
            .iter()
            .find(|((s, k), _)| *s == schema && *k == key)
            .map(|(_, value)| value.clone())
    };
    locate(&read_env, &read_settings)
}

#[test]
fn parses_gsettings_strings() {
    assert_eq!(
        parse_gsettings_string("'file:///usr/share/backgrounds/x.png'\n"),
        "file:///usr/share/backgrounds/x.png"
    );
    assert_eq!(parse_gsettings_string("'prefer-dark'"), "prefer-dark");
    assert_eq!(parse_gsettings_string("''"), "");
    // 内容带单引号时 GVariant 改用双引号；反斜杠转义按字面还原。
    assert_eq!(
        parse_gsettings_string("\"/home/u/it's.png\""),
        "/home/u/it's.png"
    );
    assert_eq!(parse_gsettings_string(r"'a\'b\\c'"), r"a'b\c");
    assert_eq!(parse_gsettings_string("  zoom  "), "zoom");
    assert_eq!(parse_gsettings_string("'"), "'");
}

#[test]
fn percent_decodes_paths() {
    assert_eq!(
        percent_decode("/a/b%20c.png").as_deref(),
        Some("/a/b c.png")
    );
    assert_eq!(
        percent_decode("/%E5%A3%81%E7%BA%B8.jpg").as_deref(),
        Some("/壁纸.jpg")
    );
    assert_eq!(percent_decode("/plain.png").as_deref(), Some("/plain.png"));
    assert_eq!(percent_decode("/bad%2").as_deref(), None);
    assert_eq!(percent_decode("/bad%zz").as_deref(), None);
    assert_eq!(percent_decode("/bad%+f").as_deref(), None);
    // 解出来不是 UTF-8。
    assert_eq!(percent_decode("/%FF.png").as_deref(), None);
}

#[test]
fn converts_file_uris_to_paths() {
    assert_eq!(
        uri_to_path("file:///usr/share/backgrounds/a%20b.png"),
        Ok("/usr/share/backgrounds/a b.png".to_owned())
    );
    assert_eq!(uri_to_path("FILE:///x.png"), Ok("/x.png".to_owned()));
    assert_eq!(
        uri_to_path("file://localhost/x.png"),
        Ok("/x.png".to_owned())
    );
    assert_eq!(
        uri_to_path("/already/a/path.png"),
        Ok("/already/a/path.png".to_owned())
    );
    assert_eq!(
        uri_to_path("file://server/x.png"),
        Err(reason::URI_UNSUPPORTED)
    );
    assert_eq!(
        uri_to_path("resource:///org/gnome/x.png"),
        Err(reason::URI_UNSUPPORTED)
    );
    assert_eq!(uri_to_path("file:///bad%2.png"), Err(reason::URI_INVALID));
}

#[test]
fn recognises_gnome_desktops_only() {
    assert!(is_supported_desktop(Some("GNOME")));
    assert!(is_supported_desktop(Some("ubuntu:GNOME")));
    assert!(is_supported_desktop(Some("pop:gnome")));
    assert!(!is_supported_desktop(Some("KDE")));
    assert!(!is_supported_desktop(Some("GNOME-Flashback-ish")));
    assert!(!is_supported_desktop(Some("")));
    assert!(!is_supported_desktop(None));
}

#[test]
fn picks_picture_by_system_color_scheme() {
    assert_eq!(picture_key(false), "picture-uri");
    assert_eq!(picture_key(true), "picture-uri-dark");

    let light = run(&ubuntu_env(), &ubuntu_settings()).expect("light");
    assert_eq!(light.path, "/usr/share/backgrounds/warty-final-ubuntu.png");
    assert!(!light.dark);

    let mut settings = ubuntu_settings();
    settings.insert(
        ("org.gnome.desktop.interface", "color-scheme"),
        "'prefer-dark'".to_owned(),
    );
    let dark = run(&ubuntu_env(), &settings).expect("dark");
    assert_eq!(dark.path, "/usr/share/backgrounds/ubuntu-dark.png");
    assert!(dark.dark);

    // 暗色壁纸没设时桌面显示的是亮色那张。
    settings.insert(
        ("org.gnome.desktop.background", "picture-uri-dark"),
        "''".to_owned(),
    );
    let fallback = run(&ubuntu_env(), &settings).expect("fallback");
    assert_eq!(
        fallback.path,
        "/usr/share/backgrounds/warty-final-ubuntu.png"
    );
    assert!(fallback.dark);
}

#[test]
fn missing_color_scheme_key_means_light() {
    let mut settings = ubuntu_settings();
    settings.remove(&("org.gnome.desktop.interface", "color-scheme"));
    let source = run(&ubuntu_env(), &settings).expect("source");
    assert!(!source.dark);
}

#[test]
fn refuses_non_gnome_and_broken_settings() {
    let kde = HashMap::from([("XDG_CURRENT_DESKTOP", "KDE".to_owned())]);
    assert_eq!(
        run(&kde, &ubuntu_settings()),
        Err(reason::DESKTOP_UNSUPPORTED)
    );
    assert_eq!(
        run(&HashMap::new(), &ubuntu_settings()),
        Err(reason::DESKTOP_UNSUPPORTED)
    );
    assert_eq!(
        run(&ubuntu_env(), &HashMap::new()),
        Err(reason::GSETTINGS_UNAVAILABLE)
    );

    let mut settings = ubuntu_settings();
    settings.insert(
        ("org.gnome.desktop.background", "picture-options"),
        "'none'".to_owned(),
    );
    assert_eq!(run(&ubuntu_env(), &settings), Err(reason::PICTURE_DISABLED));

    let mut settings = ubuntu_settings();
    settings.insert(
        ("org.gnome.desktop.background", "picture-uri"),
        "''".to_owned(),
    );
    assert_eq!(run(&ubuntu_env(), &settings), Err(reason::PICTURE_UNSET));

    let mut settings = ubuntu_settings();
    settings.insert(
        ("org.gnome.desktop.background", "picture-uri"),
        "'file:///usr/share/backgrounds/f39/default/f39.xml'".to_owned(),
    );
    assert_eq!(
        run(&ubuntu_env(), &settings),
        Err(reason::SLIDESHOW_UNSUPPORTED)
    );
}

#[test]
fn env_override_turns_off_or_points_at_a_file() {
    let mut env = ubuntu_env();
    env.insert("STABLEDGE_BACKDROP_WALLPAPER", "OFF".to_owned());
    assert_eq!(run(&env, &ubuntu_settings()), Err(reason::DISABLED_BY_ENV));

    // 指定文件时不看桌面类型，gsettings 读不到也照用。
    let mut env = HashMap::from([("XDG_CURRENT_DESKTOP", "KDE".to_owned())]);
    env.insert(
        "STABLEDGE_BACKDROP_WALLPAPER",
        " /tmp/test-wallpaper.png ".to_owned(),
    );
    let source = run(&env, &HashMap::new()).expect("override");
    assert_eq!(source.path, "/tmp/test-wallpaper.png");
    assert!(!source.dark);

    // 空值当作没设。
    let mut env = ubuntu_env();
    env.insert("STABLEDGE_BACKDROP_WALLPAPER", "  ".to_owned());
    let source = run(&env, &ubuntu_settings()).expect("empty override");
    assert_eq!(source.path, "/usr/share/backgrounds/warty-final-ubuntu.png");
}

#[test]
fn source_key_changes_with_every_input_and_hides_the_path() {
    let base = source_key("/usr/share/backgrounds/a.png", 1_700_000_000, 4096, false);
    assert_eq!(base.len(), 32);
    assert!(base.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!base.contains("backgrounds"));
    assert_eq!(
        base,
        source_key("/usr/share/backgrounds/a.png", 1_700_000_000, 4096, false)
    );
    for other in [
        source_key("/usr/share/backgrounds/b.png", 1_700_000_000, 4096, false),
        source_key("/usr/share/backgrounds/a.png", 1_700_000_001, 4096, false),
        source_key("/usr/share/backgrounds/a.png", 1_700_000_000, 4097, false),
        source_key("/usr/share/backgrounds/a.png", 1_700_000_000, 4096, true),
    ] {
        assert_ne!(base, other);
    }
}

#[test]
fn cache_keeps_the_latest_two_keys() {
    let mut cache = WallpaperCache::new();
    let ready = |n: &str| BackdropWallpaper::ready(format!("data:image/jpeg;base64,{n}"), n.into());
    cache.put("a".into(), ready("a"));
    cache.put("b".into(), ready("b"));
    assert_eq!(cache.get("a"), Some(ready("a")));
    cache.put("c".into(), ready("c"));
    assert_eq!(cache.get("a"), None);
    assert_eq!(cache.get("b"), Some(ready("b")));
    assert_eq!(cache.get("c"), Some(ready("c")));
    // 同一个 key 重放只留一份。
    cache.put(
        "c".into(),
        BackdropWallpaper::unavailable(reason::DECODE_FAILED),
    );
    assert_eq!(cache.get("b"), Some(ready("b")));
    assert_eq!(
        cache.get("c").map(|w| w.status),
        Some(BackdropWallpaperStatus::Unavailable)
    );
}

#[test]
fn serializes_in_camel_case_without_the_path() {
    let ready = BackdropWallpaper::ready("data:image/jpeg;base64,AAAA".into(), "k".into());
    let json = serde_json::to_value(&ready).expect("json");
    assert_eq!(
        json,
        serde_json::json!({
            "status": "ready",
            "reason": "ok",
            "dataUrl": "data:image/jpeg;base64,AAAA",
            "sourceKey": "k",
        })
    );
    let unavailable =
        serde_json::to_value(BackdropWallpaper::unavailable(reason::FILE_MISSING)).expect("json");
    assert_eq!(unavailable["status"], "unavailable");
    assert_eq!(unavailable["reason"], "file_missing");
    assert!(unavailable["dataUrl"].is_null());
    assert!(unavailable["sourceKey"].is_null());
}
