use super::branches::Worker;
use super::repo::Tab;
use super::repo_keys::split_identity;
use super::repo_rows::Target;
use super::*;
use crate::protocol::git::{fields, methods, request, subagent_methods, values};
use crate::protocol::host_info::{GIT_MERGE, GIT_WORKTREE, SUBAGENT_REPORT_SAVE};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use serde_json::json;

const ROOT: &str = "D:\\proj";

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn setup() -> GitSetup {
    GitSetup {
        roots: vec![ROOT.to_owned()],
        workspace: Some("ws-1".to_owned()),
        thread_id: Some("thread-1".to_owned()),
        model: "model-a".to_owned(),
        merge_on: true,
        worktree_on: true,
    }
}

fn status() -> Value {
    json!({
        "is_repo": true,
        "branch": "main",
        "tracking": {"upstream": "origin/main", "ahead": 1, "behind": 0},
        "changes": [
            {"path": "D:\\proj\\a.rs", "status": "modified"},
            {"path": "D:\\proj\\b.rs", "status": "untracked"},
        ],
        "operation": "none",
        "conflicts": [],
        "remotes": [{"name": "origin", "display_url": "https://example.test/r.git", "push_urls": ["https://example.test/r.git"]}],
        "nested_repo_roots": ["D:\\proj\\sub"],
    })
}

fn panel() -> GitPanel {
    let mut panel = GitPanel::new(setup());
    panel.fill(Slot::Status, Ok(status()));
    panel
}

fn called(action: Action) -> Call {
    match action {
        Action::Call(call) => call,
        _ => panic!("应发出调用"),
    }
}

fn typed(panel: &mut GitPanel, text: &str) {
    for c in text.chars() {
        assert!(matches!(panel.key(KeyCode::Char(c)), Action::Stay));
    }
}

#[test]
fn commands_follow_explicitly_listed_capabilities() {
    let old = HostInfo::parse(&json!({}));
    assert_eq!(flags(&old), [false, false]);
    let listed = HostInfo::parse(&json!({"host": {"capabilities": [GIT_WRITE]}}));
    assert_eq!(flags(&listed), [true, false]);
    let both = HostInfo::parse(&json!({"host": {"capabilities": [GIT_WRITE, SUBAGENT_BRANCHES]}}));
    assert_eq!(flags(&both), [true, true]);
    assert_eq!(command_visible("sync"), None);
    let names: Vec<&str> = crate::commands::COMMANDS.iter().map(|c| c.name).collect();
    assert!(names.contains(&GIT_COMMAND) && names.contains(&BRANCHES_COMMAND));
}

#[test]
fn every_call_carries_root_and_workspace() {
    let params = params::with_root(ROOT, Some("ws-1"), json!({"commit": "abc"}));
    assert_eq!(params[fields::ROOT], ROOT);
    assert_eq!(params[fields::WORKSPACE], "ws-1");
    assert_eq!(params[fields::COMMIT], "abc");
    let bare = params::with_root(ROOT, None, json!({}));
    assert!(bare.get(fields::WORKSPACE).is_none());
}

#[test]
fn roots_compare_loosely_and_nested_repos_are_added() {
    assert!(params::same_root("D:\\Proj\\", "d:/proj"));
    assert!(!params::same_root("", ""));
    assert!(!params::same_root("D:\\proj", "D:\\proj2"));
    let panel = panel();
    assert_eq!(
        panel.setup.roots,
        vec![ROOT.to_owned(), "D:\\proj\\sub".to_owned()]
    );
}

#[test]
fn occupied_retry_sets_confirmed_and_lists_units() {
    let units = json!([
        {"kind": "conversation", "threadId": "thread-a"},
        {"kind": "subagent", "threadId": "thread-b"},
        {"kind": "conversation", "threadId": "thread-c"},
        {"kind": "conversation", "threadId": "thread-d"},
    ]);
    let text = params::units_text(&units);
    assert!(text.contains("thread-a") && text.contains("thread-c"));
    assert!(!text.contains("thread-d"), "多出的只报个数：{text}");
    let call = Call {
        method: methods::SWITCH,
        params: json!({"root": ROOT}),
        done: "tui:git.done.switch",
        then: Then::Reload,
    };
    let mut overlay = GitOverlay::Repo(Box::new(panel()));
    overlay.occupied(call, &units);
    let retried = called(overlay.key(KeyCode::Enter));
    assert_eq!(retried.method, methods::SWITCH);
    assert_eq!(retried.params[fields::CONFIRMED], true);
}

