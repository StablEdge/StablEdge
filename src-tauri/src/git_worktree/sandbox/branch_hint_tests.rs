//! 分支查找失败时的提示文案：不起 git 仓库，只看 `unknown_branch` 的错误码与文字。

use super::ERROR_UNKNOWN_BRANCH;

/// 别的对话的分支报 unknown_branch 时，文案指明可以拿旧 ref 当 base 另建一条。
#[test]
fn unknown_branch_hints_other_thread_base() {
    let error = super::branches::unknown("feat-a");
    assert_eq!(error.code, ERROR_UNKNOWN_BRANCH);
    assert!(error.message.contains("其他对话的分支不能直接用"));
    assert!(error
        .message
        .contains("branch_create(base=\"stabledge/<短id>/<名>\")"));
}
