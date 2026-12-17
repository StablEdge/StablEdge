//! 进程内并发开库：启动时主线程与后台恢复任务会同时打开同一个待迁移的 `user.db`。

use super::v15_heal::{assert_migrated, db_path, v14_user_root, LEGACY_OUTPUTS};
use super::*;

/// 同时开库的线程数。
const CONCURRENT_OPENERS: usize = 2;
/// 整个过程只允许跑一次迁移链。
const EXPECTED_MIGRATION_RUNS: usize = 1;

#[test]
fn concurrent_opens_of_v14_database_migrate_once() {
    let root = v14_user_root(LEGACY_OUTPUTS);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(CONCURRENT_OPENERS));
    let openers = (0..CONCURRENT_OPENERS)
        .map(|_| {
            let barrier = std::sync::Arc::clone(&barrier);
            let user_root = root.path().to_path_buf();
            std::thread::spawn(move || {
                barrier.wait();
                open_user_db(&user_root)
                    .map(|conn| read_schema_version(&conn).unwrap())
                    .map_err(|error| error.to_string())
            })
        })
        .collect::<Vec<_>>();
    for opener in openers {
        assert_eq!(opener.join().unwrap(), Ok(USER_SCHEMA_VERSION));
    }

    let path = db_path(root.path());
    assert_eq!(migration_runs(&path), EXPECTED_MIGRATION_RUNS);
    let conn = open_user_db(root.path()).unwrap();
    assert_eq!(migration_runs(&path), EXPECTED_MIGRATION_RUNS);
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len());
}
