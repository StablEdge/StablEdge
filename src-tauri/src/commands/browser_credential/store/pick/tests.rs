//! 选号与去重保存（Q-80）：只用 tempfile 临时库。

use super::super::{Vault, OWNER_AGENT, OWNER_USER};
use super::AccountPick;
use rusqlite::params;

fn open(dir: &tempfile::TempDir) -> Vault {
    Vault::open(dir.path(), &[5u8; 32]).unwrap()
}

/// 固定更新时间，避免同一毫秒内写入导致排序不确定。
fn set_updated_at(vault: &Vault, id: &str, at: i64) {
    vault
        .conn
        .execute(
            "UPDATE browser_credentials SET updated_at = ?1 WHERE id = ?2",
            params![at, id],
        )
        .unwrap();
}

fn save(vault: &Vault, domain: &str, username: &str, password: &str, at: i64) -> String {
    let saved = vault
        .upsert(None, domain, username, password, OWNER_AGENT, true)
        .unwrap();
    set_updated_at(vault, &saved.id, at);
    saved.id
}

fn row_count(vault: &Vault) -> i64 {
    vault
        .conn
        .query_row("SELECT COUNT(*) FROM browser_credentials", [], |row| {
            row.get(0)
        })
        .unwrap()
}

fn picked_username(pick: AccountPick) -> Option<String> {
    match pick {
        AccountPick::Secret(secret) => Some(secret.username),
        AccountPick::Missing => None,
        AccountPick::Choose(names) => panic!("unexpected choice: {names:?}"),
    }
}

#[test]
fn saving_same_domain_owner_username_twice_updates_the_existing_row() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    let first = vault
        .upsert(None, "example.com", "bot", "old-pw", OWNER_AGENT, false)
        .unwrap();
    // 域名写法不同但规范化后相同、用户名带空白：仍是同一条。
    let second = vault
        .upsert(
            None,
            "https://Example.com/login",
            " bot ",
            "new-pw",
            OWNER_AGENT,
            true,
        )
        .unwrap();

    assert_eq!(second.id, first.id);
    let rows = vault.list(OWNER_AGENT).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].verified);
    assert!(rows[0].updated_at >= first.updated_at);
    assert_eq!(vault.secret(&first.id).unwrap().password, "new-pw");
}

#[test]
fn different_usernames_owners_or_case_are_separate_rows() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    vault
        .upsert(None, "example.com", "alice", "pw1", OWNER_AGENT, true)
        .unwrap();
    vault
        .upsert(None, "example.com", "bob", "pw2", OWNER_AGENT, true)
        .unwrap();
    // 用户名区分大小写（与 upsert 只 trim 的口径一致）。
    vault
        .upsert(None, "example.com", "Alice", "pw3", OWNER_AGENT, true)
        .unwrap();
    // owner 不同不合并。
    vault
        .upsert(None, "example.com", "alice", "pw4", OWNER_USER, true)
        .unwrap();
    // www 变体是另一个规范化域名，不合并。
    vault
        .upsert(None, "www.example.com", "alice", "pw5", OWNER_AGENT, true)
        .unwrap();

    assert_eq!(vault.list(OWNER_AGENT).unwrap().len(), 4);
    assert_eq!(vault.list(OWNER_USER).unwrap().len(), 1);
}

#[test]
fn existing_duplicates_are_kept_and_the_newest_one_is_updated() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    for (id, at) in [("dup-old", 1_i64), ("dup-new", 2)] {
        vault
            .conn
            .execute(
                "INSERT INTO browser_credentials
                     (id, domain, username, password_cipher, created_at, updated_at, owner)
                 VALUES (?1, 'example.com', 'bot', 'x', ?2, ?2, ?3)",
                params![id, at, OWNER_AGENT],
            )
            .unwrap();
    }

    let saved = vault
        .upsert(None, "example.com", "bot", "fresh", OWNER_AGENT, true)
        .unwrap();

    assert_eq!(saved.id, "dup-new");
    assert_eq!(row_count(&vault), 2);
    assert_eq!(vault.secret("dup-new").unwrap().password, "fresh");
}

#[test]
fn explicit_id_still_updates_that_row() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    let alice = vault
        .upsert(None, "a.com", "alice", "pw", OWNER_AGENT, true)
        .unwrap();
    let renamed = vault
        .upsert(Some(&alice.id), "a.com", "carol", "pw2", OWNER_AGENT, true)
        .unwrap();
    assert_eq!(renamed.id, alice.id);
    assert_eq!(row_count(&vault), 1);
}

#[test]
fn single_account_is_picked_without_username() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    save(&vault, "example.com", "bot", "pw", 10);

    let pick = vault
        .pick_for_domain("www.example.com", OWNER_AGENT, None)
        .unwrap();
    assert_eq!(picked_username(pick), Some("bot".into()));
    let none = vault
        .pick_for_domain("other.org", OWNER_AGENT, None)
        .unwrap();
    assert_eq!(picked_username(none), None);
}

#[test]
fn multiple_accounts_without_username_ask_for_a_choice_in_rank_order() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    save(&vault, "example.com", "alice", "pw-a", 10);
    save(&vault, "example.com", "bob", "pw-b", 20);
    save(&vault, "www.example.com", "carol", "pw-c", 30);
    // 与 alice 同名的 www 变体：去重后只列一次。
    save(&vault, "www.example.com", "alice", "pw-a2", 40);
    // 其他子域不是候选。
    save(&vault, "login.example.com", "dave", "pw-d", 50);

    let AccountPick::Choose(names) = vault
        .pick_for_domain("example.com", OWNER_AGENT, None)
        .unwrap()
    else {
        panic!("expected a choice");
    };
    // 完全相同的域名优先（bob 比 alice 新），同站点随后（alice 已出现，只剩 carol）。
    assert_eq!(names, ["bob", "alice", "carol"]);
    // 空白用户名视同未指定。
    assert!(matches!(
        vault
            .pick_for_domain("example.com", OWNER_AGENT, Some("  "))
            .unwrap(),
        AccountPick::Choose(_)
    ));
}

#[test]
fn named_account_is_matched_exactly_after_trimming() {
    let dir = tempfile::tempdir().unwrap();
    let vault = open(&dir);
    save(&vault, "example.com", "alice", "pw-a", 10);
    save(&vault, "example.com", "bob", "pw-b", 20);

    match vault
        .pick_for_domain("example.com", OWNER_AGENT, Some(" alice "))
        .unwrap()
    {
        AccountPick::Secret(secret) => {
            assert_eq!(secret.username, "alice");
            assert_eq!(secret.password, "pw-a");
        }
        _ => panic!("expected alice"),
    }
    for missing in ["Alice", "carol"] {
        let pick = vault
            .pick_for_domain("example.com", OWNER_AGENT, Some(missing))
            .unwrap();
        assert_eq!(picked_username(pick), None, "username={missing}");
    }
    // 别的 owner 的同名账号不会被 agent 选到。
    vault
        .upsert(None, "example.com", "erin", "pw-e", OWNER_USER, true)
        .unwrap();
    let pick = vault
        .pick_for_domain("example.com", OWNER_AGENT, Some("erin"))
        .unwrap();
    assert_eq!(picked_username(pick), None);
}