#[test]
fn commit_form_sends_picked_paths_and_tab_drafts_a_message() {
    let mut panel = panel();
    // 第一行是改动 a.rs：取消勾选后只提交 b.rs。
    assert_eq!(
        panel.target(),
        Some(Target::Change("D:\\proj\\a.rs".to_owned()))
    );
    assert!(matches!(panel.key(KeyCode::Char(' ')), Action::Stay));
    assert!(matches!(panel.key(KeyCode::Char('c')), Action::Stay));
    let suggest = called(panel.key(KeyCode::Tab));
    assert_eq!(suggest.method, methods::SUGGEST);
    assert_eq!(suggest.then, Then::Suggest);
    assert_eq!(
        suggest.params[fields::REQUEST][request::MODEL_KEY],
        "model-a"
    );
    panel.accept(
        methods::SUGGEST,
        Then::Suggest,
        &json!({"message": "fix: x"}),
    );
    typed(&mut panel, "!");
    let commit = called(panel.key(KeyCode::Enter));
    assert_eq!(commit.method, methods::COMMIT);
    let body = &commit.params[fields::REQUEST];
    assert_eq!(body[request::MESSAGE], "fix: x!");
    assert_eq!(body[request::PATHS], json!(["D:\\proj\\b.rs"]));
    assert_eq!(body[request::MODE], values::COMMIT_NORMAL);
    assert_eq!(commit.params[fields::WORKSPACE], "ws-1");
}

#[test]
fn merge_abort_asks_first_then_sends_confirm() {
    let mut panel = panel();
    let mut merging = status();
    merging["operation"] = json!("conflicted");
    merging["conflicts"] = json!(["D:\\proj\\a.rs"]);
    panel.fill(Slot::Status, Ok(merging));
    assert!(matches!(panel.key(KeyCode::Char('a')), Action::Stay));
    assert!(panel.pending.is_some());
    assert!(matches!(panel.key(KeyCode::Char('n')), Action::Stay));
    assert!(panel.pending.is_none(), "n 作罢");
    panel.key(KeyCode::Char('a'));
    let call = called(panel.key(KeyCode::Char('y')));
    assert_eq!(call.method, methods::MERGE_ABORT);
    assert_eq!(call.params[fields::CONFIRM], true);
}

#[test]
fn conflicts_with_markers_ask_again_with_force() {
    let mut panel = panel();
    let call = called(panel.key(KeyCode::Char('x')));
    assert_eq!(call.method, methods::CANCEL);
    let said = panel.accept(
        methods::MARK_RESOLVED,
        Then::Resolve,
        &json!({"resolved": [], "withMarkers": ["D:\\proj\\a.rs"], "remaining": []}),
    );
    assert!(said.is_some());
    let forced = called(panel.key(KeyCode::Enter));
    assert_eq!(forced.method, methods::MARK_RESOLVED);
    assert_eq!(forced.params[fields::FORCE], true);
}

