use std::cell::RefCell;

use super::*;

/// 正式版服务名（domode `storage::data_root::KEYRING_SERVICE`）。用字面量而不引用常量：
/// 内部版构建里那个常量是 `stabedge-internal`，用例要在两种构建下都表达「两个形态互不误删」。
const RELEASE_SERVICE: &str = "stabedge";
/// 内部版服务名（internal 分支 `flavor::KEYRING_SERVICE`）。
const INTERNAL_SERVICE: &str = "stabedge-internal";
/// e2e 服务名（`storage::data_root::E2E_KEYRING_SERVICE`）。
const E2E_SERVICE: &str = "stabedge-e2e";

struct FakeStore {
    records: Vec<CredentialRecord>,
    fail_on: Option<&'static str>,
    deleted: RefCell<Vec<String>>,
}

impl FakeStore {
    fn new(records: Vec<CredentialRecord>) -> Self {
        Self {
            records,
            fail_on: None,
            deleted: RefCell::new(Vec::new()),
        }
    }

    fn deleted(&self) -> Vec<String> {
        self.deleted.borrow().clone()
    }
}

impl CredentialBackend for FakeStore {
    fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError> {
        Ok(self.records.clone())
    }

    fn delete_generic(&self, target_name: &str) -> Result<(), String> {
        if self.fail_on == Some(target_name) {
            return Err(String::from("in use"));
        }
        self.deleted.borrow_mut().push(target_name.to_owned());
        Ok(())
    }
}

/// keyring-rs 对 `Entry::new(service, user)` 写出的形状。
fn keyring_entry(user: &str, service: &str) -> CredentialRecord {
    CredentialRecord {
        target_name: format!("{user}{TARGET_SEPARATOR}{service}"),
        user_name: user.to_owned(),
        generic: true,
    }
}

fn foreign(target: &str, user: &str) -> CredentialRecord {
    CredentialRecord {
        target_name: target.to_owned(),
        user_name: user.to_owned(),
        generic: true,
    }
}

#[test]
fn e2e_service_constant_matches_fixture() {
    assert_eq!(crate::storage::data_root::E2E_KEYRING_SERVICE, E2E_SERVICE);
}

#[test]
fn matches_only_exact_user_dot_service_targets() {
    let ours = keyring_entry("tenant-a:hash:session", RELEASE_SERVICE);
    assert!(is_service_credential(&ours, RELEASE_SERVICE));
    // user 里带点也照样按 UserName 整段剥离。
    let dotted = keyring_entry("forge|u.1|token", RELEASE_SERVICE);
    assert!(is_service_credential(&dotted, RELEASE_SERVICE));
    // keyring-rs 允许空 user：TargetName 是 ".stabedge"。
    assert!(is_service_credential(
        &keyring_entry("", RELEASE_SERVICE),
        RELEASE_SERVICE
    ));
}

#[test]
fn rejects_other_services_case_and_shapes() {
    let cases = [
        keyring_entry("a", INTERNAL_SERVICE),
        keyring_entry("a", E2E_SERVICE),
        keyring_entry("a", "STABEDGE"),
        keyring_entry("a", "stabedge2"),
        keyring_entry("a", "xstabedge"),
        // TargetName 以 ".stabedge" 结尾，但 UserName 不是前半段：不是 keyring-rs 以本服务写的。
        foreign("a.stabedge", "b"),
        foreign("stabedge", ""),
        foreign("git:https://github.com", "someone"),
        foreign("LegacyGeneric:target=a.stabedge", "a"),
    ];
    for record in &cases {
        assert!(
            !is_service_credential(record, RELEASE_SERVICE),
            "must not match: {record:?}"
        );
    }
    let mut non_generic = keyring_entry("a", RELEASE_SERVICE);
    non_generic.generic = false;
    assert!(!is_service_credential(&non_generic, RELEASE_SERVICE));
    assert!(!is_service_credential(&keyring_entry("a", ""), ""));
}

#[test]
fn release_and_internal_services_never_match_each_other() {
    let release = keyring_entry("tenant:hash:session", RELEASE_SERVICE);
    let internal = keyring_entry("tenant:hash:session", INTERNAL_SERVICE);
    assert!(!is_service_credential(&release, INTERNAL_SERVICE));
    assert!(!is_service_credential(&internal, RELEASE_SERVICE));
    // 内部版条目的 user 恰好以 ".stabedge" 结尾也不会被正式版当成自己的。
    let tricky = keyring_entry("x.stabedge", INTERNAL_SERVICE);
    assert!(!is_service_credential(&tricky, RELEASE_SERVICE));
}

#[test]
fn purge_deletes_only_this_service() {
    let store = FakeStore::new(vec![
        keyring_entry("__providers__", RELEASE_SERVICE),
        keyring_entry("default:hash:ssh_password:p1", RELEASE_SERVICE),
        keyring_entry("__providers__", INTERNAL_SERVICE),
        keyring_entry("__providers__", E2E_SERVICE),
        foreign("git:https://github.com", "someone"),
        foreign("a.stabedge", "b"),
    ]);
    let outcome = purge_service(&store, RELEASE_SERVICE).expect("purge");
    assert_eq!(
        outcome,
        PurgeOutcome {
            matched: 2,
            deleted: 2,
            failed: 0
        }
    );
    assert_eq!(
        store.deleted(),
        vec![
            String::from("__providers__.stabedge"),
            String::from("default:hash:ssh_password:p1.stabedge"),
        ]
    );
}

#[test]
fn internal_purge_leaves_release_credentials() {
    let store = FakeStore::new(vec![
        keyring_entry("__providers__", RELEASE_SERVICE),
        keyring_entry("__providers__", INTERNAL_SERVICE),
    ]);
    purge_service(&store, INTERNAL_SERVICE).expect("purge");
    assert_eq!(
        store.deleted(),
        vec![String::from("__providers__.stabedge-internal")]
    );
}

#[test]
fn single_failure_is_counted_and_does_not_stop_the_rest() {
    let mut store = FakeStore::new(vec![
        keyring_entry("a", RELEASE_SERVICE),
        keyring_entry("b", RELEASE_SERVICE),
    ]);
    store.fail_on = Some("a.stabedge");
    let outcome = purge_service(&store, RELEASE_SERVICE).expect("purge");
    assert_eq!(outcome.matched, 2);
    assert_eq!(outcome.deleted, 1);
    assert_eq!(outcome.failed, 1);
    assert_eq!(store.deleted(), vec![String::from("b.stabedge")]);
}

#[test]
fn empty_service_is_refused_before_listing() {
    let store = FakeStore::new(vec![keyring_entry("a", "")]);
    assert_eq!(purge_service(&store, ""), Err(PurgeError::EmptyService));
    assert!(store.deleted().is_empty());
}

// macOS 有真实钥匙串实现（§93），单测不能去碰本机钥匙串，桩用例只在其余平台跑。
#[cfg(not(any(windows, target_os = "macos")))]
#[test]
fn non_windows_stub_reports_listing_failure() {
    assert!(matches!(SystemCredentials.list(), Err(PurgeError::List(_))));
    assert!(SystemCredentials.delete_generic("a.stabedge").is_err());
}
