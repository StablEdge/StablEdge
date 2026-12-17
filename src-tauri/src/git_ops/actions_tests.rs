//! 提交 / 身份 / 推送 / 推送地址的真实仓库测试。

use super::*;
use crate::git_ops::codes;
use crate::git_ops::commit::CommitMode;
use crate::git_ops::push::PushOutcome;
use crate::git_ops::push_report::PushUrlStatus;
use crate::git_ops::test_support::*;

fn commit_request(paths: Vec<String>, message: &str) -> GitCommitRequest {
    GitCommitRequest {
        paths,
        message: message.to_string(),
        mode: CommitMode::Normal,
    }
}

fn push_request(set_upstream: bool) -> GitPushRequest {
    GitPushRequest {
        remote: None,
        set_upstream,
        url: None,
    }
}

#[tokio::test]
async fn commit_only_includes_selected_paths_and_keeps_external_staging() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    std::fs::write(fx.mine.join("app.txt"), "changed\n").unwrap();
    std::fs::write(fx.mine.join("staged.txt"), "staged elsewhere\n").unwrap();
    git(&fx.mine, &["add", "staged.txt"]);
    std::fs::write(fx.mine.join("new.txt"), "brand new\n").unwrap();
    std::fs::write(fx.mine.join("debug.log"), "noise\n").unwrap();
    let message = "feat: 登录页\n\n说明 \"引号\" 和 'quote'\n#123 保留井号行";
    let paths = vec![abs(&fx.mine, "app.txt"), abs(&fx.mine, "new.txt")];

    let done = commit(
        &fx.mine,
        &fx.allowed(),
        &commit_request(paths, message),
        None,
    )
    .await
    .expect("commit");

    assert_eq!(done.branch.as_deref(), Some("main"));
    let files = git(&fx.mine, &["show", "--name-only", "--format=", "HEAD"]);
    assert_eq!(
        files.lines().collect::<Vec<_>>(),
        vec!["app.txt", "new.txt"]
    );
    assert_eq!(git(&fx.mine, &["log", "-1", "--format=%B"]), message);
    assert_eq!(
        git(&fx.mine, &["diff", "--cached", "--name-only"]),
        "staged.txt"
    );
    assert!(git(&fx.mine, &["status", "--porcelain"]).contains("?? debug.log"));
}

#[tokio::test]
async fn rename_commit_includes_both_paths() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    git(&fx.mine, &["mv", "app.txt", "renamed.txt"]);
    commit(
        &fx.mine,
        &fx.allowed(),
        &commit_request(vec![abs(&fx.mine, "renamed.txt")], "rename"),
        None,
    )
    .await
    .expect("commit rename");
    assert_eq!(git(&fx.mine, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn commit_reports_nothing_hook_failure_and_rejects_outside_paths() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    let unchanged = commit(
        &fx.mine,
        &fx.allowed(),
        &commit_request(vec![abs(&fx.mine, "app.txt")], "noop"),
        None,
    )
    .await
    .expect_err("nothing to commit");
    assert_eq!(unchanged.code, codes::NOTHING_TO_COMMIT);

    let outside = commit(
        &fx.mine,
        &fx.allowed(),
        &commit_request(vec![abs(&fx.other, "app.txt")], "x"),
        None,
    )
    .await
    .expect_err("outside");
    assert_eq!(outside.code, crate::git_status::codes::PATH_NOT_ALLOWED);

    failing_hook(&fx.mine, "pre-commit", "lint exploded");
    std::fs::write(fx.mine.join("app.txt"), "changed\n").unwrap();
    std::fs::write(fx.mine.join("added.txt"), "x\n").unwrap();
    let paths = vec![abs(&fx.mine, "app.txt"), abs(&fx.mine, "added.txt")];
    let hook = commit(&fx.mine, &fx.allowed(), &commit_request(paths, "x"), None)
        .await
        .expect_err("hook");
    assert_eq!(hook.code, codes::HOOK_FAILED);
    assert!(hook.message.contains("lint exploded"), "{}", hook.message);
    // 失败后撤回本次 add：新文件回到未跟踪。
    assert!(git(&fx.mine, &["status", "--porcelain"]).contains("?? added.txt"));
}

#[tokio::test]
async fn identity_get_and_set_local() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    let before = identity_get(&fx.mine, &fx.allowed()).await.unwrap();
    assert_eq!(
        before.source,
        crate::git_ops::identity::GitIdentitySource::Local
    );
    let input = GitIdentityInput {
        name: "StablEdge Agent".to_string(),
        email: "agent@example.invalid".to_string(),
        scope: crate::git_ops::GitIdentityScope::Local,
    };
    let after = identity_set(&fx.mine, &fx.allowed(), &input).await.unwrap();
    assert!(after.placeholder);
    assert_eq!(after.email.as_deref(), Some("agent@example.invalid"));
}