#[test]
fn branches_tab_switches_local_and_tracks_remote() {
    let mut panel = panel();
    panel.tab = Tab::Branches;
    panel.fill(
        Slot::Branches,
        Ok(json!({
            "current": "main",
            "local": [{"name": "main", "isCurrent": true}, {"name": "dev", "isCurrent": false}],
            "remote": [{"name": "origin/feat", "remote": "origin", "branch": "feat"}],
            "dirty": true,
        })),
    );
    assert!(
        matches!(panel.key(KeyCode::Enter), Action::Stay),
        "当前分支不切"
    );
    panel.key(KeyCode::Down);
    let switch = called(panel.key(KeyCode::Char('s')));
    let body = &switch.params[fields::REQUEST];
    assert_eq!(body[request::BRANCH], "dev");
    assert_eq!(body[request::CREATE], false);
    assert_eq!(body[request::DIRTY_STRATEGY], values::DIRTY_STASH);
    panel.key(KeyCode::Down);
    let track = called(panel.key(KeyCode::Enter));
    let body = &track.params[fields::REQUEST];
    assert_eq!(body[request::BRANCH], "feat");
    assert_eq!(body[request::TRACK], "origin/feat");
    assert_eq!(body[request::CREATE], true);
    panel.key(KeyCode::Char('m'));
    let merge = called(panel.key(KeyCode::Enter));
    assert_eq!(merge.method, methods::MERGE);
    assert_eq!(merge.params[fields::REQUEST][request::REMOTE], true);
    assert_eq!(merge.params[fields::REQUEST][request::STASH_FIRST], true);
}

#[test]
fn restorable_stash_shows_up_and_can_be_dropped() {
    let mut panel = panel();
    panel.accept(
        methods::SWITCH,
        Then::Reload,
        &json!({"branch": "dev", "stashed": true, "restorableStash": {"commit": "abc123", "branch": "main"}}),
    );
    assert_eq!(panel.target(), Some(Target::Stash("abc123".to_owned())));
    panel.key(KeyCode::Char('d'));
    let drop = called(panel.key(KeyCode::Enter));
    assert_eq!(drop.method, methods::STASH_DROP);
    assert_eq!(drop.params[fields::CONFIRM], true);
    panel.accept(methods::STASH_DROP, Then::Reload, &json!({"dropped": true}));
    assert!(panel.stash.is_none());
}

#[test]
fn worktree_tab_needs_the_capability() {
    let mut setup = setup();
    setup.worktree_on = false;
    let panel = GitPanel::new(setup);
    assert!(!panel.tabs().contains(&Tab::Worktrees));
    assert!(GitPanel::new(self::setup())
        .tabs()
        .contains(&Tab::Worktrees));
    assert_eq!(GIT_MERGE, "git.merge");
    assert_eq!(GIT_WORKTREE, "git.worktree");
}

#[test]
fn identity_is_name_and_email() {
    assert_eq!(
        split_identity("Ann Lee <ann@example.test>"),
        Some(("Ann Lee".to_owned(), "ann@example.test".to_owned()))
    );
    assert_eq!(split_identity("Ann"), None);
    assert_eq!(split_identity("<a@b>"), None);
}

#[test]
fn repo_changed_refreshes_only_the_watched_root() {
    let overlay = GitOverlay::Repo(Box::new(panel()));
    let event = crate::protocol::git::events::REPO_CHANGED;
    assert!(overlay.watches(event, &json!({"root": "d:/proj", "reason": "commit"})));
    assert!(!overlay.watches(event, &json!({"root": "D:\\other"})));
    let branches = GitOverlay::Branches(Box::new(BranchesPanel::new(
        "thread-1".to_owned(),
        Vec::new(),
        false,
    )));
    let changed = crate::protocol::git::events::BRANCHES_CHANGED;
    assert!(branches.watches(changed, &json!({"thread_id": "thread-1"})));
    assert!(!branches.watches(changed, &json!({"thread_id": "thread-2"})));
    assert!(!branches.watches(event, &json!({"root": ROOT})));
}

#[test]
fn assist_context_becomes_a_message() {
    let request = params::assist_request(&["a.rs".to_owned()], &[]);
    assert_eq!(request[request::SCENARIO], values::ASSIST_MERGE_CONFLICT);
    let message = params::assist_message(&json!({
        "scenario": "merge_conflict", "root": ROOT, "branch": "main", "conflicts": ["a.rs"], "files": [], "remotes": [],
    }));
    assert!(message.contains(ROOT) && message.contains("a.rs") && message.contains("main"));
}

