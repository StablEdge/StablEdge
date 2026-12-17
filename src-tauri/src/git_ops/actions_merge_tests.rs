//! 合并 / 冲突 / 进行中状态的真实仓库测试。

use super::*;
use crate::git_ops::activity::Gate;
use crate::git_ops::codes;
use crate::git_ops::commit::CommitMode;
use crate::git_ops::merge::MergeOutcome;
use crate::git_ops::test_support::*;
use crate::git_status::op_state::GitOperation;

fn merge_request(branch: &str) -> GitMergeRequest {
    GitMergeRequest {
        branch: branch.to_string(),
        remote: false,
        stash_first: false,
    }
}

/// main 与 feature 都改了 app.txt 的同一行。
fn conflicting(fx: &Fixture) {
    git(&fx.mine, &["checkout", "main"]);
    git(&fx.mine, &["checkout", "-b", "feature"]);
    commit_file(&fx.mine, "app.txt", "feature\n", "feature");
    git(&fx.mine, &["checkout", "main"]);
    commit_file(&fx.mine, "app.txt", "main\n", "main");
}

async fn status(fx: &Fixture) -> crate::git_status::GitStatusResponse {
    crate::git_status::load_git_status(&fx.mine, &fx.allowed())
        .await
        .unwrap()
}

#[tokio::test]
async fn merge_fast_forward_up_to_date_and_dirty_tree() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    git(&fx.mine, &["checkout", "-b", "feature"]);
    commit_file(&fx.mine, "f.txt", "f\n", "feature");
    git(&fx.mine, &["checkout", "main"]);
    let allowed = fx.allowed();

    std::fs::write(fx.mine.join("app.txt"), "dirty\n").unwrap();
    let dirty = merge(
        &fx.mine,
        &allowed,
        &merge_request("feature"),
        Gate::open(),
        None,
    )
    .await
    .expect_err("dirty");
    assert_eq!(dirty.code, codes::DIRTY_TREE);
    let mut stash_first = merge_request("feature");
    stash_first.stash_first = true;
    let ff = merge(&fx.mine, &allowed, &stash_first, Gate::open(), None)
        .await
        .expect("ff");
    assert_eq!(ff.outcome, MergeOutcome::FastForward);
    assert!(ff.stashed);
    assert!(ff.restorable_stash.is_some());

    let again = merge(
        &fx.mine,
        &allowed,
        &merge_request("feature"),
        Gate::open(),
        None,
    )
    .await
    .expect("up to date");
    assert_eq!(again.outcome, MergeOutcome::UpToDate);
    let missing = merge(
        &fx.mine,
        &allowed,
        &merge_request("nope"),
        Gate::open(),
        None,
    )
    .await
    .expect_err("missing");
    assert_eq!(missing.code, codes::INVALID_REF);
}

