//! 对话安全档宿主状态：§10.1 规则表、存储事务、导入一次、删除、插件交集、快照截断。
use super::store;
use super::write::{next_row, MobileOrigin, WriteOp};
use super::*;

const NOW: i64 = 1_000_000;

fn phone() -> MobileOrigin {
    MobileOrigin {
        device_id: "dev_1".into(),
        device_name: "iPhone".into(),
    }
}

fn desktop_row(level: Level) -> Row {
    Row {
        level,
        source: Source::Desktop,
        expires_at: None,
        device_id: None,
        device_name: None,
        updated_at: 1,
    }
}

fn mobile_row(expires_at: i64) -> Row {
    Row {
        level: Level::AutoAllow,
        source: Source::Mobile,
        expires_at: Some(expires_at),
        device_id: Some("dev_1".into()),
        device_name: Some("iPhone".into()),
        updated_at: 1,
    }
}

fn set(level: Level, who: Initiator, current: Option<&Row>, global: Level) -> Option<Row> {
    let mobile = (who == Initiator::Mobile).then(phone);
    next_row(
        &WriteOp::Set(level),
        who,
        current,
        None,
        global,
        mobile.as_ref(),
        NOW,
    )
}

#[test]
fn desktop_set_equal_to_global_clears_row() {
    let current = desktop_row(Level::AutoAllow);
    assert_eq!(
        set(
            Level::Confirm,
            Initiator::Desktop,
            Some(&current),
            Level::Confirm
        ),
        None
    );
    let row = set(Level::AutoAllow, Initiator::Desktop, None, Level::Confirm).unwrap();
    assert_eq!(
        (row.level, row.source, row.expires_at),
        (Level::AutoAllow, Source::Desktop, None)
    );
    // 桌面改写手机放宽：去掉有效期与设备
    let row = set(
        Level::AutoAllow,
        Initiator::Desktop,
        Some(&mobile_row(NOW + 5)),
        Level::Confirm,
    )
    .unwrap();
    assert_eq!(
        (row.source, row.expires_at, row.device_id),
        (Source::Desktop, None, None)
    );
}

#[test]
fn phone_relax_gets_two_hours_and_device() {
    let row = set(Level::AutoAllow, Initiator::Mobile, None, Level::Confirm).unwrap();
    assert_eq!(row.source, Source::Mobile);
    assert_eq!(row.expires_at, Some(NOW + PHONE_RELAX_TTL_MS));
    assert_eq!(row.device_name.as_deref(), Some("iPhone"));
}

#[test]
fn phone_relax_when_already_auto_is_no_change() {
    // 全局已是自动放行：不建行
    assert_eq!(
        set(Level::AutoAllow, Initiator::Mobile, None, Level::AutoAllow),
        None
    );
    // 已有手机放宽：不延长
    let current = mobile_row(NOW + 5);
    assert_eq!(
        set(
            Level::AutoAllow,
            Initiator::Mobile,
            Some(&current),
            Level::Confirm
        ),
        Some(current)
    );
    // 桌面已放宽：保持 desktop，不变成 mobile
    let current = desktop_row(Level::AutoAllow);
    assert_eq!(
        set(
            Level::AutoAllow,
            Initiator::Mobile,
            Some(&current),
            Level::Confirm
        ),
        Some(current)
    );
}

#[test]
fn phone_tighten_follows_global_or_writes_desktop() {
    let current = mobile_row(NOW + 5);
    assert_eq!(
        set(
            Level::Confirm,
            Initiator::Mobile,
            Some(&current),
            Level::Confirm
        ),
        None
    );
    let row = set(Level::Confirm, Initiator::Mobile, None, Level::AutoAllow).unwrap();
    assert_eq!((row.level, row.source), (Level::Confirm, Source::Desktop));
}

#[test]
fn expire_only_removes_due_phone_rows() {
    let expire = |row: &Row| {
        next_row(
            &WriteOp::Expire,
            Initiator::Host,
            Some(row),
            None,
            Level::Confirm,
            None,
            NOW,
        )
    };
    assert_eq!(expire(&mobile_row(NOW)), None);
    let later = mobile_row(NOW + 1);
    assert_eq!(expire(&later), Some(later));
    let desk = desktop_row(Level::AutoAllow);
    assert_eq!(expire(&desk), Some(desk));
}

#[test]
fn inherit_copies_desktop_rows_only() {
    let inherit = |from: &Row| {
        next_row(
            &WriteOp::Inherit { from: "a".into() },
            Initiator::Host,
            None,
            Some(from),
            Level::Confirm,
            None,
            NOW,
        )
    };
    let row = inherit(&desktop_row(Level::AutoAllow)).unwrap();
    assert_eq!(
        (row.level, row.source, row.updated_at),
        (Level::AutoAllow, Source::Desktop, NOW)
    );
    assert_eq!(inherit(&mobile_row(NOW + 5)), None);
}

fn temp_root() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
    for id in ["t1", "t2"] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', 0)",
            [id],
        )
        .unwrap();
    }
    dir
}

