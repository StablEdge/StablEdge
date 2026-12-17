//! 降级：旧版本程序遇到更新的 `user.db`（引入时是 v61 thread_link 库被 v60 程序打开；用例按
//! `USER_SCHEMA_VERSION - 1` 计算，B2 合批后即 v63 库被 v62 程序打开）。

use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::thread_link::{self, NewLink};

/// 与 `migration::open_and_migrate` 的拒绝文案、启动失败码、playbook 章节逐字对齐。
const NEWER_THAN_SUPPORTED: &str = "newer than supported version";
const STARTUP_CODE_SCHEMA_TOO_NEW: &str = "STORAGE_SCHEMA_TOO_NEW";
const PLAYBOOK_DOWNGRADE_SECTION: &str = "data-lifecycle.md §6.4";
const SAMPLE_SLAVE: &str = "slave-thread";
const SAMPLE_MASTER: &str = "master-thread";

/// 用正式开库入口建当前版本库并写一条主从关系，返回库路径。
fn current_user_db_with_link(user_root: &Path) -> PathBuf {
    let conn = open_user_db(user_root).unwrap();
    let link = NewLink {
        slave_thread_id: SAMPLE_SLAVE,
        master_thread_id: SAMPLE_MASTER,
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(&conn, &link).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    drop(conn);
    user_root.join(USER_DB_FILE)
}

/// 上一版程序（只支持到 `USER_SCHEMA_VERSION - 1`）打开当前版本库必须报错且不改写库。
/// `open_user_db` 只认常量版本，这里直接调它内部的 `open_and_migrate`，回调与
/// `open_user_db_inner` 同为 `migrate_user_db`；库更新时回调不应被调用。
#[test]
fn v61_database_is_rejected_by_v60_build_without_mutation() {
    let user_root = tempdir().unwrap();
    let db_path = current_user_db_with_link(user_root.path());
    let before = std::fs::read(&db_path).unwrap();
    let older_build = USER_SCHEMA_VERSION - 1;
    let migrated = std::cell::Cell::new(false);

    let error = open_and_migrate(&db_path, older_build, |conn, current| {
        migrated.set(true);
        migrate_user_db(conn, current, older_build)
    })
    .expect_err("older build must reject a newer user.db");

    assert!(matches!(&error, rusqlite::Error::SqliteFailure(code, _)
        if code.extended_code == rusqlite::ffi::SQLITE_MISMATCH));
    let message = error.to_string();
    assert!(
        message.contains(&format!("{NEWER_THAN_SUPPORTED} {older_build}")),
        "{message}"
    );
    assert!(
        message.contains(&format!("version {USER_SCHEMA_VERSION} ")),
        "{message}"
    );
    assert!(
        !migrated.get(),
        "migration callback must not run on a newer database"
    );
    assert_eq!(
        std::fs::read(&db_path).unwrap(),
        before,
        "user.db bytes changed"
    );
    let conn =
        Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let kept = thread_link::get(&conn, SAMPLE_SLAVE)
        .unwrap()
        .expect("thread_link row must survive the rejected open");
    assert_eq!(kept.master_thread_id, SAMPLE_MASTER);
}

/// 0.4.7 归档两列靠开库补列加上、不升版本：补完后版本号仍是 `USER_SCHEMA_VERSION`，同版本号的旧版
/// 程序照常开库（不跑迁移回调、不报 newer than supported），启动预检也不报 `STORAGE_SCHEMA_TOO_NEW`。
#[test]
fn archive_columns_keep_schema_version_so_same_version_build_still_opens() {
    use crate::storage::launch_integrity::preflight;
    let user_root = tempdir().unwrap();
    let config_dir = tempdir().unwrap();
    let db_path = current_user_db_with_link(user_root.path());
    let conn = Connection::open(&db_path).unwrap();
    for table in ["workspace", "thread"] {
        let has: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = 'archived_at'",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert!(has, "{table}.archived_at missing");
    }
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    drop(conn);

    let migrated = std::cell::Cell::new(false);
    open_and_migrate(&db_path, USER_SCHEMA_VERSION, |conn, current| {
        migrated.set(true);
        migrate_user_db(conn, current, USER_SCHEMA_VERSION)
    })
    .expect("same-version build must open a db that only gained archive columns");
    assert!(!migrated.get());
    if let Err(error) = preflight(config_dir.path(), user_root.path()) {
        assert!(!error.contains(STARTUP_CODE_SCHEMA_TOO_NEW), "{error}");
    }
}

/// 用户可见的降级提示：真实的 v60 程序在开库前就被启动预检拦下（`STORAGE_SCHEMA_TOO_NEW`
/// → 启动失败页）。预检的 writer_version 取自静态表 `PERSIST_FORMATS`，测试里无法换成 v60，
/// 故以「当前版本 + 1」的库模拟「库比程序新一版」。
#[test]
fn v61_database_downgrade_reaches_schema_too_new_startup_prompt() {
    use crate::storage::format_version::PERSIST_FORMATS;
    let user_root = tempdir().unwrap();
    let config_dir = tempdir().unwrap();
    let db_path = current_user_db_with_link(user_root.path());
    let newer = USER_SCHEMA_VERSION + 1;
    write_schema_version(&Connection::open(&db_path).unwrap(), newer).unwrap();
    let before = std::fs::read(&db_path).unwrap();
    let domain = PERSIST_FORMATS
        .iter()
        .find(|spec| spec.relative_path == USER_DB_FILE)
        .unwrap()
        .domain_id;

    let error = crate::storage::launch_integrity::preflight(config_dir.path(), user_root.path())
        .expect_err("preflight must reject a newer user.db");

    assert!(error.contains(&format!("domain={domain} ")), "{error}");
    assert!(
        error.contains(&format!(
            "observed={newer} writer_version={USER_SCHEMA_VERSION}"
        )),
        "{error}"
    );
    let failure = crate::observability::classify_startup_error(&error);
    assert_eq!(failure.code, STARTUP_CODE_SCHEMA_TOO_NEW);
    assert_eq!(
        failure.playbook_section.as_deref(),
        Some(PLAYBOOK_DOWNGRADE_SECTION)
    );
    assert!(!failure.user_action.is_empty());
    assert_eq!(
        std::fs::read(&db_path).unwrap(),
        before,
        "preflight changed user.db"
    );
}
