use std::path::{Path, PathBuf};

use super::*;

const DIR: &str = r"D:\me-test\StablEdge Me";

fn exe_in(dir: &str) -> PathBuf {
    Path::new(dir).join(GUI_HOST_NAME)
}

fn values(app_dir: Option<&str>, install_location: Option<&str>) -> Values {
    Values {
        app_dir: app_dir.map(str::to_owned),
        install_location: install_location.map(str::to_owned),
        main_binary: Some(GUI_HOST_NAME.to_owned()),
        version: Some("0.4.7".to_owned()),
    }
}

#[test]
fn keys_come_from_the_flavor() {
    assert_eq!(vendor(), APP_IDENTIFIER.split('.').nth(1).unwrap());
    assert_eq!(app_key(), format!(r"Software\{}\{DATA_DIR_NAME}", vendor()));
    assert!(uninstall_key().ends_with(&format!(r"\Uninstall\{DATA_DIR_NAME}")));
    if cfg!(feature = "me") {
        assert_eq!(app_key(), r"Software\stabledge\StablEdge Me");
    }
}

#[test]
fn quotes_and_spaces_are_dropped() {
    assert_eq!(unquote(r#""D:\me-test\StablEdge Me""#), DIR);
    assert_eq!(unquote(&format!("  {DIR} ")), DIR);
    assert_eq!(unquote(r#""""#), "");
    assert_eq!(unquote(r#""half"#), r#""half"#);
}

#[test]
fn the_app_key_wins_and_the_uninstall_entry_is_the_fallback() {
    let both = values(Some(DIR), Some(r#""E:\old""#));
    assert_eq!(pick(&both, |_| true).unwrap().exe, exe_in(DIR));
    let quoted = values(None, Some(r#""D:\me-test\StablEdge Me""#));
    let found = pick(&quoted, |path| path == exe_in(DIR)).unwrap();
    assert_eq!(found.exe, exe_in(DIR));
    assert_eq!(found.version.as_deref(), Some("0.4.7"));
    let stale = values(Some(r"E:\gone"), Some(DIR));
    assert_eq!(
        pick(&stale, |path| path == exe_in(DIR)).unwrap().exe,
        exe_in(DIR)
    );
}

#[test]
fn nothing_found_when_the_exe_is_missing_or_another_product() {
    assert_eq!(pick(&values(Some(DIR), None), |_| false), None);
    assert_eq!(pick(&Values::default(), |_| true), None);
    let other = Values {
        main_binary: Some("agent-desktop-other.exe".to_owned()),
        ..values(Some(DIR), None)
    };
    assert_eq!(pick(&other, |_| true), None);
    let upper = Values {
        main_binary: Some(GUI_HOST_NAME.to_ascii_uppercase()),
        version: Some("  ".to_owned()),
        ..values(Some(DIR), None)
    };
    let found = pick(&upper, |_| true).unwrap();
    assert_eq!(found.version, None);
}

#[test]
fn a_named_host_wins_over_the_installed_app() {
    let installed = || Some(exe_in(DIR));
    let named = host_env_with(Some(PathBuf::from("mine.exe")), installed);
    assert_eq!(named, Some(PathBuf::from("mine.exe")));
    assert_eq!(host_env_with(None, installed), Some(exe_in(DIR)));
    assert_eq!(
        host_env_with(Some(PathBuf::new()), installed),
        Some(exe_in(DIR))
    );
    assert_eq!(host_env_with(None, || None), None);
}

#[test]
fn only_me_on_windows_looks() {
    if !(cfg!(feature = "me") && cfg!(windows)) {
        assert_eq!(find(), None);
    }
}
