//! 各平台接口映射测试：创建仓库、已存在、合并请求查找 / 创建、CI 汇总；以及经真实
//! git 仓库远端选账号的端到端流程。

use serde_json::json;

use super::accounts::api_for;
use super::codes;
use super::tests::{assert_no_token, fixture, seed, Fixture};
use super::tests_mock::{json as reply, MockServer};
use super::types::{
    ForgeCiState, ForgeCloneProtocol, ForgePlatform, ForgeVisibility, MergeRequestDraft,
    RepoCreateSpec,
};
use super::workflow;

fn spec(namespace: Option<&str>, protocol: ForgeCloneProtocol) -> RepoCreateSpec {
    RepoCreateSpec {
        namespace: namespace.map(str::to_string),
        name: "app".into(),
        visibility: ForgeVisibility::Private,
        protocol,
    }
}

fn github_repo() -> serde_json::Value {
    json!({
        "full_name": "alice/app",
        "html_url": "https://github.com/alice/app",
        "clone_url": "https://github.com/alice/app.git",
        "ssh_url": "git@github.com:alice/app.git",
        "default_branch": "main",
    })
}

async fn setup(platform: ForgePlatform, host: &str, login: &str) -> (MockServer, Fixture) {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    seed(&fx, platform, host, login);
    (server, fx)
}

#[tokio::test]
async fn github_create_personal_repo_is_private_and_uninitialized() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    server.on("POST", "/user/repos", vec![reply(201, github_repo())]);
    let account = fx.store.find("github/github.com/alice").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let info = api
        .create_repo("alice", &spec(Some("alice"), ForgeCloneProtocol::Ssh))
        .await
        .unwrap();
    assert!(info.created);
    assert_eq!(info.remote_url, "git@github.com:alice/app.git");
    assert_eq!(info.https_url, "https://github.com/alice/app.git");
    let body = &server.hits_to("POST", "/user/repos")[0].body;
    assert_eq!(body["private"], json!(true));
    assert_eq!(body["auto_init"], json!(false));
    assert_no_token(&serde_json::to_string(&info).unwrap());
}

#[tokio::test]
async fn github_org_repo_exists_maps_to_repo_exists() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    server
        .on(
            "POST",
            "/orgs/acme/repos",
            vec![reply(422, json!({"message": "name already exists"}))],
        )
        .on("GET", "/repos/acme/app", vec![reply(200, github_repo())]);
    let account = fx.store.find("github/github.com/alice").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let err = api
        .create_repo("alice", &spec(Some("acme"), ForgeCloneProtocol::Https))
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::REPO_EXISTS);
    let existing = api
        .existing_repo("alice", Some("acme"), "app", ForgeCloneProtocol::Https)
        .await
        .unwrap();
    assert!(!existing.created);
    assert_eq!(existing.remote_url, "https://github.com/alice/app.git");
}

#[tokio::test]
async fn github_create_validation_error_is_api_failed_not_exists() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    server.on(
        "POST",
        "/user/repos",
        vec![reply(422, json!({"message": "invalid"}))],
    );
    let account = fx.store.find("github/github.com/alice").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let err = api
        .create_repo("alice", &spec(None, ForgeCloneProtocol::Https))
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::API_FAILED);
    let bad = RepoCreateSpec {
        name: "-x".into(),
        ..spec(None, ForgeCloneProtocol::Https)
    };
    assert_eq!(
        api.create_repo("alice", &bad).await.unwrap_err().code,
        codes::INVALID_INPUT
    );
}

