//! 用户开的终端临时交给某条对话的 agent 写入（专注模式「允许执行」）。
//!
//! 平时 agent 只能写自己开的终端（见 manager 的 `ensure_can_mutate`）。专注开始时用户
//! 勾选允许执行，前端把选中的终端登记到这条对话名下；结束专注、用户收回、终端关闭或
//! 切换账号时清掉。只放开写入，不放开关闭；只在内存里，重启即失效。

use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct AgentWriteGrants {
    by_shell: Mutex<HashMap<String, String>>,
}

impl AgentWriteGrants {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.by_shell
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 同一个终端只归一条对话：后登记的覆盖先登记的。
    pub fn grant(&self, shell_id: &str, thread_id: &str) {
        self.map().insert(shell_id.to_owned(), thread_id.to_owned());
    }

    pub fn allows(&self, shell_id: &str, thread_id: Option<&str>) -> bool {
        let Some(thread_id) = thread_id.filter(|id| !id.is_empty()) else {
            return false;
        };
        self.map()
            .get(shell_id)
            .is_some_and(|owner| owner == thread_id)
    }

    /// 收回这条对话名下的全部终端，返回被收回的终端。
    pub fn revoke_thread(&self, thread_id: &str) -> Vec<String> {
        let mut map = self.map();
        let revoked: Vec<String> = map
            .iter()
            .filter(|(_, owner)| owner.as_str() == thread_id)
            .map(|(shell, _)| shell.clone())
            .collect();
        for shell in &revoked {
            map.remove(shell);
        }
        revoked
    }

    pub fn revoke_shell(&self, shell_id: &str) -> bool {
        self.map().remove(shell_id).is_some()
    }

    pub fn clear(&self) {
        self.map().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_granted_thread_may_write() {
        let grants = AgentWriteGrants::default();
        grants.grant("term-1", "thread-a");
        assert!(grants.allows("term-1", Some("thread-a")));
        assert!(!grants.allows("term-1", Some("thread-b")));
        assert!(!grants.allows("term-1", None));
        assert!(!grants.allows("term-1", Some("")));
        assert!(!grants.allows("term-2", Some("thread-a")));
    }

    #[test]
    fn regranting_moves_the_terminal_to_the_new_thread() {
        let grants = AgentWriteGrants::default();
        grants.grant("term-1", "thread-a");
        grants.grant("term-1", "thread-b");
        assert!(!grants.allows("term-1", Some("thread-a")));
        assert!(grants.allows("term-1", Some("thread-b")));
    }

    #[test]
    fn revoking_a_thread_leaves_other_threads_alone() {
        let grants = AgentWriteGrants::default();
        grants.grant("term-1", "thread-a");
        grants.grant("term-2", "thread-a");
        grants.grant("term-3", "thread-b");
        let mut revoked = grants.revoke_thread("thread-a");
        revoked.sort();
        assert_eq!(revoked, vec!["term-1", "term-2"]);
        assert!(!grants.allows("term-1", Some("thread-a")));
        assert!(grants.allows("term-3", Some("thread-b")));
        assert!(grants.revoke_shell("term-3"));
        assert!(!grants.revoke_shell("term-3"));
        grants.grant("term-4", "thread-c");
        grants.clear();
        assert!(!grants.allows("term-4", Some("thread-c")));
    }
}
