use super::*;

fn remote(name: &str, provider: GitProvider, host: &str) -> GitRemoteInfo {
    GitRemoteInfo {
        name: name.into(),
        provider,
        host: Some(host.into()),
        repo_path: Some("team/app".into()),
        display_url: format!("https://{host}/team/app.git"),
        web_url: None,
        push_urls: Vec::new(),
    }
}

fn account(
    platform: ForgePlatform,
    host: &str,
    login: &str,
    scopes: Option<&[&str]>,
) -> ForgeAccountInfo {
    ForgeAccountInfo {
        key: format!("{}/{host}/{login}", platform.as_str()),
        platform,
        host: host.into(),
        login: login.into(),
        scopes: scopes.map(|s| s.iter().map(|x| x.to_string()).collect()),
        missing_scopes: Vec::new(),
        allow_insecure_http: false,
        token_mask: "****".into(),
        added_at: String::new(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    }
}

#[test]
fn no_remote_and_unsupported() {
    let r = resolve_with("/r", &[], &[], &CicdBinding::default());
    assert_eq!(r.project.status, CicdProjectStatus::NoRemote);
    let gitee = [remote("origin", GitProvider::Gitee, "gitee.com")];
    let r = resolve_with("/r", &gitee, &[], &CicdBinding::default());
    assert_eq!(r.project.status, CicdProjectStatus::Unsupported);
}

#[test]
fn single_account_is_used_automatically() {
    let remotes = [remote("origin", GitProvider::Github, "github.com")];
    let accounts = [
        account(ForgePlatform::Github, "github.com", "me", None),
        account(ForgePlatform::Gitlab, "gitlab.com", "me", None),
    ];
    let r = resolve_with("/r", &remotes, &accounts, &CicdBinding::default());
    assert_eq!(r.project.status, CicdProjectStatus::Ready);
    assert_eq!(
        r.project.account_key.as_deref(),
        Some("github/github.com/me")
    );
    assert!(r.project.can_write);
}

#[test]
fn multiple_accounts_need_choice_then_binding_wins() {
    let remotes = [remote("origin", GitProvider::Github, "github.com")];
    let accounts = [
        account(ForgePlatform::Github, "github.com", "me", None),
        account(
            ForgePlatform::Github,
            "github.com",
            "work",
            Some(&["read:org"]),
        ),
    ];
    let r = resolve_with("/r", &remotes, &accounts, &CicdBinding::default());
    assert_eq!(r.project.status, CicdProjectStatus::AccountChoice);
    assert_eq!(r.project.candidates.len(), 2);
    let binding = CicdBinding {
        account_key: Some("github/github.com/work".into()),
        ..CicdBinding::default()
    };
    let r = resolve_with("/r", &remotes, &accounts, &binding);
    assert_eq!(r.project.status, CicdProjectStatus::Ready);
    assert!(!r.project.can_write, "只读令牌不能写");
}

#[test]
fn self_hosted_takes_platform_from_account_and_binding_selects_remote() {
    let remotes = [
        remote("origin", GitProvider::Github, "github.com"),
        remote("corp", GitProvider::Other, "git.corp.com"),
    ];
    let accounts = [account(
        ForgePlatform::Gitlab,
        "git.corp.com",
        "me",
        Some(&["api"]),
    )];
    let r = resolve_with("/r", &remotes, &accounts, &CicdBinding::default());
    assert_eq!(r.project.remote.as_deref(), Some("origin"));
    assert_eq!(r.project.status, CicdProjectStatus::AccountRequired);
    let binding = CicdBinding {
        remote: Some("corp".into()),
        ..CicdBinding::default()
    };
    let r = resolve_with("/r", &remotes, &accounts, &binding);
    assert_eq!(r.project.status, CicdProjectStatus::Ready);
    assert_eq!(r.project.platform, Some(ForgePlatform::Gitlab));
    assert!(r.project.can_write);
}
