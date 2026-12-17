use super::*;

fn parse(raw: &str) -> ParsedRemoteUrl {
    parse_remote_url(raw)
}

#[test]
fn detects_public_providers_over_https_and_ssh() {
    let cases = [
        ("https://github.com/alice/my-app.git", GitProvider::Github),
        ("git@github.com:alice/my-app.git", GitProvider::Github),
        (
            "ssh://git@ssh.github.com:443/alice/my-app.git",
            GitProvider::Github,
        ),
        ("https://gitlab.com/team/my-app.git", GitProvider::Gitlab),
        ("git@gitee.com:alice/my-app.git", GitProvider::Gitee),
        ("https://gitcode.com/alice/my-app.git", GitProvider::Gitcode),
        ("git@bitbucket.org:team/my-app.git", GitProvider::Bitbucket),
        (
            "https://codeberg.org/alice/my-app.git",
            GitProvider::Codeberg,
        ),
        (
            "git@ssh.dev.azure.com:v3/org/proj/my-app",
            GitProvider::AzureDevops,
        ),
    ];
    for (raw, provider) in cases {
        assert_eq!(parse(raw).provider, provider, "{raw}");
    }
}

#[test]
fn detects_self_hosted_by_host_keyword() {
    assert_eq!(
        parse("git@gitlab.example.com:team/my-app.git").provider,
        GitProvider::Gitlab
    );
    assert_eq!(
        parse("https://gitea.corp.local/team/my-app.git").provider,
        GitProvider::Gitea
    );
    assert_eq!(
        parse("git@192.168.1.10:team/my-app.git").provider,
        GitProvider::Other
    );
    // 关键字只看主机名首段，不看路径。
    assert_eq!(
        parse("https://git.example.com/gitlab/my-app.git").provider,
        GitProvider::Other
    );
}

#[test]
fn strips_credentials_from_https_display() {
    let parsed = parse("https://alice:ghp_secret@github.com/alice/my-app.git");
    assert_eq!(parsed.display_url, "https://github.com/alice/my-app.git");
    assert!(!parsed.display_url.contains("secret"));
    assert_eq!(
        parsed.web_url.as_deref(),
        Some("https://github.com/alice/my-app")
    );
    let token_only = parse("https://oauth2:glpat-xyz@gitlab.com/team/app.git");
    assert!(!token_only.display_url.contains("glpat"));
}

#[test]
fn ssh_keeps_user_but_drops_password() {
    let parsed = parse("ssh://git:pw@gitlab.example.com:2222/team/my-app.git");
    assert_eq!(
        parsed.display_url,
        "ssh://git@gitlab.example.com:2222/team/my-app.git"
    );
    // SSH 端口与网页端口无关。
    assert_eq!(
        parsed.web_url.as_deref(),
        Some("https://gitlab.example.com/team/my-app")
    );
}

#[test]
fn scp_form_builds_web_url_and_repo_path() {
    let parsed = parse("git@gitee.com:alice/my-app.git");
    assert_eq!(parsed.host.as_deref(), Some("gitee.com"));
    assert_eq!(parsed.repo_path.as_deref(), Some("alice/my-app"));
    assert_eq!(parsed.display_url, "git@gitee.com:alice/my-app.git");
    assert_eq!(
        parsed.web_url.as_deref(),
        Some("https://gitee.com/alice/my-app")
    );
}

#[test]
fn unknown_ssh_host_has_no_web_url_but_http_keeps_port() {
    assert_eq!(parse("git@192.168.1.10:team/app.git").web_url, None);
    assert_eq!(
        parse("http://192.168.1.10:8080/team/app.git")
            .web_url
            .as_deref(),
        Some("http://192.168.1.10:8080/team/app")
    );
}

#[test]
fn azure_urls_map_to_web_url() {
    let expected = Some("https://dev.azure.com/org/proj/_git/my-app");
    assert_eq!(
        parse("git@ssh.dev.azure.com:v3/org/proj/my-app")
            .web_url
            .as_deref(),
        expected
    );
    assert_eq!(
        parse("https://org@dev.azure.com/org/proj/_git/my-app")
            .web_url
            .as_deref(),
        expected
    );
}

#[test]
fn local_paths_are_local() {
    for raw in [
        "/srv/git/my-app.git",
        "C:\\repos\\my-app.git",
        "C:/repos/my-app.git",
        "file:///srv/git/my-app.git",
        "../bare.git",
    ] {
        let parsed = parse(raw);
        assert_eq!(parsed.provider, GitProvider::Local, "{raw}");
        assert!(parsed.host.is_none());
        assert!(parsed.web_url.is_none());
    }
}
