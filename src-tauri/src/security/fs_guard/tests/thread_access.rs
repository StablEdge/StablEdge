//! 对话级访问范围接进路径判定：覆盖优先于全局（两个方向）、读失败按受限、隔离工作树里的
//! 子代理按父对话、不带对话的调用走全局、删对话后回到全局。

use super::super::thread_access::decide;
use super::*;
use crate::thread_access_scope::effective::Lookup;
use crate::thread_access_scope::write::{apply_at, forget_at, WriteOp, WriteRequest};
use crate::thread_access_scope::ScopeValue;

const NOW: i64 = 1_000_000;
const THREAD: &str = "t-scope";
const OTHER: &str = "t-other";

struct Fixture {
    root: tempfile::TempDir,
    outside: tempfile::TempDir,
    guard: FileSecurityGuard,
    global: AccessScope,
}

impl Fixture {
    /// 全局值为 `global` 的守卫，外加一个不在任何白名单里的目录。
    fn new(global: AccessScope) -> Self {
        let root = tempdir().expect("tempdir");
        let outside = tempdir().expect("tempdir");
        let kb = root.path().join("kb");
        std::fs::create_dir_all(&kb).unwrap();
        std::fs::write(outside.path().join("note.txt"), "x").unwrap();
        let mut config = UserConfig::default_config(root.path());
        config.access_scope = global.clone();
        config.knowledge_base_path = kb;
        config.workspace_paths = Vec::new();
        let conversations = root.path().join("conversations");
        let mut guard = FileSecurityGuard::new(&config, root.path(), &conversations);
        guard.set_workspace_runtime(root.path().join("projects"), None, true);
        Self {
            root,
            outside,
            guard,
            global,
        }
    }

    fn outside_file(&self) -> PathBuf {
        FileSecurityGuard::norm(&self.outside.path().join("note.txt"))
    }

    fn set_override(&self, thread_id: &str, scope: ScopeValue) {
        let request = WriteRequest {
            thread_id: thread_id.to_owned(),
            op: WriteOp::Set(scope),
        };
        let global = ScopeValue::from(&self.global);
        apply_at(self.root.path(), &request, global, NOW).unwrap();
    }

    fn classify(&self, thread_id: Option<&str>) -> PathDecision {
        self.guard
            .classify_resolved_path_for_thread(&self.outside_file(), thread_id)
    }

    fn validate(&self, thread_id: Option<&str>) -> bool {
        let path = self.outside_file();
        self.guard
            .validate_path_for_thread(path.to_str().unwrap(), thread_id)
            .is_ok()
    }
}

#[test]
fn full_override_wins_over_global_restricted() {
    let fx = Fixture::new(AccessScope::Restricted);
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Ask);
    assert!(!fx.validate(Some(THREAD)));

    fx.set_override(THREAD, ScopeValue::Full);
    assert_eq!(
        fx.guard.access_scope_for_thread(Some(THREAD)),
        AccessScope::Full
    );
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Allow);
    assert!(fx.validate(Some(THREAD)));
    assert!(fx.guard.allowed_roots_for_thread(Some(THREAD)).is_empty());

    // 只放宽这一个对话：别的对话、不带对话的调用照旧受限。
    assert_eq!(fx.classify(Some(OTHER)), PathDecision::Ask);
    assert_eq!(fx.classify(None), PathDecision::Ask);
    assert!(!fx.validate(Some(OTHER)));
    assert!(!fx.validate(None));
    assert!(!fx.guard.allowed_roots().is_empty());

    // 全局模式的系统禁区对放宽的对话照样生效。
    let system = FileSecurityGuard::system_blocked_paths().remove(0);
    assert_eq!(
        fx.guard
            .classify_resolved_path_for_thread(&system.join("probe.txt"), Some(THREAD)),
        PathDecision::Deny
    );
}

