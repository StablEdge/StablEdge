use super::*;

use serde_json::Value;

const EXE: &str = r"C:\Program Files\StablEdge\stabledge-tui.exe";
const ICON_PATH: &str =
    r"C:\Users\u\AppData\Local\Microsoft\Windows Terminal\Fragments\StablEdge\stabledge.ico";

fn parsed(name: &str) -> Value {
    let text = fragment_json(name, Path::new(EXE), Path::new(ICON_PATH));
    serde_json::from_str(&text).expect("fragment is valid JSON")
}

#[test]
fn fragment_has_exactly_one_profile() {
    let doc = parsed("StablEdge");
    let profiles = doc["profiles"].as_array().expect("profiles list");
    assert_eq!(profiles.len(), 1);
    // 只加 profile，不带配色、不改别的 profile。
    assert!(doc.get("schemes").is_none());
    assert!(profiles[0].get("updates").is_none());
}

#[test]
fn profile_points_at_exe_icon_and_fixed_title() {
    let doc = parsed("StablEdge");
    let profile = &doc["profiles"][0];
    assert_eq!(profile["name"], "StablEdge");
    assert_eq!(profile["commandline"], format!("\"{EXE}\""));
    assert_eq!(profile["icon"], ICON_PATH);
    assert_eq!(profile["tabTitle"], "StablEdge");
    assert_eq!(profile["suppressApplicationTitle"], true);
    assert_eq!(profile["startingDirectory"], "%USERPROFILE%");
    // guid 交给 WT 按「fragment 目录名 + profile 名」生成。
    assert!(profile.get("guid").is_none());
}

#[test]
fn profile_name_follows_channel() {
    let doc = parsed("StablEdge Internal");
    assert_eq!(doc["profiles"][0]["name"], "StablEdge Internal");
    assert_eq!(doc["profiles"][0]["tabTitle"], "StablEdge Internal");
}

#[test]
fn fragment_text_is_stable_and_ends_with_newline() {
    let a = fragment_json("StablEdge", Path::new(EXE), Path::new(ICON_PATH));
    let b = fragment_json("StablEdge", Path::new(EXE), Path::new(ICON_PATH));
    assert_eq!(
        a, b,
        "same input must give byte-identical output (skip-if-unchanged)"
    );
    assert!(a.ends_with('\n'));
    assert!(!a.starts_with('\u{feff}'), "WT wants UTF-8 without BOM");
}

#[test]
fn fragment_dir_is_per_channel_under_local_app_data() {
    let dir = fragment_dir(OsStr::new("local"), "StablEdge Internal");
    let expected = Path::new("local")
        .join("Microsoft")
        .join("Windows Terminal")
        .join("Fragments")
        .join("StablEdge Internal");
    assert_eq!(dir, expected);
    assert_ne!(dir, fragment_dir(OsStr::new("local"), "StablEdge"));
}

#[test]
fn channel_defaults_to_data_dir_name() {
    // 单测里没人调 set_channel（可执行文件才调）。
    assert_eq!(channel(), crate::bridge::DATA_DIR_NAME);
}

#[test]
fn icon_is_an_ico_file() {
    // ICONDIR：reserved 0、type 1。
    assert!(ICON.len() > 6);
    assert_eq!(&ICON[..4], &[0, 0, 1, 0]);
}

#[test]
fn write_if_changed_skips_identical_content() {
    let dir = std::env::temp_dir().join(format!("stabledge-wt-profile-{}", std::process::id()));
    let path = dir.join("nested").join(FRAGMENT_FILE);
    assert!(write_if_changed(&path, b"one").expect("first write"));
    assert!(!write_if_changed(&path, b"one").expect("same content"));
    assert!(write_if_changed(&path, b"two").expect("changed content"));
    assert_eq!(std::fs::read(&path).expect("read back"), b"two");
    let _ = std::fs::remove_dir_all(&dir);
}
