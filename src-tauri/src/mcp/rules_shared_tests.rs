//! `rules_eval` 对外共用的判定小函数。

use super::*;

/// 无人值守判定用这一条（缺省按破坏性算）。服务器级 allow 不再看它（硬规则 1），
/// 原 `server_allow_covers` 的三条断言改写进 `rules_server_allow_tests.rs`。
#[test]
fn shared_destructive_helper() {
    assert!(is_destructive(None, None));
    assert!(is_destructive(Some(false), Some(true)));
    assert!(!is_destructive(Some(true), None));
    assert!(!is_destructive(None, Some(false)));
}
