//! shell 路由的执行层推送阻断接入（Q136-C9 P0，测试点 7）：受约束会话的 oneshot 被注入阻断环境，
//! 间接推送命中哨兵后补走 `gate::guard(PushPr)`：任务转「等我审」、审计有 escalation、
//! 返回 `ISSUE_MANDATE_DENIED` 并附原始输出。普通会话不注入、不拦。全程离线。

use super::{check_output, inject_for};
use crate::issues::codes::ISSUE_MANDATE_DENIED;
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueCreateInput, IssueStatus};
use crate::issues::push_guard::constants as c;
use crate::issues::{audit, lifecycle, rows, store};
use crate::security::error::SecurityError;
use crate::security::exec::OneshotOutput;
use std::path::Path;

const AGENT: &str = "thread-push-guard-agent";
const REMOTE: &str = "https://example.invalid/x.git";
/// 用 git alias 推送：命令分档认不出，只有执行层能拦。
const ALIAS_PUSH: &[&str] = &["-c", "alias.p=push", "p", "origin", "HEAD"];

fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// 全局 / 系统 git 配置用空文件隔离（`root/empty.gitconfig`），免得本机的签名、改写规则干扰。
fn git_ok(cwd: &Path, args: &[&str]) {
    let root = cwd.parent().expect("repo under root");
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(cwd)
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", root.join("empty.gitconfig"))
        .env_remove("GIT_CONFIG_COUNT");
    crate::process::no_window::apply_std(&mut cmd);
    let out = cmd.output().expect("git");
    assert!(out.status.success(), "git {args:?}");
}

/// 任务库里有一条派给 [`AGENT`] 的 open 任务（默认档 Commit），`user.db` 登记 AGENT。
fn constrained_root() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = store::open(dir.path()).unwrap();
    let input = IssueCreateInput {
        title: "修登录".into(),
        description: "登录页报错".into(),
        acceptance: "能登录".into(),
        priority: 1,
        due_at: None,
        assignee_kind: AssigneeKind::Agent,
        assignee_thread_id: Some(AGENT.into()),
        workspace_uuid: None,
        reviewer_kind: None,
        reviewer_thread_id: None,
        max_tier: None,
        merge_on_accept: false,
        links: Vec::new(),
        source: None,
        issue_type: None,
        sync_routes: Vec::new(),
        model_key: None,
    };
    let issue = lifecycle::create(&mut conn, &input, &Policy::current(), store::now_ms()).unwrap();
    let users = crate::storage::db::open_user_db(dir.path()).unwrap();
    users
        .execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
            [AGENT],
        )
        .unwrap();
    (dir, issue.id)
}

/// 临时仓库：一个提交，`origin` 指向不存在的 https 远端。
fn work_repo(root: &Path) -> std::path::PathBuf {
    let repo = root.join("work");
    std::fs::create_dir_all(&repo).unwrap();
    git_ok(&repo, &["init", "-q"]);
    git_ok(&repo, &["config", "user.name", "push-guard"]);
    git_ok(
        &repo,
        &["config", "user.email", "push-guard@example.invalid"],
    );
    git_ok(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git_ok(&repo, &["remote", "add", "origin", REMOTE]);
    repo
}

fn command(root: &Path, repo: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("git");
    cmd.current_dir(repo)
        .args(ALIAS_PUSH)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", root.join("empty.gitconfig"))
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_CONFIG_COUNT");
    crate::process::no_window::apply_tokio(&mut cmd);
    cmd
}

async fn output(cmd: &mut tokio::process::Command) -> OneshotOutput {
    let out = cmd.output().await.expect("run git");
    OneshotOutput {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        exit_code: out.status.code().unwrap_or(-1),
        truncated: false,
    }
}

fn path_env() -> std::ffi::OsString {
    std::env::var_os(crate::runtime_bin::ENV_PATH).unwrap_or_default()
}

#[tokio::test]
async fn constrained_indirect_push_is_blocked_and_escalated() {
    if !git_available() {
        return;
    }
    let (dir, issue_id) = constrained_root();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join("empty.gitconfig"), "").unwrap();
    let repo = work_repo(&root);
    let mut cmd = command(&root, &repo);
    let thread = Some(AGENT);
    let profile = inject_for(root.clone(), thread, &repo, &path_env(), &mut cmd).await;
    assert_eq!(profile.as_ref().map(|p| p.code), Some(ISSUE_MANDATE_DENIED));
    let out = output(&mut cmd).await;
    assert_ne!(out.exit_code, 0);

    let command_text = format!("git {}", ALIAS_PUSH.join(" "));
    let result = check_output(root.clone(), thread, profile.as_ref(), &command_text, &out).await;
    let Err(SecurityError::Unauthorized(message)) = result else {
        panic!("应以 Unauthorized 拒绝");
    };
    assert!(message.starts_with(ISSUE_MANDATE_DENIED), "{message}");
    assert!(
        message.contains(c::PUSH_BLOCK_SCHEME),
        "附原始输出：{message}"
    );

    let conn = store::open(&root).unwrap();
    let record = rows::get(&conn, &issue_id, store::now_ms()).unwrap().record;
    assert_eq!(record.status, IssueStatus::AwaitingReview, "转「等我审」");
    let escalations = audit::count(&conn, &issue_id, audit::KIND_ESCALATION).unwrap();
    assert!(escalations >= 1);
}

#[tokio::test]
async fn unconstrained_session_is_not_injected_or_blocked() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join("empty.gitconfig"), "").unwrap();
    let repo = work_repo(&root);
    let mut cmd = command(&root, &repo);
    let thread = Some(AGENT);
    let profile = inject_for(root.clone(), thread, &repo, &path_env(), &mut cmd).await;
    assert!(profile.is_none(), "没有任务库的会话不注入");
    let injected = cmd
        .as_std()
        .get_envs()
        .any(|(key, _)| key == c::ENV_GIT_SSH_COMMAND);
    assert!(!injected);
    let out = output(&mut cmd).await;
    assert!(check_output(root, thread, None, "git push", &out)
        .await
        .is_ok());
}