#[test]
fn restricted_override_wins_over_global_full() {
    let mut fx = Fixture::new(AccessScope::Full);
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Allow);

    fx.set_override(THREAD, ScopeValue::Restricted);
    assert_eq!(
        fx.guard.access_scope_for_thread(Some(THREAD)),
        AccessScope::Restricted
    );
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Ask);
    assert!(!fx.validate(Some(THREAD)));
    assert!(!fx.guard.allowed_roots_for_thread(Some(THREAD)).is_empty());
    // 白名单里的目录照常可用。
    // 先规范化已存在的 kb 目录再拼文件名：macOS tempdir 在 /var（→ /private/var），尚未创建的
    // a.md canonicalize 失败会原样保留 /var，与白名单前缀失配（mac 分支，保护清单 §51）。
    let kb_file = FileSecurityGuard::norm(&fx.root.path().join("kb")).join("a.md");
    assert_eq!(
        fx.guard
            .classify_resolved_path_for_thread(&kb_file, Some(THREAD)),
        PathDecision::Allow
    );

    // 只收紧这一个对话：别的对话、不带对话的调用照旧是全局模式，界面侧白名单保持为空。
    assert_eq!(fx.classify(Some(OTHER)), PathDecision::Allow);
    assert_eq!(fx.classify(None), PathDecision::Allow);
    assert!(fx.validate(None));
    assert!(fx.guard.allowed_roots().is_empty());

    // 用户在询问卡上同意后，这个目录对受限的对话放行。
    fx.guard.grant_session_path(fx.outside.path().to_path_buf());
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Allow);
    assert!(fx.validate(Some(THREAD)));
}

#[test]
fn unreadable_override_state_fails_closed() {
    let fx = Fixture::new(AccessScope::Full);
    // 表在、结构不对：读会真的失败。
    crate::storage::db::open_user_db(fx.root.path())
        .unwrap()
        .execute_batch("CREATE TABLE thread_access_scope_state (thread_id TEXT PRIMARY KEY);")
        .unwrap();
    assert_eq!(
        fx.guard.access_scope_for_thread(Some(THREAD)),
        AccessScope::Restricted
    );
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Ask);
    assert!(!fx.validate(Some(THREAD)));
    // 不带对话的调用不查覆盖，仍是全局值。
    assert_eq!(fx.classify(None), PathDecision::Allow);
}

#[test]
fn deleting_the_conversation_returns_it_to_global() {
    let fx = Fixture::new(AccessScope::Restricted);
    fx.set_override(THREAD, ScopeValue::Full);
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Allow);
    assert!(forget_at(fx.root.path(), THREAD).is_some());
    assert_eq!(fx.classify(Some(THREAD)), PathDecision::Ask);
}

#[test]
fn callers_without_a_conversation_use_the_global_value() {
    // 覆盖表里即使有值也不该被查到。
    let any_override = |_: &str| Lookup::Thread(ScopeValue::Restricted);
    let same = |id: &str| id.to_owned();
    for caller in [None, Some(""), Some("   ")] {
        assert_eq!(
            decide(caller, ScopeValue::Full, same, any_override),
            ScopeValue::Full,
            "{caller:?}"
        );
    }
    // 用户分支工作树：父对话为空，按没有对话处理。
    let no_parent = |_: &str| String::new();
    assert_eq!(
        decide(
            Some("worktree-u1"),
            ScopeValue::Full,
            no_parent,
            any_override
        ),
        ScopeValue::Full
    );
}

#[test]
fn sandboxed_subagent_uses_its_parent_conversation() {
    let parent_of = |id: &str| match id {
        "worktree-abc" => "parent".to_owned(),
        other => other.to_owned(),
    };
    let only_parent = |scope: ScopeValue| {
        move |id: &str| match id {
            "parent" => Lookup::Thread(scope),
            _ => Lookup::FollowGlobal,
        }
    };
    assert_eq!(
        decide(
            Some("worktree-abc"),
            ScopeValue::Restricted,
            parent_of,
            only_parent(ScopeValue::Full)
        ),
        ScopeValue::Full
    );
    assert_eq!(
        decide(
            Some("worktree-abc"),
            ScopeValue::Full,
            parent_of,
            only_parent(ScopeValue::Restricted)
        ),
        ScopeValue::Restricted
    );
    // 父对话的覆盖读不出来：子代理同样按受限。
    assert_eq!(
        decide(Some("worktree-abc"), ScopeValue::Full, parent_of, |_| {
            Lookup::Unavailable
        }),
        ScopeValue::Restricted
    );
}
