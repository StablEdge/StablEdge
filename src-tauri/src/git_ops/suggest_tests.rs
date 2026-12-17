use super::*;
use crate::git_ops::test_support::{abs, commit_file, fixture, git, git_available};

fn request(kind: GitSuggestKind, paths: Vec<String>, target: Option<&str>) -> GitSuggestRequest {
    GitSuggestRequest {
        kind,
        paths,
        target: target.map(str::to_string),
        model_key: "model-a".to_string(),
        ui_locale: "zh-CN".to_string(),
    }
}

#[tokio::test]
async fn commit_material_filters_sensitive_and_binary_files() {
    if !git_available() {
        return;
    }
    let f = fixture();
    commit_file(&f.mine, "lib.txt", "one\n", "feat: base lib");
    std::fs::write(f.mine.join("lib.txt"), "one\ntwo\n").unwrap();
    std::fs::write(f.mine.join("new.txt"), "fresh line\n").unwrap();
    std::fs::write(f.mine.join(".env"), "API_KEY=very-secret\n").unwrap();
    std::fs::write(f.mine.join("blob.bin"), [0u8, 1, 2, 0]).unwrap();
    let paths = ["lib.txt", "new.txt", ".env", "blob.bin"]
        .iter()
        .map(|p| abs(&f.mine, p))
        .collect();
    let ctx = RepoCtx::open(&f.mine).unwrap();
    let material = collect(&ctx, &request(GitSuggestKind::Commit, paths, None))
        .await
        .unwrap();
    assert_eq!(material.kind, gc::KIND_COMMIT);
    assert!(material.diff.contains("+two"));
    assert!(material.diff.contains("+fresh line"));
    assert!(!material.diff.contains("very-secret"));
    assert_eq!(material.names_only, vec![".env", "blob.bin"]);
    assert!(material
        .recent_subjects
        .contains(&"feat: base lib".to_string()));
    assert!(!material.truncated);
}

#[tokio::test]
async fn commit_material_rejects_empty_and_outside_paths() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let ctx = RepoCtx::open(&f.mine).unwrap();
    let empty = collect(&ctx, &request(GitSuggestKind::Commit, vec![], None)).await;
    assert_eq!(empty.unwrap_err().code, codes::NOTHING_TO_COMMIT);
    let outside = abs(f.dir.path(), "elsewhere.txt");
    let err = collect(&ctx, &request(GitSuggestKind::Commit, vec![outside], None)).await;
    assert!(err.is_err());
    let mut bad_model = request(GitSuggestKind::Commit, vec![abs(&f.mine, "app.txt")], None);
    bad_model.model_key = "  ".to_string();
    assert_eq!(
        collect(&ctx, &bad_model).await.unwrap_err().code,
        codes::SUGGEST_FAILED
    );
}

#[tokio::test]
async fn merge_request_material_lists_branch_commits() {
    if !git_available() {
        return;
    }
    let f = fixture();
    git(&f.mine, &["checkout", "-b", "feature/x"]);
    commit_file(&f.mine, "x.txt", "x\n", "feat: add x");
    let ctx = RepoCtx::open(&f.mine).unwrap();
    let material = collect(
        &ctx,
        &request(GitSuggestKind::MergeRequest, vec![], Some("main")),
    )
    .await
    .unwrap();
    assert_eq!(material.kind, gc::KIND_MERGE_REQUEST);
    assert_eq!(material.commits, vec!["feat: add x"]);
    assert!(material.diff.contains("x.txt"));
    let missing = collect(
        &ctx,
        &request(GitSuggestKind::MergeRequest, vec![], Some("nope")),
    )
    .await;
    assert_eq!(missing.unwrap_err().code, codes::SUGGEST_FAILED);
}

const GENERATION: u64 = 4;

/// 假 sidecar：只在起草路由上回 `body`，其余 404。返回的夹具要留着。
fn serve(body: &'static str) -> crate::sidecar::pipe::fake_http::FakeSidecar {
    use crate::sidecar::pipe::fake_http::{self, FakeResponse};
    const NOT_FOUND: u16 = 404;
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    fake_http::serve(GENERATION, move |request| {
        if request.method == "POST" && request.path == gc::SIDECAR_PATH {
            FakeResponse::ok_json(&body)
        } else {
            FakeResponse::status(NOT_FOUND)
        }
    })
}

fn material() -> SuggestMaterial {
    SuggestMaterial {
        kind: gc::KIND_COMMIT,
        model_key: "m".to_string(),
        ui_locale: "en-US".to_string(),
        diff: String::new(),
        names_only: vec![".env".to_string()],
        commits: Vec::new(),
        recent_subjects: Vec::new(),
        conventions: Vec::new(),
        truncated: true,
    }
}

#[tokio::test]
async fn sidecar_reply_is_mapped() {
    let _sidecar = serve(r#"{"success":true,"data":{"message":"  feat: x  "}}"#);
    let ok = request_suggestion(GENERATION, material()).await.unwrap();
    assert_eq!(ok.message, "feat: x");
    assert!(ok.truncated);
    assert_eq!(ok.names_only, vec![".env"]);

    let _sidecar = serve(r#"{"success":false,"error":"model down"}"#);
    let err = request_suggestion(GENERATION, material())
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::SUGGEST_FAILED);
    assert!(err.message.contains("model down"));
}
