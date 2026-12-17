//! 项目重定位（0.4.7，接口-A §5.2）：CI/CD 记录里的仓库根跟着项目根换前缀。
//!
//! 幂等：已换过的值落在新根下，不再匹配旧根。前缀比较走 `security::path_norm::rebase_str`
//! （分隔符、Windows 大小写、`\\?\` 前缀都归一），不做字符串 `starts_with`。

use std::path::Path;

use super::constants as c;
use super::conversations::ConversationsFile;
use super::store::{lock, BindingsFile, CicdStore};
use crate::forge::types::ForgeResult;
use crate::security::path_norm::rebase_str;

impl CicdStore {
    /// `conversations.json` 里属于 `workspace_uuid` 的 `repo_root`，以及 `bindings.json` 里落在旧根下的
    /// 键，换到新根下；返回改了几条。新根下已有同名绑定时保留新的、旧键不动（不覆盖用户的新设置）。
    pub fn relocate_root(
        &self,
        workspace_uuid: &str,
        old_root: &Path,
        new_root: &Path,
    ) -> ForgeResult<u64> {
        let _guard = lock("写入 CI/CD 记录")?;
        let mut file: ConversationsFile = self.read(c::CONVERSATIONS_FILE)?;
        let mut conversations = 0u64;
        for item in file
            .conversations
            .iter_mut()
            .filter(|item| item.workspace_uuid == workspace_uuid)
        {
            if let Some(next) = rebase_str(&item.repo_root, old_root, new_root) {
                item.repo_root = next;
                conversations += 1;
            }
        }
        if conversations > 0 {
            file.version = c::STORE_VERSION;
            self.write(c::CONVERSATIONS_FILE, &file)?;
        }

        let mut bindings: BindingsFile = self.read(c::BINDINGS_FILE)?;
        let moves: Vec<(String, String)> = bindings
            .projects
            .keys()
            .filter_map(|key| rebase_str(key, old_root, new_root).map(|next| (key.clone(), next)))
            .collect();
        let mut keys = 0u64;
        for (key, next) in moves {
            if bindings.projects.contains_key(&next) {
                continue;
            }
            if let Some(binding) = bindings.projects.remove(&key) {
                bindings.projects.insert(next, binding);
                keys += 1;
            }
        }
        if keys > 0 {
            bindings.version = c::STORE_VERSION;
            self.write(c::BINDINGS_FILE, &bindings)?;
        }
        Ok(conversations + keys)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cicd::conversations::CicdConversation;

    fn conversation(thread_id: &str, workspace_uuid: &str, repo_root: &Path) -> CicdConversation {
        CicdConversation {
            thread_id: thread_id.into(),
            workspace_uuid: workspace_uuid.into(),
            repo_root: repo_root.to_string_lossy().into_owned(),
            created_at: 1,
            token_grant: false,
        }
    }

    #[test]
    fn relocate_rewrites_own_conversations_and_binding_keys_once() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = CicdStore::new(dir.path());
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        let file = ConversationsFile {
            version: c::STORE_VERSION,
            conversations: vec![
                conversation("t1", "ws", &old.join("sub")),
                conversation("t2", "other", &old),
            ],
        };
        std::fs::create_dir_all(&store.dir).expect("mkdir");
        store.write(c::CONVERSATIONS_FILE, &file).expect("write");
        let old_key = old.to_string_lossy().into_owned();
        store
            .update_binding(&old_key, |b| b.account_key = Some("acct".into()))
            .expect("bind");

        assert_eq!(store.relocate_root("ws", &old, &new).expect("relocate"), 2);
        let list = store.conversations().expect("read");
        assert_eq!(
            Path::new(&list[0].repo_root),
            new.join("sub"),
            "本项目的绑定换到新根"
        );
        assert_eq!(Path::new(&list[1].repo_root), old, "别的项目不动");
        let new_key = new.to_string_lossy().into_owned();
        assert_eq!(
            store
                .binding(&new_key)
                .expect("read")
                .account_key
                .as_deref(),
            Some("acct")
        );
        assert_eq!(
            store.relocate_root("ws", &old, &new).expect("again"),
            0,
            "幂等"
        );
    }
}
