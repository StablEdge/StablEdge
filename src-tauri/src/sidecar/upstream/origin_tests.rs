use super::*;

#[test]
fn origins_are_normalized_and_only_http_s() {
    assert_eq!(
        normalize("https://API.Example.com/v1/chat?x=1").as_deref(),
        Some("https://api.example.com")
    );
    assert_eq!(
        normalize(" http://127.0.0.1:11434/ ").as_deref(),
        Some("http://127.0.0.1:11434")
    );
    assert_eq!(
        normalize("https://a.example:443").as_deref(),
        Some("https://a.example")
    );
    for bad in [
        "ftp://a.example",
        "https://user:pw@a.example",
        "not a url",
        "file:///c:/x",
        "",
    ] {
        assert_eq!(normalize(bad), None, "{bad}");
    }
}

#[test]
fn default_ports_drop_and_other_ports_stay() {
    assert_eq!(
        normalize("http://Localhost:80/x").as_deref(),
        Some("http://localhost")
    );
    assert_eq!(
        normalize("https://a.example:8443/").as_deref(),
        Some("https://a.example:8443")
    );
    assert_eq!(
        normalize("http://a.example:443").as_deref(),
        Some("http://a.example:443")
    );
    assert_eq!(
        normalize("http://[::1]:8000/v1").as_deref(),
        Some("http://[::1]:8000")
    );
}

#[test]
fn idn_hosts_use_ascii_serialization() {
    assert_eq!(
        normalize("https://例子.测试/").as_deref(),
        Some("https://xn--fsqu00a.xn--0zwm56d")
    );
}

#[test]
fn normalized_origin_wraps_the_same_function() {
    let origin = NormalizedOrigin::parse("HTTPS://A.example:443/v1").unwrap();
    assert_eq!(origin.as_str(), "https://a.example");
    assert_eq!(origin.to_string(), "https://a.example");
    assert_eq!(NormalizedOrigin::parse("ftp://a.example"), None);
}
