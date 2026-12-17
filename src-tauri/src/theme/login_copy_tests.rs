//! 设备级登录页副本：精简自包含、跟随当前主题只认同一账号、来源的线上格式。

use super::active::{self, ApplyLayout};
use super::codes;
use super::constants::{LOGIN_THEME_DIR, MAX_ASSET_READ_BYTES};
use super::login_copy::{self, LoginThemeMode, LoginThemeSource};
use super::store;
use super::store_tests::library;
use std::path::Path;

fn sibling_names(login_root: &Path) -> Vec<String> {
    std::fs::read_dir(login_root.parent().unwrap())
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect()
}

#[test]
fn login_copy_is_reduced_and_self_contained() {
    let lib = library();
    let theme = lib.add();
    let login_root = lib.login_root();
    let key = login_copy::account_key(&lib.root);
    let state = login_copy::set(
        &login_root,
        &lib.root,
        LoginThemeSource::Theme {
            theme_id: theme.clone(),
        },
        &key,
    )
    .unwrap();
    assert_eq!(state.theme_id.as_deref(), Some(theme.as_str()));
    assert_eq!(
        sibling_names(&login_root),
        vec![LOGIN_THEME_DIR.to_string()]
    );

    let payload = login_copy::get(&login_root).unwrap().unwrap();
    assert_eq!(payload.theme_id, theme);
    assert!(payload.manifest.layout.is_none());
    assert!(payload.manifest.regions.is_empty());
    assert!(payload.manifest.icons.is_none());
    assert!(payload.manifest.preview.is_none());
    assert!(payload.manifest.tokens.light.contains_key("--fg"));
    assert!(!payload.assets.is_empty());
    for asset in &payload.assets {
        let bytes =
            login_copy::read_asset(&login_root, &asset.hash, 0, MAX_ASSET_READ_BYTES).unwrap();
        assert_eq!(bytes.len() as u64, asset.bytes);
    }

    // 副本不引用账号目录：删掉主题后仍可读。
    store::delete(&lib.root, &theme).unwrap();
    let first = login_copy::get(&login_root).unwrap().unwrap().assets[0].clone();
    assert!(login_copy::read_asset(&login_root, &first.hash, 0, 1).is_ok());

    login_copy::reset(&login_root).unwrap();
    assert!(login_copy::get(&login_root).unwrap().is_none());
    assert_eq!(
        login_copy::read_asset(&login_root, &first.hash, 0, 1)
            .unwrap_err()
            .code,
        codes::NOT_FOUND
    );
    login_copy::reset(&login_root).unwrap();
}

#[test]
fn follow_active_refreshes_only_for_the_same_account() {
    let lib = library();
    let (first, second) = (lib.add(), lib.add());
    let login_root = lib.login_root();
    let key = login_copy::account_key(&lib.root);
    let follow = LoginThemeSource::Mode(LoginThemeMode::FollowActive);
    let state = login_copy::set(&login_root, &lib.root, follow, &key).unwrap();
    assert_eq!(state.theme_id, None);
    assert!(login_copy::get(&login_root).unwrap().is_none());

    active::apply(&lib.root, &first, ApplyLayout::default()).unwrap();
    login_copy::refresh_follow(&login_root, &lib.root, &key).unwrap();
    assert_eq!(
        login_copy::get(&login_root).unwrap().unwrap().theme_id,
        first
    );

    active::apply(&lib.root, &second, ApplyLayout::default()).unwrap();
    login_copy::refresh_follow(&login_root, &lib.root, "another-account").unwrap();
    assert_eq!(
        login_copy::get(&login_root).unwrap().unwrap().theme_id,
        first
    );

    let official = LoginThemeSource::Mode(LoginThemeMode::Official);
    let state = login_copy::set(&login_root, &lib.root, official, &key).unwrap();
    assert_eq!(state.theme_id, None);
    assert!(!login_root.exists());
    login_copy::refresh_follow(&login_root, &lib.root, &key).unwrap();
    assert!(!login_root.exists());
}

#[test]
fn login_source_uses_the_documented_wire_shape() {
    let parse = |text: &str| serde_json::from_str::<LoginThemeSource>(text).unwrap();
    assert_eq!(
        parse("\"official\""),
        LoginThemeSource::Mode(LoginThemeMode::Official)
    );
    assert_eq!(
        parse("\"followActive\""),
        LoginThemeSource::Mode(LoginThemeMode::FollowActive)
    );
    assert_eq!(
        parse(r#"{"themeId":"t0123456789abcdef"}"#),
        LoginThemeSource::Theme {
            theme_id: "t0123456789abcdef".into()
        }
    );
}