#[tokio::test]
async fn gitlab_create_in_group_resolves_namespace_id() {
    let (server, fx) = setup(ForgePlatform::Gitlab, "git.corp", "bob").await;
    server
        .on(
            "GET",
            "/namespaces/team%2Fsub",
            vec![reply(200, json!({"id": 42}))],
        )
        .on(
            "POST",
            "/projects",
            vec![reply(
                201,
                json!({
                    "path_with_namespace": "team/sub/app",
                    "web_url": "https://git.corp/team/sub/app",
                    "http_url_to_repo": "https://git.corp/team/sub/app.git",
                    "ssh_url_to_repo": "git@git.corp:team/sub/app.git",
                }),
            )],
        );
    let account = fx.store.find("gitlab/git.corp/bob").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let info = api
        .create_repo("bob", &spec(Some("team/sub"), ForgeCloneProtocol::Https))
        .await
        .unwrap();
    assert_eq!(info.full_path, "team/sub/app");
    assert_eq!(info.default_branch, None);
    let body = &server.hits_to("POST", "/projects")[0].body;
    assert_eq!(body["namespace_id"], json!(42));
    assert_eq!(body["visibility"], json!("private"));
    assert_eq!(body["initialize_with_readme"], json!(false));
}

#[tokio::test]
async fn gitlab_repo_exists_on_400_when_project_present() {
    let (server, fx) = setup(ForgePlatform::Gitlab, "git.corp", "bob").await;
    server
        .on(
            "POST",
            "/projects",
            vec![reply(
                400,
                json!({"message": {"name": ["has already been taken"]}}),
            )],
        )
        .on(
            "GET",
            "/projects/bob%2Fapp",
            vec![reply(
                200,
                json!({
                    "path_with_namespace": "bob/app", "web_url": "w", "http_url_to_repo": "h",
                    "ssh_url_to_repo": "s", "default_branch": "main"
                }),
            )],
        );
    let account = fx.store.find("gitlab/git.corp/bob").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let err = api
        .create_repo("bob", &spec(None, ForgeCloneProtocol::Https))
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::REPO_EXISTS);
}

#[tokio::test]
async fn gitee_create_and_exists() {
    let (server, fx) = setup(ForgePlatform::Gitee, "gitee.com", "carol").await;
    let repo = json!({
        "full_name": "carol/app",
        "html_url": "https://gitee.com/carol/app.git",
        "ssh_url": "git@gitee.com:carol/app.git",
        "default_branch": "master",
    });
    server
        .on(
            "POST",
            "/user/repos",
            vec![
                reply(201, repo.clone()),
                reply(422, json!({"message": "已存在同地址仓库"})),
            ],
        )
        .on("GET", "/repos/carol/app", vec![reply(200, repo)]);
    let account = fx.store.find("gitee/gitee.com/carol").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let info = api
        .create_repo("carol", &spec(None, ForgeCloneProtocol::Https))
        .await
        .unwrap();
    assert_eq!(info.web_url, "https://gitee.com/carol/app");
    assert_eq!(info.remote_url, "https://gitee.com/carol/app.git");
    let err = api
        .create_repo("carol", &spec(None, ForgeCloneProtocol::Https))
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::REPO_EXISTS);
    for hit in server.hits() {
        assert!(
            hit.query.contains("access_token="),
            "Gitee 令牌经查询参数携带"
        );
    }
}

fn draft(target: &str) -> MergeRequestDraft {
    MergeRequestDraft {
        source: "feat/x".into(),
        target: target.into(),
        title: "Add x".into(),
        body: "body".into(),
        draft: true,
    }
}

#[tokio::test]
async fn github_find_and_create_pull() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    let pull = json!({"number": 12, "html_url": "https://github.com/alice/app/pull/12",
        "title": "Add x", "head": {"ref": "feat/x"}, "base": {"ref": "main"}, "draft": true});
    server
        .on(
            "GET",
            "/repos/alice/app/pulls",
            vec![reply(200, json!([])), reply(200, json!([pull.clone()]))],
        )
        .on("POST", "/repos/alice/app/pulls", vec![reply(201, pull)]);
    let account = fx.store.find("github/github.com/alice").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    assert!(api
        .find_merge_request("alice/app", "feat/x")
        .await
        .unwrap()
        .is_none());
    let found = api
        .find_merge_request("alice/app", "feat/x")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(found.number, 12);
    let query = &server.hits_to("GET", "/repos/alice/app/pulls")[0].query;
    assert!(query.contains("head=alice%3Afeat%2Fx") && query.contains("state=open"));
    let created = api
        .create_merge_request("alice/app", &draft("main"))
        .await
        .unwrap();
    assert_eq!((created.number, created.draft), (12, true));
    let body = &server.hits_to("POST", "/repos/alice/app/pulls")[0].body;
    assert_eq!(
        (body["head"].clone(), body["base"].clone()),
        (json!("feat/x"), json!("main"))
    );
}

