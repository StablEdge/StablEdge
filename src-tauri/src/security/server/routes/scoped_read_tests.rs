use super::*;
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;

const READ_DEADLINE: Duration = Duration::from_secs(2);
const TASK: &str = "scoped read test";

fn scope(principal: &str, root: &Path) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        principal_key: principal.to_string(),
        storage_tenant_key: "tenant".to_string(),
        storage_user_key: "user".to_string(),
        user_root: root.to_path_buf(),
        ..AccountScopeSnapshot::default()
    }
}

#[tokio::test]
async fn reads_while_the_conversation_write_lock_is_held() {
    let root = tempdir().unwrap();
    let account = AccountScope::new(scope("p1", root.path()));
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    let _held = lock.lock().await;

    let expected = root.path().to_path_buf();
    let read = read_in_current_scope(&account, TASK, move |user_root| {
        assert_eq!(user_root, expected.as_path());
        Ok(7_u64)
    });
    let value = tokio::time::timeout(READ_DEADLINE, read)
        .await
        .expect("read must not wait for the conversation lock")
        .unwrap();
    assert_eq!(value, 7);
}

#[tokio::test]
async fn account_switch_during_read_is_scope_stale() {
    let root = tempdir().unwrap();
    let other = tempdir().unwrap();
    let account = Arc::new(AccountScope::new(scope("p1", root.path())));
    let switcher = Arc::clone(&account);
    let next = scope("p2", other.path());

    let result = read_in_current_scope(&account, TASK, move |_root| {
        switcher.replace(next);
        Ok(())
    })
    .await;

    assert!(matches!(
        result,
        Err(SecurityError::SandboxExecution(message)) if message == SCOPE_STALE
    ));
}

#[tokio::test]
async fn read_errors_pass_through_unchanged() {
    let root = tempdir().unwrap();
    let account = AccountScope::new(scope("p1", root.path()));
    let result: Result<(), _> = read_in_current_scope(&account, TASK, |_root| {
        Err(SecurityError::PathNotFound("thread".to_string()))
    })
    .await;
    assert!(matches!(result, Err(SecurityError::PathNotFound(_))));
}

#[tokio::test]
async fn write_does_not_queue_behind_the_conversation_write_lock() {
    let root = tempdir().unwrap();
    let account = AccountScope::new(scope("p1", root.path()));
    let scope_lock = tokio::sync::RwLock::new(());
    let conversation_lock = tokio::sync::Mutex::new(());
    let _held = conversation_lock.lock().await;

    let expected = root.path().to_path_buf();
    let write = write_in_current_scope(&account, &scope_lock, TASK, move |user_root| {
        assert_eq!(user_root, expected.as_path());
        Ok::<_, SecurityError>(7_u64)
    });
    let value = tokio::time::timeout(READ_DEADLINE, write)
        .await
        .expect("write must not wait for the conversation lock")
        .unwrap();
    assert_eq!(value, 7);
}

#[tokio::test]
async fn write_waits_for_an_account_switch_and_then_is_scope_stale() {
    // 账号切换拿着作用域写锁时写入不能开始；切换完成后发现作用域变了，不往新账号的库里写。
    let root = tempdir().unwrap();
    let other = tempdir().unwrap();
    let account = Arc::new(AccountScope::new(scope("p1", root.path())));
    let scope_lock = Arc::new(tokio::sync::RwLock::new(()));
    let switching = scope_lock.write().await;
    let (writer_account, writer_lock) = (Arc::clone(&account), Arc::clone(&scope_lock));
    let write = tokio::spawn(async move {
        write_in_current_scope(&writer_account, &writer_lock, TASK, |_root| {
            Ok::<_, SecurityError>(())
        })
        .await
    });
    tokio::task::yield_now().await;
    assert!(
        !write.is_finished(),
        "write must wait for the account switch"
    );

    account.replace(scope("p2", other.path()));
    drop(switching);
    let result = tokio::time::timeout(READ_DEADLINE, write)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        result,
        Err(SecurityError::SandboxExecution(message)) if message == SCOPE_STALE
    ));
}