#[tokio::test]
async fn conflict_enters_merging_and_blocks_other_writes() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    conflicting(&fx);
    let allowed = fx.allowed();
    let result = merge(
        &fx.mine,
        &allowed,
        &merge_request("feature"),
        Gate::open(),
        None,
    )
    .await
    .expect("conflict is a result");
    assert_eq!(result.outcome, MergeOutcome::Conflict);
    assert_eq!(result.conflicts.len(), 1);

    let state = status(&fx).await;
    assert_eq!(state.operation, GitOperation::Merging);
    assert_eq!(state.conflicts.len(), 1);

    let push = push(
        &fx.mine,
        &allowed,
        &GitPushRequest {
            remote: None,
            set_upstream: false,
            url: None,
        },
    )
    .await
    .expect_err("push blocked");
    assert_eq!(push.code, codes::OPERATION_IN_PROGRESS);
    let pull = crate::git_ops::workflow::pull(
        &fx.mine,
        &allowed,
        crate::git_ops::sync::PullMode::FfOnly,
        Gate::open(),
    )
    .await
    .expect_err("pull blocked");
    assert_eq!(pull.code, codes::OPERATION_IN_PROGRESS);
    let normal = commit(
        &fx.mine,
        &allowed,
        &GitCommitRequest {
            paths: vec![abs(&fx.mine, "app.txt")],
            message: "x".into(),
            mode: CommitMode::Normal,
        },
        None,
    )
    .await
    .expect_err("normal commit blocked");
    assert_eq!(normal.code, codes::OPERATION_IN_PROGRESS);

    // 仍含冲突标记：先返回给前端确认，不写入。
    let marked = mark_resolved(&fx.mine, &allowed, &[abs(&fx.mine, "app.txt")], false)
        .await
        .unwrap();
    assert_eq!(marked.with_markers.len(), 1);
    assert_eq!(marked.remaining.len(), 1);
    let merge_mode = GitCommitRequest {
        paths: Vec::new(),
        message: String::new(),
        mode: CommitMode::Merge,
    };
    let early = commit(&fx.mine, &allowed, &merge_mode, None)
        .await
        .expect_err("conflicts remain");
    assert_eq!(early.code, codes::OPERATION_IN_PROGRESS);

    std::fs::write(fx.mine.join("app.txt"), "resolved\n").unwrap();
    let resolved = mark_resolved(&fx.mine, &allowed, &[abs(&fx.mine, "app.txt")], false)
        .await
        .unwrap();
    assert!(resolved.remaining.is_empty());
    let done = commit(&fx.mine, &allowed, &merge_mode, None)
        .await
        .expect("finish merge with MERGE_MSG");
    assert!(!done.commit.is_empty());
    assert_eq!(status(&fx).await.operation, GitOperation::None);
    assert!(git(&fx.mine, &["log", "-1", "--format=%s"]).contains("Merge branch 'feature'"));
}

#[tokio::test]
async fn abort_returns_to_pre_merge_state() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    conflicting(&fx);
    let allowed = fx.allowed();
    let before = git(&fx.mine, &["rev-parse", "HEAD"]);
    let not_merging = merge_abort(&fx.mine, &allowed, Gate::open())
        .await
        .expect_err("nothing to abort");
    assert_eq!(not_merging.code, codes::OPERATION_IN_PROGRESS);
    merge(
        &fx.mine,
        &allowed,
        &merge_request("feature"),
        Gate::open(),
        None,
    )
    .await
    .unwrap();
    let aborted = merge_abort(&fx.mine, &allowed, Gate::open()).await.unwrap();
    assert!(aborted.aborted);
    assert_eq!(git(&fx.mine, &["rev-parse", "HEAD"]), before);
    assert_eq!(git(&fx.mine, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn external_rebase_marker_is_recognized_and_blocks_writes() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    git(&fx.mine, &["checkout", "main"]);
    std::fs::create_dir(fx.mine.join(".git").join("rebase-merge")).unwrap();
    let state = status(&fx).await;
    assert_eq!(state.operation, GitOperation::External);
    let blocked = merge(
        &fx.mine,
        &fx.allowed(),
        &merge_request("main"),
        Gate::open(),
        None,
    )
    .await
    .expect_err("blocked");
    assert_eq!(blocked.code, codes::OPERATION_IN_PROGRESS);
}

#[tokio::test]
async fn assist_context_lists_relative_conflicts_without_credentials() {
    if !git_available() {
        return;
    }
    let fx = fixture();
    conflicting(&fx);
    merge(
        &fx.mine,
        &fx.allowed(),
        &merge_request("feature"),
        Gate::open(),
        None,
    )
    .await
    .unwrap();
    let request = crate::git_ops::assist::GitAssistRequest {
        scenario: crate::git_ops::assist::GitAssistScenario::MergeConflict,
        detail: Some("see https://bob:secret@example.com/x".to_string()),
        files: Vec::new(),
        extra: Vec::new(),
    };
    let ctx = assist_context(&fx.mine, &fx.allowed(), &request)
        .await
        .unwrap();
    assert_eq!(ctx.conflicts, vec!["app.txt".to_string()]);
    assert_eq!(ctx.operation, GitOperation::Merging);
    assert!(ctx.merge_title.unwrap().contains("feature"));
    assert!(!ctx.detail.unwrap().contains("secret"));
}