#[test]
fn apply_bumps_revision_and_round_trips() {
    let dir = temp_root();
    let root = dir.path();
    assert_eq!(store::apply(root, "t1", Some(&mobile_row(NOW))).unwrap(), 1);
    assert_eq!(store::bump_only(root).unwrap(), 2);
    let loaded = store::load(root).unwrap();
    assert_eq!(loaded.revision, 2);
    assert_eq!(loaded.rows["t1"], mobile_row(NOW));
    assert_eq!(store::apply(root, "t1", None).unwrap(), 3);
    assert!(store::load(root).unwrap().rows.is_empty());
}

#[test]
fn import_runs_once_and_skips_existing_and_unknown() {
    let dir = temp_root();
    let root = dir.path();
    store::apply(root, "t1", Some(&desktop_row(Level::Confirm))).unwrap();
    let entries = vec![
        ("t1".to_owned(), desktop_row(Level::AutoAllow)),
        ("t2".to_owned(), desktop_row(Level::AutoAllow)),
        ("gone".to_owned(), desktop_row(Level::AutoAllow)),
    ];
    let (revision, written) = store::import(root, &entries).unwrap().unwrap();
    assert_eq!(revision, 2);
    assert_eq!(
        written
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        ["t2"]
    );
    let rows = store::load(root).unwrap().rows;
    assert_eq!(rows["t1"].level, Level::Confirm);
    assert!(store::import(root, &entries).unwrap().is_none());
}

#[test]
fn delete_for_thread_removes_state_and_registry() {
    let dir = temp_root();
    let root = dir.path();
    store::apply(root, "t1", Some(&desktop_row(Level::AutoAllow))).unwrap();
    store::registry_set(root, "t1", &["p.a".into()], NOW).unwrap();
    let conn = store::open(root).unwrap();
    assert!(store::delete_for_thread(&conn, "t1").unwrap());
    assert!(!store::delete_for_thread(&conn, "t1").unwrap());
    assert!(store::registry_get(root, "t1").unwrap().is_empty());
    // 表不存在时不报错
    let bare = rusqlite::Connection::open_in_memory().unwrap();
    assert!(!store::delete_for_thread(&bare, "t1").unwrap());
}

#[test]
fn registry_overwrites_and_empty_deletes() {
    let dir = temp_root();
    let root = dir.path();
    plugin_guard::sync_registry(root, "t1", &["p.b".into(), "p.a".into(), "p.a".into()]).unwrap();
    let mut got = store::registry_get(root, "t1").unwrap();
    got.sort();
    assert_eq!(got, ["p.a", "p.b"]);
    plugin_guard::sync_registry(root, "t1", &[]).unwrap();
    assert!(store::registry_get(root, "t1").unwrap().is_empty());
    // IM 对话、草稿不进登记表
    plugin_guard::sync_registry(root, "channel-x", &["p.a".into()]).unwrap();
    plugin_guard::sync_registry(root, DRAFT_KEY, &["p.a".into()]).unwrap();
    assert!(store::registry_get(root, "channel-x").unwrap().is_empty());
    assert!(store::registry_get(root, DRAFT_KEY).unwrap().is_empty());
}

#[test]
fn intersect_with_unrestricted() {
    let u = vec!["p.u".to_owned()];
    assert_eq!(
        plugin_guard::intersect(&["p.u".into(), "p.ok".into()], &u),
        ["p.u"]
    );
    assert!(plugin_guard::intersect(&["p.ok".into()], &u).is_empty());
    assert!(plugin_guard::intersect(&[], &u).is_empty());
}

#[test]
fn snapshot_truncates_newest_first_and_hides_desktop_device() {
    let mut cache = Cache::default();
    for i in 0..(THREAD_SAFETY_MAX_ENTRIES + 3) {
        let mut row = desktop_row(Level::AutoAllow);
        row.updated_at = i as i64;
        cache.rows.insert(format!("t{i}"), row);
    }
    cache.rows.insert(
        "m".into(),
        Row {
            updated_at: i64::MAX,
            ..mobile_row(NOW)
        },
    );
    let snapshot = cache.snapshot();
    assert_eq!(snapshot.entries.len(), THREAD_SAFETY_MAX_ENTRIES);
    assert_eq!(snapshot.entries[0].conversation_id, "m");
    assert_eq!(snapshot.entries[0].device_name.as_deref(), Some("iPhone"));
    assert!(snapshot.entries[1].device_name.is_none());
    assert!(!snapshot.entries.iter().any(|e| e.conversation_id == "t0"));
    assert_eq!(snapshot.global_level, Level::Confirm);
}

#[test]
fn ids_and_levels() {
    assert!(valid_thread_id("thread-1"));
    assert!(!valid_thread_id(DRAFT_KEY) && !valid_thread_id("") && !valid_thread_id("a\nb"));
    assert!(!valid_thread_id(&"x".repeat(129)));
    assert_eq!(Level::parse("auto_allow"), Some(Level::AutoAllow));
    assert_eq!(Level::parse("AUTO"), None);
    assert!(Level::Confirm.enabled() && !Level::AutoAllow.enabled());
    assert_eq!(PHONE_RELAX_TTL_MS, 7_200_000);
}
