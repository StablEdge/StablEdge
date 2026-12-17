//! acquire 的 created 标记：只有本对话第一次用这个 instance_id 时才算新建实例。

use super::tests::{owned, with_parent};
use super::*;

/// 本对话第一次用这个 instance_id 时 acquire 标 created=true（新建的空实例）；之后再取同一实例不标。
#[test]
fn acquire_marks_only_a_newly_created_instance() {
    let dir = with_parent();
    let first = execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    assert_eq!(first.instance.unwrap()[INSTANCE_CREATED_FIELD], true);
    let retried = execute(dir.path(), owned("acquire", "cur", "w1")).unwrap();
    assert_eq!(retried.instance.unwrap()[INSTANCE_CREATED_FIELD], false);
    execute(dir.path(), owned("release", "cur", "w1")).unwrap();
    let reused = execute(dir.path(), owned("acquire", "cur", "w2")).unwrap();
    assert_eq!(reused.instance.unwrap()[INSTANCE_CREATED_FIELD], false);
}
