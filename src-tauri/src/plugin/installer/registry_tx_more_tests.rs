//! 安装注册表事务的争用行为：另一个连接持着写锁时，安装排队等待而不是直接报 busy。

use std::sync::mpsc;
use std::time::Duration;

use super::registry_tx_tests::{install, package, registry_state, NEW_VERSION, OLD_VERSION};
use crate::storage::db::user_schema::open_user_db;

const HOLD_LOCK_FOR: Duration = Duration::from_millis(300);
const TOUCH_REGISTRY: &str = "UPDATE plugin_registry SET updated_at=updated_at";

#[test]
fn install_waits_for_another_writer_instead_of_failing_busy() {
    let root = tempfile::tempdir().expect("root");
    install(root.path(), &package(OLD_VERSION, true), true).expect("v1");
    let (ready_tx, ready_rx) = mpsc::channel();
    let db_root = root.path().to_path_buf();
    let holder = std::thread::spawn(move || {
        let mut conn = open_user_db(&db_root).expect("db");
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .expect("write lock");
        tx.execute_batch(TOUCH_REGISTRY).expect("touch");
        ready_tx.send(()).expect("ready");
        std::thread::sleep(HOLD_LOCK_FOR);
        tx.commit().expect("release");
    });
    ready_rx.recv().expect("lock held");

    install(root.path(), &package(NEW_VERSION, false), true).expect("install waits for lock");
    holder.join().expect("holder");

    let (version, _, policies, _, _) = registry_state(root.path());
    assert_eq!((version.as_str(), policies.len()), (NEW_VERSION, 0));
}
