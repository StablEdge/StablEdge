use super::*;

#[test]
fn own_product_dir_is_not_protected_as_other() {
    assert!(!OTHER_PRODUCT_DIRS.contains(&PRODUCT_DIR));
    // 团队版与 domode 一致不加硬保护；Me 保护团队版与内部版两处。
    assert_eq!(
        OTHER_PRODUCT_DIRS.len(),
        if cfg!(feature = "me") { 2 } else { 0 }
    );
}

#[test]
fn oauth_callback_uses_own_scheme() {
    assert!(PLUGIN_OAUTH_CALLBACK_URI.starts_with(&format!("{DEEP_LINK_SCHEME}://")));
}

#[test]
fn private_entries_cover_own_flavor() {
    assert!(ALL_PROJECT_PRIVATE_ENTRIES.contains(&WORKSPACE_MARKER_FILE));
    assert!(ALL_PROJECT_PRIVATE_ENTRIES.contains(&PROJECT_DATA_DIR));
}

#[test]
fn bin_stems_follow_flavor() {
    assert_eq!(cfg!(feature = "me"), SIDECAR_BIN_STEM.ends_with("-me"));
    assert_eq!(cfg!(feature = "me"), CONNECTOR_BIN_STEM.ends_with("-me"));
}

#[test]
fn caps_are_exclusive_between_gateway_and_local_core() {
    assert_ne!(caps::DAB_GATEWAY, caps::LOCAL_MODEL_CORE);
    assert_eq!(caps::LOCAL_MODEL_CORE, caps::LOCAL_USAGE_LEDGER);
    const { assert!(caps::MOBILE_RELAY) };
}

#[test]
fn only_me_enables_pc_control_on_first_install() {
    let expected: &[&str] = if cfg!(feature = "me") {
        &["com.stabledge.pc-control"]
    } else {
        &[]
    };
    assert_eq!(BUILTIN_PLUGINS_ENABLED_ON_INSTALL, expected);
}

#[cfg(not(feature = "me"))]
#[test]
fn team_tier_matches_domode() {
    assert_eq!(FLAVOR_NAME, "release");
    assert_eq!(APP_IDENTIFIER, "com.agent-desktop.app");
    assert_eq!(PRODUCT_DIR, "StablEdge");
    assert_eq!(KEYRING_SERVICE, "stabedge");
    const { assert!(caps::ACCOUNT_LOGIN && caps::UB_SERVICES && caps::TUI_BRIDGE) };
    assert!(!caps::MOBILE_DEFAULT_ON && MOBILE_LABEL.is_none());
}

#[cfg(feature = "me")]
#[test]
fn me_tier_is_separate_from_team() {
    assert_eq!(FLAVOR_NAME, "me");
    assert_eq!(APP_IDENTIFIER, "com.stabledge.me");
    assert_eq!(PRODUCT_DIR, "StablEdge Me");
    assert_eq!(KEYRING_SERVICE, "stabledge-me");
    const { assert!(!caps::ACCOUNT_LOGIN && !caps::UB_SERVICES && !caps::MOBILE_DIRECT_APNS) };
    const { assert!(caps::MOBILE_DEFAULT_ON) };
    assert_eq!(MOBILE_LABEL, Some("StablEdge Me"));
    assert_eq!(
        crate::mobile::relay::constants::DEFAULT_RELAY_URL,
        "https://relay.stabledge.com"
    );
}