#[tokio::test]
async fn gitlab_find_and_create_merge_request_with_draft_prefix() {
    let (server, fx) = setup(ForgePlatform::Gitlab, "git.corp", "bob").await;
    let mr = json!({"iid": 7, "web_url": "https://git.corp/bob/app/-/merge_requests/7",
        "title": "Draft: Add x", "source_branch": "feat/x", "target_branch": "main", "draft": true});
    server
        .on(
            "GET",
            "/projects/bob%2Fapp/merge_requests",
            vec![reply(200, json!([mr.clone()]))],
        )
        .on(
            "POST",
            "/projects/bob%2Fapp/merge_requests",
            vec![reply(201, mr)],
        );
    let account = fx.store.find("gitlab/git.corp/bob").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let found = api
        .find_merge_request("bob/app", "feat/x")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(found.number, 7);
    let created = api
        .create_merge_request("bob/app", &draft("main"))
        .await
        .unwrap();
    assert!(created.draft);
    let body = &server.hits_to("POST", "/projects/bob%2Fapp/merge_requests")[0].body;
    assert_eq!(body["title"], json!("Draft: Add x"));
}

#[tokio::test]
async fn gitee_find_filters_by_source_branch() {
    let (server, fx) = setup(ForgePlatform::Gitee, "gitee.com", "carol").await;
    let other =
        json!({"number": 1, "html_url": "u1", "head": {"ref": "other"}, "base": {"ref": "master"}});
    let mine = json!({"number": 2, "html_url": "u2", "head": {"ref": "feat/x"}, "base": {"ref": "master"}});
    server.on(
        "GET",
        "/repos/carol/app/pulls",
        vec![reply(200, json!([other, mine]))],
    );
    let account = fx.store.find("gitee/gitee.com/carol").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let found = api
        .find_merge_request("carol/app", "feat/x")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(found.number, 2);
    let ci = api.ci_status("carol/app", "abcdef1").await.unwrap();
    assert_eq!(ci.state, ForgeCiState::None);
    assert!(!ci.supported);
}

#[tokio::test]
async fn github_ci_merges_check_runs_and_statuses() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    let checks = "/repos/alice/app/commits/abc1234/check-runs";
    let status = "/repos/alice/app/commits/abc1234/status";
    server
        .on("GET", checks, vec![
            reply(200, json!({"check_runs": [
                {"name": "build", "status": "completed", "conclusion": "success", "html_url": "https://gh/run/1"},
                {"name": "lint", "status": "completed", "conclusion": "skipped"}
            ]})),
            reply(200, json!({"check_runs": [
                {"name": "build", "status": "completed", "conclusion": "success"}
            ]})),
            reply(200, json!({"check_runs": []})),
        ])
        .on("GET", status, vec![
            reply(200, json!({"statuses": [
                {"context": "ci/jenkins", "state": "failure", "target_url": "https://jenkins/1"}
            ]})),
            reply(200, json!({"statuses": [{"context": "ci/jenkins", "state": "pending"}]})),
            reply(200, json!({"statuses": []})),
        ]);
    let account = fx.store.find("github/github.com/alice").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let failed = api.ci_status("alice/app", "abc1234").await.unwrap();
    assert_eq!(failed.state, ForgeCiState::Failure);
    assert_eq!(failed.failed_runs, vec!["ci/jenkins".to_string()]);
    assert_eq!(failed.web_url.as_deref(), Some("https://jenkins/1"));
    let pending = api.ci_status("alice/app", "abc1234").await.unwrap();
    assert_eq!(pending.state, ForgeCiState::Pending);
    let none = api.ci_status("alice/app", "abc1234").await.unwrap();
    assert_eq!(none.state, ForgeCiState::None);
    assert_eq!(
        api.ci_status("alice/app", "zz").await.unwrap_err().code,
        codes::INVALID_INPUT
    );
}

