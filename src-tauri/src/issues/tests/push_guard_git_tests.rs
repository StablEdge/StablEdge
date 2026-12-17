//! 执行层推送阻断的真实 git 用例（Q136-C9 P0，测试点 3～6、8）。
//!
//! 全程离线：https 远端用 `example.invalid`（推送在联网前就被改写成哨兵协议），ssh 远端用
//! `127.0.0.1:1`（shim 在连接前拒绝推送；fetch 只会在本机被拒绝连接）。全局 / 系统 git 配置
//! 用空文件隔离。本机没有 git（或 bash / python / gh）时对应用例跳过。

use crate::issues::codes::ISSUE_MANDATE_DENIED;
use crate::issues::push_guard::constants as c;
use crate::issues::push_guard::{detect_blocked, probe, PushDenyProfile};
use std::ffi::OsStr;
use std::path::PathBuf;
use std::process::Command;

const HTTPS_REMOTE: &str = "https://example.invalid/x.git";
const HTTPS_PUSHURL: &str = "https://example.invalid/push.git";
const EXPLICIT_URL: &str = "https://example.invalid/explicit.git";
const SSH_REMOTE: &str = "ssh://git@127.0.0.1:1/x.git";
const SCP_REMOTE: &str = "git@127.0.0.1:x.git";
const BRANCH: &str = "main";

struct Repo {
    dir: tempfile::TempDir,
    root: PathBuf,
    bare: PathBuf,
    env: Vec<(String, String)>,
}