fn branches_panel() -> BranchesPanel {
    let worker = Worker {
        id: "w1".to_owned(),
        name: "research".to_owned(),
        task: "look".to_owned(),
    };
    let mut panel = BranchesPanel::new("thread-1".to_owned(), vec![worker], true);
    panel.fill(Ok(json!({"branches": [
        {"name": "a", "kind": "task", "state": "open", "repo_key": "k", "commits": 2, "diff_stat": "1 file"},
        {"name": "integration", "kind": "integration", "state": "open", "repo_key": "k", "commits": 0, "diff_stat": ""},
    ]})));
    panel
}

#[test]
fn subagent_branch_writes_need_confirm() {
    let mut panel = branches_panel();
    assert!(matches!(panel.key(KeyCode::Char('d')), Action::Stay));
    assert!(!panel.view(THEME.glyphs()).footer.is_empty());
    let delete = called(panel.key(KeyCode::Enter));
    assert_eq!(delete.method, subagent_methods::BRANCH_DELETE);
    assert_eq!(delete.params[fields::CONFIRM], true);
    assert_eq!(delete.params[fields::THREAD_ID], "thread-1");
    panel.key(KeyCode::Char('S'));
    let merge = called(panel.key(KeyCode::Enter));
    assert_eq!(merge.params[fields::STRATEGY], values::STRATEGY_SQUASH);
    panel.key(KeyCode::Down);
    assert!(
        matches!(panel.key(KeyCode::Char('m')), Action::Stay),
        "集成分支不合并"
    );
    panel.key(KeyCode::Char('a'));
    let apply = called(panel.key(KeyCode::Enter));
    assert_eq!(apply.method, subagent_methods::INTEGRATION_APPLY);
    assert_eq!(apply.params[fields::CONFIRM], true);
}

fn chat_app(capabilities: Value) -> App {
    use crate::app::Screen;
    let mut app = App::new(
        None,
        THEME,
        std::sync::mpsc::channel(),
        crate::bridge::Fallback::Fail,
    );
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

#[test]
fn branches_panel_lists_only_finished_workers_of_the_open_thread() {
    use crate::app::{Overlay, ThreadRef};
    use crate::transcript::Block;
    let mut app = chat_app(json!([SUBAGENT_BRANCHES, SUBAGENT_REPORT_SAVE]));
    app.branches_open();
    assert!(app.overlay.is_none(), "没开对话不打开");
    app.thread = Some(ThreadRef {
        id: "thread-1".to_owned(),
        title: String::new(),
        workspace: None,
    });
    for (id, outcome) in [
        ("w1", Some((true, 1))),
        ("w2", None),
        ("w3", Some((false, 1))),
    ] {
        app.transcript.blocks.push(Block::Subagent {
            id: id.to_owned(),
            name: id.to_owned(),
            task: String::new(),
            started: std::time::Instant::now(),
            outcome,
        });
    }
    app.branches_open();
    let Some(Overlay::Git(mut panel)) = app.overlay.take() else {
        panic!("应打开面板");
    };
    assert!(matches!(panel.key(KeyCode::Tab), Action::Stay));
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows.len(), 1, "只列跑完且成功的子代理");
    assert_eq!(view.rows[0].left, "w1");
    // 没有 git 能力时 /git 只提示、不打开。
    app.git_open();
    assert!(app.overlay.is_none());
}

#[test]
fn diff_opens_in_the_panel_and_report_saves_with_a_title() {
    let mut panel = branches_panel();
    let diff = called(panel.key(KeyCode::Enter));
    assert_eq!(diff.then, Then::Diff);
    panel.accept(
        subagent_methods::BRANCH_DIFF,
        Then::Diff,
        &json!({"patch": "+a\n-b", "truncated": false}),
    );
    assert_eq!(panel.view(THEME.glyphs()).rows.len(), 2);
    assert!(
        matches!(panel.key(KeyCode::Esc), Action::Stay),
        "Esc 先回列表"
    );
    assert!(matches!(panel.key(KeyCode::Tab), Action::Stay));
    panel.key(KeyCode::Enter);
    let save = called(panel.key(KeyCode::Enter));
    assert_eq!(save.method, subagent_methods::REPORT_SAVE);
    assert_eq!(save.params[fields::WORKER_ID], "w1");
    assert_eq!(save.params[fields::TITLE], "research");
}
