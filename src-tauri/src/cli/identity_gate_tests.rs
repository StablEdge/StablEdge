use super::*;
use crate::cli::gateway_types::IndexTool;
use crate::issues::owner::LookupFailed;
use std::collections::HashMap;

/// 假父链：`parents` 里有的给父对话，`roots` 里的到头，`failing` 里的查找失败，其余查不到。
#[derive(Default)]
struct FakeParents {
    parents: HashMap<String, String>,
    roots: Vec<String>,
    failing: Vec<String>,
}

impl FakeParents {
    fn parent(mut self, child: &str, parent: &str) -> Self {
        self.parents.insert(child.into(), parent.into());
        self
    }

    fn root(mut self, thread: &str) -> Self {
        self.roots.push(thread.into());
        self
    }

    fn failing(mut self, thread: &str) -> Self {
        self.failing.push(thread.into());
        self
    }
}

impl ParentLookup for FakeParents {
    fn hop(&self, thread: &str) -> Result<Hop, LookupFailed> {
        if self.failing.iter().any(|t| t == thread) {
            return Err(LookupFailed);
        }
        if let Some(parent) = self.parents.get(thread) {
            return Ok(Hop::Parent(parent.clone()));
        }
        if self.roots.iter().any(|t| t == thread) {
            return Ok(Hop::Root);
        }
        Ok(Hop::Unknown)
    }
}

fn by_prefix(thread: &str) -> bool {
    thread.starts_with(crate::channel::THREAD_ID_PREFIX)
}

fn touches(thread: &str, parents: &FakeParents) -> bool {
    chain_touches_channel(thread, parents, &by_prefix)
}

#[test]
fn local_root_thread_is_not_external() {
    let parents = FakeParents::default().root("t-local");
    assert!(!touches("t-local", &parents));
    // 普通对话不在登记表里（Unknown）也按本机：只有作用域会话和父链断才按外部。
    assert!(!touches("t-plain", &FakeParents::default()));
}

#[test]
fn channel_threads_and_their_descendants_are_external() {
    let channel = format!("{}abc", crate::channel::THREAD_ID_PREFIX);
    let parents = FakeParents::default()
        .parent("sub-1", &channel)
        .parent("sub-2", "sub-1")
        .root(&channel);
    assert!(touches(&channel, &parents));
    assert!(touches("sub-1", &parents));
    assert!(touches("sub-2", &parents));
}

#[test]
fn unclear_chains_fail_closed() {
    // 查找失败
    assert!(touches("t", &FakeParents::default().failing("t")));
    // 父对话查不到
    assert!(touches(
        "sub",
        &FakeParents::default().parent("sub", "ghost")
    ));
    // 作用域会话的登记丢了
    let scope = format!("{}lost", crate::git_worktree::SCOPE_PREFIX);
    assert!(touches(&scope, &FakeParents::default()));
    // 成环
    let cycle = FakeParents::default().parent("a", "b").parent("b", "a");
    assert!(touches("a", &cycle));
    // 超过层数
    let deep = FakeParents::default()
        .parent("d0", "d1")
        .parent("d1", "d2")
        .parent("d2", "d3")
        .parent("d3", "d4")
        .parent("d4", "d5")
        .root("d5");
    assert!(touches("d0", &deep));
}

#[test]
fn missing_thread_counts_as_external() {
    let dir = tempfile::tempdir().unwrap();
    assert!(external_session_blocking(dir.path(), None));
    assert!(external_session_blocking(dir.path(), Some("   ")));
    let channel = format!("{}x", crate::channel::THREAD_ID_PREFIX);
    assert!(external_session_blocking(dir.path(), Some(&channel)));
}

#[test]
fn decide_matrix() {
    // 外部会话：命中即拒（读也拒）。
    for verdict in [Verdict::Read, Verdict::Write, Verdict::Denied] {
        let denied = decide(verdict, true).unwrap_err();
        assert!(
            denied.starts_with(LOCAL_CLI_EXTERNAL_SESSION_DENIED),
            "{denied}"
        );
    }
    // 本机会话：读放行、写放行（确认卡由 sidecar 弹）、禁用子命令拒。
    assert!(decide(Verdict::Read, false).is_ok());
    assert!(decide(Verdict::Write, false).is_ok());
    let denied = decide(Verdict::Denied, false).unwrap_err();
    assert!(denied.starts_with(LOCAL_CLI_SUBCOMMAND_DENIED), "{denied}");
    // 没碰带身份的 CLI：内外都放行。
    assert!(decide(Verdict::None, true).is_ok());
    assert!(decide(Verdict::None, false).is_ok());
}

#[test]
fn shell_gate_end_to_end_on_classified_commands() {
    let external = |command: &str| decide(identity_rules::classify(command), true);
    let local = |command: &str| decide(identity_rules::classify(command), false);
    assert!(external("glab issue list").is_err());
    assert!(external("lark-cli auth status").is_err());
    assert!(external("git status").is_ok());
    assert!(local("glab issue list").is_ok());
    assert!(local("glab api -X POST projects/1/issues").is_ok());
    assert!(local("glab auth logout").is_err());
    assert!(local("dws todo task list -y").is_err());
}

#[tokio::test]
async fn guard_command_rejects_identity_cli_without_thread() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let denied = guard_command(root.clone(), None, "glab issue list")
        .await
        .unwrap_err();
    assert!(
        matches!(denied, SecurityError::Unauthorized(ref m) if m.starts_with(LOCAL_CLI_EXTERNAL_SESSION_DENIED))
    );
    assert!(guard_command(root, None, "git status").await.is_ok());
}

#[test]
fn index_tools_are_recognized_by_name_path_or_invocation() {
    let tool = |name: &str, invocation: &str, path: Option<&str>| IndexTool {
        name: name.into(),
        summary: String::new(),
        secret_env_names: Vec::new(),
        invocation: invocation.into(),
        path: path.map(str::to_owned),
    };
    assert!(index_tool_identity_bearing(&tool("glab", "glab", None)));
    assert!(index_tool_identity_bearing(&tool(
        "feishu",
        "npx --yes @larksuite/cli@1.0.100",
        None
    )));
    assert!(index_tool_identity_bearing(&tool(
        "dt",
        "dt",
        Some("C:\\bin\\dws.exe")
    )));
    assert!(!index_tool_identity_bearing(&tool(
        "rg",
        "rg",
        Some("C:\\bin\\rg.exe")
    )));
}

#[test]
fn denied_texts_carry_codes() {
    assert!(external_denied_text().starts_with(LOCAL_CLI_EXTERNAL_SESSION_DENIED));
    assert!(subcommand_denied_text().starts_with(LOCAL_CLI_SUBCOMMAND_DENIED));
}
