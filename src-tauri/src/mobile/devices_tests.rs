use super::*;
use crate::flavor::caps::MOBILE_DEFAULT_ON;

fn device(id: &str) -> MobileDevice {
    MobileDevice {
        device_id: id.into(),
        name: format!("phone {id}"),
        model: "iPhone16,1".into(),
        os: "iOS 18".into(),
        paired_at: 1,
        last_seen_at: 1,
    }
}

#[test]
fn ledger_is_capped() {
    let mut file = CompanionFile::default();
    for index in 0..MAX_DEVICES {
        file.add(device(&format!("d{index}"))).expect("room");
    }
    assert_eq!(file.add(device("extra")), Err(LedgerError::Full));
}

#[test]
fn rename_and_remove() {
    let mut file = CompanionFile::default();
    file.add(device("a")).unwrap();
    assert_eq!(
        file.rename("a", "  我的\u{7}手机 ").unwrap().name,
        "我的手机"
    );
    assert_eq!(file.rename("a", "\n"), Err(LedgerError::EmptyName));
    assert_eq!(file.rename("b", "x"), Err(LedgerError::Unknown));
    file.push_tokens.insert(
        "a".into(),
        PushToken::parse(&"AB".repeat(32), "sandbox").unwrap(),
    );
    file.phone_keys.insert(
        "a".into(),
        PhoneKey {
            phone_static_pub: "k".into(),
            source: PhoneKeySource::Relay,
        },
    );
    file.inbox_caps.insert("a".into());
    file.remove("a").unwrap();
    assert!(file.device("a").is_none());
    assert!(file.push_tokens.is_empty());
    assert!(file.phone_keys.is_empty());
    assert!(file.inbox_caps.is_empty());
    assert_eq!(file.remove("a"), Err(LedgerError::Unknown));
}

#[test]
fn push_token_is_validated() {
    let ok = PushToken::parse(&"Ab".repeat(32), "production").unwrap();
    assert_eq!(ok.token, "ab".repeat(32));
    assert!(PushToken::parse("xyz", "sandbox").is_none());
    assert!(PushToken::parse(&"ab".repeat(32), "dev").is_none());
}

#[test]
fn persists_and_tolerates_corruption() {
    let dir = tempfile::tempdir().unwrap();
    let path = CompanionFile::path(dir.path());
    let mut file = CompanionFile::load(&path);
    assert!(file.enabled);
    file.port = Some(4000);
    file.add(device("a")).unwrap();
    file.save(&path).unwrap();
    assert_eq!(CompanionFile::load(&path), file);

    std::fs::write(&path, b"{not json").unwrap();
    let reloaded = CompanionFile::load(&path);
    assert!(reloaded.devices.is_empty());
    assert!(reloaded.enabled);
    assert_eq!(reloaded.beta_enabled, MOBILE_DEFAULT_ON);
}

/// 总闸缺省取能力位：团队版关、Me 开（用户 12-06 定）；用户关过就按关。
#[test]
fn beta_follows_flavor_default_for_fresh_and_legacy_ledgers() {
    let dir = tempfile::tempdir().unwrap();
    let path = CompanionFile::path(dir.path());
    assert_eq!(CompanionFile::load(&path).beta_enabled, MOBILE_DEFAULT_ON);

    // 升级前的账本：没有 beta_enabled，且已配对设备、总开关开着。
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        &path,
        br#"{"port":4000,"enabled":true,"devices":[{"device_id":"a","name":"p","model":"m","os":"o","paired_at":1,"last_seen_at":1}]}"#,
    )
    .unwrap();
    let legacy = CompanionFile::load(&path);
    assert_eq!(legacy.devices.len(), 1);
    assert!(legacy.enabled);
    assert_eq!(legacy.beta_enabled, MOBILE_DEFAULT_ON);

    // 字段已落盘为 false：不被形态缺省值覆盖。
    let mut off = legacy.clone();
    off.beta_enabled = false;
    off.save(&path).unwrap();
    assert!(!CompanionFile::load(&path).beta_enabled);
}
