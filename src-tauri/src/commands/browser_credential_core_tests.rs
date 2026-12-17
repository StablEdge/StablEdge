use std::collections::BTreeSet;

use zeroize::Zeroizing;

use super::*;

const KEY: [u8; 32] = [7; 32];
const DOMAIN: &str = "example.test";
const PASSWORD: &str = "pa55-only-in-memory";

fn vault(dir: &tempfile::TempDir) -> Vault {
    Vault::open(dir.path(), &KEY).unwrap()
}

fn input<'a>(
    id: Option<&'a str>,
    username: &'a str,
    password: &'a Zeroizing<String>,
    owner: &'static str,
    owner_check: OwnerCheck,
) -> UpsertInput<'a> {
    UpsertInput {
        id,
        domain: DOMAIN,
        username,
        password,
        owner,
        owner_check,
    }
}

#[test]
fn owner_defaults_to_user_and_rejects_others() {
    assert_eq!(owner(None).unwrap(), store::OWNER_USER);
    assert_eq!(owner(Some("")).unwrap(), store::OWNER_USER);
    assert_eq!(owner(Some("agent")).unwrap(), store::OWNER_AGENT);
    assert!(owner(Some("someone")).is_err());
}

#[test]
fn summaries_never_carry_the_password() {
    let dir = tempfile::tempdir().unwrap();
    let vault = vault(&dir);
    let password = Zeroizing::new(PASSWORD.to_owned());
    let item = upsert_in(
        &vault,
        &input(None, "u", &password, store::OWNER_USER, OwnerCheck::Verify),
    )
    .unwrap();
    let wire = serde_json::to_value(&item).unwrap();
    let keys: BTreeSet<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    for forbidden in [
        "password",
        "passwordCipher",
        "password_cipher",
        "ciphertext",
    ] {
        assert!(!keys.contains(forbidden), "{keys:?}");
    }
    assert!(!wire.to_string().contains(PASSWORD));
    assert!(keys.contains("verified"));
}

#[test]
fn verified_upserts_do_not_touch_another_owners_row() {
    let dir = tempfile::tempdir().unwrap();
    let vault = vault(&dir);
    let password = Zeroizing::new(PASSWORD.to_owned());
    let agent_row = upsert_in(
        &vault,
        &input(
            None,
            "bot",
            &password,
            store::OWNER_AGENT,
            OwnerCheck::Trust,
        ),
    )
    .unwrap();
    let cross = input(
        Some(&agent_row.id),
        "me",
        &password,
        store::OWNER_USER,
        OwnerCheck::Verify,
    );
    assert!(matches!(
        upsert_in(&vault, &cross),
        Err(StoreError::NotFound)
    ));
    assert_eq!(vault.list(store::OWNER_AGENT).unwrap().len(), 1);
    assert!(vault.list(store::OWNER_USER).unwrap().is_empty());

    // 同一 owner 的显式 id：整条覆盖。
    let own = input(
        Some(&agent_row.id),
        "bot2",
        &password,
        store::OWNER_AGENT,
        OwnerCheck::Verify,
    );
    assert_eq!(upsert_in(&vault, &own).unwrap().username, "bot2");
}

#[test]
fn owner_scoped_deletes_leave_other_owners_alone() {
    let dir = tempfile::tempdir().unwrap();
    let vault = vault(&dir);
    let password = Zeroizing::new(PASSWORD.to_owned());
    let agent_row = upsert_in(
        &vault,
        &input(
            None,
            "bot",
            &password,
            store::OWNER_AGENT,
            OwnerCheck::Trust,
        ),
    )
    .unwrap();
    assert!(!delete_in(&vault, Some(store::OWNER_USER), &agent_row.id).unwrap());
    assert_eq!(vault.list(store::OWNER_AGENT).unwrap().len(), 1);
    assert!(delete_in(&vault, Some(store::OWNER_AGENT), &agent_row.id).unwrap());
    assert!(vault.list(store::OWNER_AGENT).unwrap().is_empty());
    // 不带 owner（图形版）：没有这条回 false，由图形版壳转回 NOT_FOUND。
    assert!(!delete_in(&vault, None, &agent_row.id).unwrap());
}

#[test]
fn empty_passwords_are_rejected_as_validation() {
    let dir = tempfile::tempdir().unwrap();
    let vault = vault(&dir);
    let empty = Zeroizing::new(String::new());
    let error = upsert_in(
        &vault,
        &input(None, "u", &empty, store::OWNER_USER, OwnerCheck::Verify),
    )
    .unwrap_err();
    assert!(matches!(error, StoreError::Validation(_)));
}