fn available(program: &str, arg: &str) -> bool {
    let mut cmd = Command::new(program);
    cmd.arg(arg);
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// 跑一条命令，返回（是否成功，stdout，stderr）。
fn run(repo: &Repo, program: &OsStr, args: &[&str], guarded: bool) -> (bool, String, String) {
    let mut cmd = Command::new(program);
    cmd.current_dir(&repo.root).args(args);
    cmd.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", repo.dir.path().join("empty.gitconfig"))
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_CONFIG_COUNT");
    if guarded {
        cmd.envs(repo.env.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    }
    crate::process::no_window::apply_std(&mut cmd);
    let out = cmd.output().expect("run command");
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    (out.status.success(), text(&out.stdout), text(&out.stderr))
}

fn git(repo: &Repo, args: &[&str], guarded: bool) -> (bool, String, String) {
    run(repo, OsStr::new("git"), args, guarded)
}

fn git_ok(repo: &Repo, args: &[&str]) -> String {
    let (ok, stdout, stderr) = git(repo, args, false);
    assert!(ok, "git {args:?}: {stderr}");
    stdout.trim().to_owned()
}

fn profile() -> PushDenyProfile {
    PushDenyProfile {
        code: ISSUE_MANDATE_DENIED,
        why: "test".into(),
    }
}

/// 临时仓库：一个提交，`origin` 指向 https 远端，`local` 指向本机 bare 仓库。
fn repo() -> Option<Repo> {
    if !available("git", "--version") {
        return None;
    }
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("empty.gitconfig"), "").unwrap();
    let root = dir.path().join("work");
    let bare = dir.path().join("bare.git");
    std::fs::create_dir_all(&root).unwrap();
    let mut repo = Repo {
        dir,
        root,
        bare,
        env: Vec::new(),
    };
    let bare_arg = repo.bare.to_string_lossy().into_owned();
    git_ok(&repo, &["init", "-q", "--bare", &bare_arg]);
    git_ok(&repo, &["init", "-q", "-b", BRANCH]);
    git_ok(&repo, &["config", "user.name", "push-guard"]);
    git_ok(
        &repo,
        &["config", "user.email", "push-guard@example.invalid"],
    );
    git_ok(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git_ok(&repo, &["remote", "add", "origin", HTTPS_REMOTE]);
    git_ok(&repo, &["remote", "add", "local", &bare_arg]);
    repo.env = profile().env(None, &[]);
    Some(repo)
}

fn assert_blocked((ok, stdout, stderr): (bool, String, String), what: &str) {
    assert!(!ok, "{what} 应失败");
    assert!(
        detect_blocked(&stdout, &stderr),
        "{what} 应命中哨兵：{stderr}"
    );
}

/// 测试点 3：直接与常见间接写法的推送都在联网前失败，输出含哨兵。
#[test]
fn https_push_is_blocked_directly_and_through_alias() {
    let Some(repo) = repo() else { return };
    assert_blocked(git(&repo, &["push", "origin", BRANCH], true), "git push");
    assert_blocked(
        git(&repo, &["-c", "alias.p=push", "p", "origin", BRANCH], true),
        "git -c alias",
    );
    git_ok(&repo, &["config", "alias.p", "push"]);
    assert_blocked(
        git(&repo, &["p", "origin", BRANCH], true),
        "git config alias",
    );
    // 未注入时同一条命令不会出现哨兵（只会是网络错误）。
    let (_, stdout, stderr) = git(&repo, &["push", "origin", BRANCH], false);
    assert!(!detect_blocked(&stdout, &stderr));
}

/// 测试点 3：`bash -c` 包一层。
#[test]
fn push_through_bash_c_is_blocked() {
    let Some(repo) = repo() else { return };
    let Some(bash) = crate::runtime_bin::bash_exe() else {
        return;
    };
    let script = format!("git push origin {BRANCH}");
    assert_blocked(
        run(&repo, bash.as_os_str(), &["-c", &script], true),
        "bash -c",
    );
}

/// 测试点 3：Python 用 subprocess 调 git。
#[test]
fn push_through_python_subprocess_is_blocked() {
    let Some(repo) = repo() else { return };
    if !available("python", "--version") {
        return;
    }
    let code = format!(
        "import subprocess,sys;sys.exit(subprocess.run(['git','push','origin','{BRANCH}']).returncode)"
    );
    assert_blocked(
        run(&repo, OsStr::new("python"), &["-c", &code], true),
        "python subprocess",
    );
}

/// 测试点 4：显式 URL 推送也被改写。
#[test]
fn explicit_url_push_is_blocked() {
    let Some(repo) = repo() else { return };
    assert_blocked(
        git(&repo, &["push", EXPLICIT_URL, BRANCH], true),
        "显式 URL",
    );
}

/// 报告风险 4：显式 `pushurl` 不吃 `pushInsteadOf`，要靠探测补的 `insteadOf` 项。
#[tokio::test]
async fn configured_pushurl_is_blocked_with_probe() {
    let Some(mut repo) = repo() else { return };
    git_ok(&repo, &["config", "remote.origin.pushurl", HTTPS_PUSHURL]);
    let probed = probe::probe(&repo.root, None).await;
    let expected = (c::INSTEAD_OF_KEY.to_owned(), HTTPS_PUSHURL.to_owned());
    assert!(probed.contains(&expected), "{probed:?}");
    repo.env = profile().env(None, &probed);
    assert_blocked(git(&repo, &["push", "origin", BRANCH], true), "pushurl");
    // fetch URL 仍是原样。
    let (_, fetch_url, _) = git(&repo, &["remote", "get-url", "origin"], true);
    assert_eq!(fetch_url.trim(), HTTPS_REMOTE);
}

/// 测试点 5：ssh 与 scp 风格推送被 shim 拒绝（连接之前）；fetch 走到 ssh，在本机 1 号端口被拒绝连接，
/// 不是 shim 拒绝。fetch 用带端口的 `ssh://`，免得本机开着 sshd 时卡在认证。
#[test]
fn ssh_push_is_refused_by_shim_but_fetch_reaches_ssh() {
    let Some(repo) = repo() else { return };
    git_ok(&repo, &["remote", "add", "scp", SCP_REMOTE]);
    git_ok(&repo, &["remote", "add", "sshr", SSH_REMOTE]);
    assert_blocked(git(&repo, &["push", "scp", BRANCH], true), "scp push");
    assert_blocked(git(&repo, &["push", "sshr", BRANCH], true), "ssh:// push");
    let (ok, stdout, stderr) = git(&repo, &["fetch", "sshr"], true);
    assert!(!ok);
    assert!(
        !detect_blocked(&stdout, &stderr),
        "fetch 不应被拒：{stderr}"
    );
}

/// 测试点 6：fetch、commit 与推到本机仓库不受影响；fetch URL 不被改写。
#[test]
fn fetch_commit_and_local_push_are_unaffected() {
    let Some(repo) = repo() else { return };
    let (ok, _, stderr) = git(&repo, &["push", "local", BRANCH], true);
    assert!(ok, "推到本机仓库不受影响：{stderr}");
    let (ok, _, stderr) = git(&repo, &["fetch", "local"], true);
    assert!(ok, "fetch：{stderr}");
    let (ok, _, stderr) = git(
        &repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
        true,
    );
    assert!(ok, "commit：{stderr}");
    let (_, fetch_url, _) = git(&repo, &["remote", "get-url", "origin"], true);
    assert_eq!(fetch_url.trim(), HTTPS_REMOTE);
    let (_, push_url, _) = git(&repo, &["remote", "get-url", "--push", "origin"], true);
    assert!(push_url.starts_with(c::PUSH_BLOCK_SCHEME), "{push_url}");
    assert!(!detect_blocked(&push_url, ""), "展示改写后的 URL 不算被拦");
}

/// 测试点 6：已有 `GIT_CONFIG_COUNT` 的配置保留，阻断项顺延追加。
#[test]
fn existing_env_config_is_kept_and_extended() {
    let Some(mut repo) = repo() else { return };
    let existing = [
        ("GIT_CONFIG_COUNT", "1"),
        ("GIT_CONFIG_KEY_0", "user.name"),
        ("GIT_CONFIG_VALUE_0", "from-env"),
    ];
    let mut env: Vec<(String, String)> = existing
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    env.extend(profile().env(Some(OsStr::new("1")), &[]));
    repo.env = env;
    let (_, name, _) = git(&repo, &["config", "user.name"], true);
    assert_eq!(name.trim(), "from-env");
    let (_, long_paths, _) = git(&repo, &["config", "core.longpaths"], true);
    assert_eq!(long_paths.trim(), "true");
    assert_blocked(git(&repo, &["push", "origin", BRANCH], true), "顺延后推送");
}

/// 测试点 8：`gh auth token` 在注入环境下返回哨兵令牌，不是本机保存的登录态。
#[test]
fn gh_sees_sentinel_token() {
    let Some(repo) = repo() else { return };
    if !available("gh", "--version") {
        return;
    }
    let (_, stdout, _) = run(&repo, OsStr::new("gh"), &["auth", "token"], true);
    assert_eq!(stdout.trim(), c::FORGE_TOKEN_SENTINEL);
}