#[tokio::test]
async fn push_publishes_then_detects_behind_and_pushes_commits() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "-b", "feature"]);
    commit_file(&fx.mine, "f.txt", "f\n", "feature");
    let no_upstream = push(&fx.mine, &fx.allowed(), &push_request(false))
        .await
        .expect_err("needs publish");
    assert_eq!(no_upstream.code, codes::NO_UPSTREAM);
    let published = push(&fx.mine, &fx.allowed(), &push_request(true))
        .await
        .expect("publish");
    assert_eq!(published.remote, "origin");
    assert_eq!(
        published.tracking.upstream.as_deref(),
        Some("origin/feature")
    );

    git(&fx.mine, &["checkout", "main"]);
    commit_file(&fx.other, "app.txt", "remote\n", "remote change");
    git(&fx.other, &["push"]);
    commit_file(&fx.mine, "mine.txt", "m\n", "mine");
    let behind = push(&fx.mine, &fx.allowed(), &push_request(false))
        .await
        .expect_err("behind");
    assert_eq!(behind.code, codes::BEHIND_UPSTREAM);

    git(&fx.mine, &["pull", "--no-rebase", "--no-edit"]);
    let pushed = push(&fx.mine, &fx.allowed(), &push_request(false))
        .await
        .expect("push");
    assert_eq!(pushed.outcome, PushOutcome::Ok);
    assert!(pushed.commits >= 1);
    assert_eq!(pushed.results[0].status, PushUrlStatus::Pushed);
}

#[tokio::test]
async fn push_urls_keep_original_and_report_per_url() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    let mirror = bare(fx.dir.path(), "mirror.git");
    let mirror_url = mirror.to_string_lossy().to_string();
    let added = push_url_add(&fx.mine, &fx.allowed(), "origin", &mirror_url)
        .await
        .expect("add push url");
    assert_eq!(
        added.push_urls.len(),
        2,
        "原 url 必须保留为推送地址: {added:?}"
    );

    let bad = push_url_add(
        &fx.mine,
        &fx.allowed(),
        "origin",
        "https://u:p@example.com/a.git",
    )
    .await
    .expect_err("password url");
    assert_eq!(bad.code, codes::INVALID_URL);

    let missing = fx
        .dir
        .path()
        .join("missing.git")
        .to_string_lossy()
        .to_string();
    push_url_add(&fx.mine, &fx.allowed(), "origin", &missing)
        .await
        .expect("add missing");
    commit_file(&fx.mine, "x.txt", "x\n", "x");
    let partial = push(&fx.mine, &fx.allowed(), &push_request(false))
        .await
        .expect("partial is not an error");
    assert_eq!(partial.outcome, PushOutcome::Partial, "{partial:?}");
    assert_eq!(partial.results.iter().filter(|r| r.ok).count(), 2);

    push_url_remove(&fx.mine, &fx.allowed(), "origin", &partial.results[2].url)
        .await
        .expect("remove missing");
    let back = push_url_remove(&fx.mine, &fx.allowed(), "origin", &added.push_urls[1])
        .await
        .expect("remove mirror");
    assert_eq!(back.push_urls.len(), 1);
    let raw = git_raw(&fx.mine, &["config", "--get-all", "remote.origin.pushurl"]);
    assert!(!raw.status.success(), "只剩原地址时应清掉 pushurl");
}

#[tokio::test]
async fn remote_add_validates_name_and_url() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    let url = fx.remote.to_string_lossy().to_string();
    let dup = remote_add(&fx.mine, &fx.allowed(), "origin", &url)
        .await
        .expect_err("exists");
    assert_eq!(dup.code, codes::INVALID_REF);
    let added = remote_add(&fx.mine, &fx.allowed(), "backup", &url)
        .await
        .expect("add");
    assert_eq!(added.remote, "backup");
}

#[test]
fn cancel_without_running_operation_is_noop() {
    let dir = tempfile::tempdir().unwrap();
    let response = cancel(dir.path(), &[dir.path().to_path_buf()]).unwrap();
    assert!(!response.cancelled);
}
