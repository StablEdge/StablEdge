use super::*;

#[test]
fn token_pages_match_the_frontend_links() {
    assert_eq!(
        page_url(ForgePlatform::Github, GITHUB_PUBLIC_HOST, false),
        "https://github.com/settings/tokens/new?scopes=repo,read:org&description=StablEdge"
    );
    assert_eq!(
        page_url(ForgePlatform::Gitlab, "git.example.test:8443", false),
        "https://git.example.test:8443/-/user_settings/personal_access_tokens?name=StablEdge&scopes=api"
    );
    assert_eq!(
        page_url(ForgePlatform::Gitee, GITEE_PUBLIC_HOST, false),
        "https://gitee.com/profile/personal_access_tokens"
    );
    assert_eq!(
        page_url(ForgePlatform::Gitee, "git.example.test", true),
        "http://git.example.test/profile/personal_access_tokens"
    );
}

#[test]
fn platform_names_round_trip() {
    for platform in [
        ForgePlatform::Github,
        ForgePlatform::Gitlab,
        ForgePlatform::Gitee,
    ] {
        assert_eq!(parse_platform(platform.as_str()), Some(platform));
    }
    assert_eq!(parse_platform("GitHub"), None);
    assert_eq!(parse_platform(""), None);
}

#[test]
fn default_hosts_are_the_public_ones() {
    assert_eq!(default_host(ForgePlatform::Github), GITHUB_PUBLIC_HOST);
    assert_eq!(default_host(ForgePlatform::Gitee), GITEE_PUBLIC_HOST);
    assert_eq!(default_host(ForgePlatform::Gitlab), GITLAB_PUBLIC_HOST);
}

#[test]
fn plain_http_is_case_insensitive() {
    assert!(is_plain_http("HTTP://git.example.test"));
    assert!(!is_plain_http("https://git.example.test"));
    assert!(!is_plain_http("git.example.test"));
}