#[tokio::test]
async fn gitlab_ci_uses_latest_pipeline() {
    let (server, fx) = setup(ForgePlatform::Gitlab, "git.corp", "bob").await;
    server.on(
        "GET",
        "/projects/bob%2Fapp/pipelines",
        vec![
            reply(
                200,
                json!([{"id": 9, "status": "failed", "web_url": "https://git.corp/p/9"}]),
            ),
            reply(
                200,
                json!([{"id": 10, "status": "success", "web_url": "https://git.corp/p/10"}]),
            ),
        ],
    );
    let account = fx.store.find("gitlab/git.corp/bob").unwrap();
    let api = api_for(&fx.store, &account).unwrap();
    let failed = api.ci_status("bob/app", "abc1234").await.unwrap();
    assert_eq!(failed.state, ForgeCiState::Failure);
    assert_eq!(failed.failed_runs, vec!["pipeline #9".to_string()]);
    let ok = api.ci_status("bob/app", "abc1234").await.unwrap();
    assert_eq!(
        (ok.state, ok.web_url.as_deref()),
        (ForgeCiState::Success, Some("https://git.corp/p/10"))
    );
    assert!(server.hits()[0].query.contains("sha=abc1234"));
}

fn git(dir: &std::path::Path, args: &[&str]) {
    let status = std::process::Command::new(crate::git_bin::git_bin())
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn workflow_picks_account_by_remote_host_and_defaults_target() {
    let (server, fx) = setup(ForgePlatform::Github, "github.com", "alice").await;
    seed(&fx, ForgePlatform::Github, "ghe.corp", "work");
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q"]);
    git(
        repo.path(),
        &["remote", "add", "origin", "git@ghe.corp:team/app.git"],
    );
    let allowed = vec![repo.path().to_path_buf()];
    let pull =
        json!({"number": 3, "html_url": "u", "head": {"ref": "feat/x"}, "base": {"ref": "dev"}});
    server
        .on("GET", "/repos/team/app", vec![reply(200, json!({
            "full_name": "team/app", "html_url": "w", "clone_url": "h", "ssh_url": "s", "default_branch": "dev"
        }))])
        .on("POST", "/repos/team/app/pulls", vec![reply(201, pull)]);
    let input = workflow::MergeRequestInput {
        source: "feat/x",
        target: None,
        title: "t",
        body: "",
        draft: false,
    };
    let mr = workflow::merge_request_create(&fx.store, repo.path(), input, &allowed)
        .await
        .unwrap();
    assert_eq!(mr.target_branch, "dev");
    let body = &server.hits_to("POST", "/repos/team/app/pulls")[0].body;
    assert_eq!(body["base"], json!("dev"));
    let outside = tempfile::tempdir().unwrap();
    let err = workflow::ci_status(&fx.store, outside.path(), "abc1234", &allowed)
        .await
        .unwrap_err();
    assert_eq!(err.code, crate::git_status::codes::PATH_NOT_ALLOWED);
    git(
        repo.path(),
        &[
            "remote",
            "set-url",
            "origin",
            "https://gitlab.com/team/app.git",
        ],
    );
    let err = workflow::ci_status(&fx.store, repo.path(), "abc1234", &allowed)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::ACCOUNT_REQUIRED);
}
