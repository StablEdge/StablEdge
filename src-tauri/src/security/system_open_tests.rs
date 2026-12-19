//! `system_open` 的单测：只断言校验结果和交给注入 launcher 的参数，绝不真的打开任何东西。

use super::*;
use std::ffi::OsString;

type Launched = (Result<(), SystemBrowserError>, Option<String>);

fn launch_parsed(url: &Url) -> Launched {
    let mut seen = None;
    let result = open_url_with(url, |target| {
        seen = Some(target.to_owned());
        Ok(())
    });
    (result, seen)
}

fn launch_raw(raw: &str) -> Launched {
    let mut seen = None;
    let result = open_url_str_with(raw, |target| {
        seen = Some(target.to_owned());
        Ok(())
    });
    (result, seen)
}

fn launch_local(path: &Path) -> (io::Result<()>, Option<OsString>) {
    let mut seen = None;
    let result = open_path_with(path, |target| {
        seen = Some(target.as_os_str().to_owned());
        Ok(())
    });
    (result, seen)
}

#[test]
fn accepts_web_urls_and_launches_the_normalized_string() {
    for raw in [
        "https://example.com/docs",
        "http://example.com",
        "https://example.com:8443/a",
        "https://example.com/a?q=1&r=2#section",
        "https://xn--bcher-kva.example/",
        "https://my_host.example.com/",
        "http://127.0.0.1:3000/",
        "http://[::1]:8080/path",
    ] {
        let url = Url::parse(raw).expect(raw);
        let (result, seen) = launch_parsed(&url);
        assert!(result.is_ok(), "{raw}: {result:?}");
        assert_eq!(seen.as_deref(), Some(url.as_str()), "{raw}");
    }
}

#[test]
fn launches_the_normalized_string_not_the_raw_input() {
    let raw = "HTTPS://Bücher.Example/a b";
    let url = Url::parse(raw).expect("idn url parses");
    let (result, seen) = launch_raw(raw);
    assert!(result.is_ok(), "{result:?}");
    let seen = seen.expect("launched");
    assert_eq!(seen, url.as_str());
    assert_ne!(seen, raw);
    assert!(seen.starts_with("https://xn--"), "{seen}");
}

#[test]
fn keeps_cmd_style_env_tokens_verbatim() {
    // 旧实现经 `cmd /c start`，引号里的 `%USERNAME%` 会被 cmd 换成环境变量的值再发给对方网站；
    // 现在不经过 cmd，交给系统的串里这些片段必须原样保留。
    for raw in [
        "https://example.com/a?x=%USERNAME%",
        "https://example.com/a?os=%OS%&u=%USERNAME%",
        "https://example.com/%USERNAME%/profile",
    ] {
        let (result, seen) = launch_raw(raw);
        assert!(result.is_ok(), "{raw}: {result:?}");
        let seen = seen.expect("launched");
        assert!(seen.contains("%USERNAME%"), "{seen}");
    }
}

#[test]
fn quotes_in_path_and_query_are_percent_encoded_before_launch() {
    let url = Url::parse("https://example.com/a\"b?x=\"y\"").expect("parses");
    assert!(url.as_str().contains("%22"), "{}", url.as_str());
    let (result, seen) = launch_parsed(&url);
    assert!(result.is_ok(), "{result:?}");
    let seen = seen.expect("launched");
    assert!(!seen.contains('"'), "{seen}");
    assert_eq!(seen, url.as_str());
}

#[test]
fn rejects_non_web_schemes() {
    for raw in [
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
        "mailto:a@example.com",
        "stabledge://open?x=1",
        "ftp://example.com/",
    ] {
        let (result, seen) = launch_raw(raw);
        assert!(
            matches!(result, Err(SystemBrowserError::UnsupportedScheme(_))),
            "{raw}: {result:?}"
        );
        assert!(seen.is_none(), "{raw}");
    }
}

#[test]
fn rejects_credentials() {
    for raw in [
        "https://user@example.com/",
        "https://user:secret@example.com/",
        "https://:secret@example.com/",
    ] {
        let (result, seen) = launch_raw(raw);
        assert!(
            matches!(result, Err(SystemBrowserError::HasCredentials)),
            "{raw}: {result:?}"
        );
        assert!(seen.is_none(), "{raw}");
    }
}

#[test]
fn length_limit_is_inclusive() {
    let prefix = "https://example.com/";
    let at_limit = format!("{prefix}{}", "a".repeat(MAX_URL_LEN - prefix.len()));
    let (result, seen) = launch_raw(&at_limit);
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(seen.map(|s| s.len()), Some(MAX_URL_LEN));

    let over = format!("{at_limit}a");
    let (result, seen) = launch_raw(&over);
    assert!(
        matches!(result, Err(SystemBrowserError::TooLong)),
        "{result:?}"
    );
    assert!(seen.is_none());
}

#[test]
fn quote_and_ampersand_in_host_are_rejected() {
    let raw = "https://a\"&calc&\".example.com/";
    // url crate 接受这个主机并在 `as_str()` 里原样保留双引号和 `&`：旧实现把它拼进
    // `cmd /c start "" "<地址>"`，双引号跳出引号后 `&calc&` 就成了独立命令。
    let url = Url::parse(raw).expect("url crate accepts quote and ampersand in host");
    assert!(
        url.as_str().contains('"') && url.as_str().contains('&'),
        "{}",
        url.as_str()
    );
    let (result, seen) = launch_parsed(&url);
    assert!(
        matches!(result, Err(SystemBrowserError::InvalidHost)),
        "{result:?}"
    );
    assert!(seen.is_none());
}

#[test]
fn hosts_that_cannot_be_trusted_never_launch() {
    // 不假设 `Url::parse` 对这些主机的结论：解析失败或被拒绝，二者之一成立即可。
    for raw in [
        "https://%USERNAME%.example.com/",
        "https://a\"&echo x&\"/",
        "https://a!b.example.com/",
        "https://a^b.example.com/",
    ] {
        let (result, seen) = launch_raw(raw);
        assert!(result.is_err(), "{raw}");
        assert!(seen.is_none(), "{raw}");
    }
}

#[test]
fn unparseable_input_maps_to_invalid_url() {
    for raw in ["", "not a url", "/relative/path"] {
        let (result, seen) = launch_raw(raw);
        assert!(
            matches!(result, Err(SystemBrowserError::InvalidUrl(_))),
            "{raw}: {result:?}"
        );
        assert!(seen.is_none(), "{raw}");
    }
}

#[test]
fn unsafe_character_check_covers_controls_quotes_and_spaces() {
    for c in ['"', ' ', '\u{0}', '\u{7}', '\n', '\u{7f}'] {
        assert!(is_unsafe_url_char(c), "{c:?}");
    }
    for c in ['%', '&', 'a', '/', '~'] {
        assert!(!is_unsafe_url_char(c), "{c:?}");
    }
}

#[test]
fn launcher_failure_maps_to_launch() {
    let url = Url::parse("https://example.com/").expect("parses");
    let result = open_url_with(&url, |_| Err(io::Error::other("no handler")));
    let error = result.expect_err("launch failure surfaces");
    assert!(matches!(error, SystemBrowserError::Launch(_)), "{error:?}");
    assert!(error.is_launch_failure());
}

#[test]
fn validation_errors_are_not_launch_failures() {
    let (result, _) = launch_raw("mailto:a@example.com");
    assert!(!result.expect_err("rejected").is_launch_failure());
}

#[test]
fn local_paths_pass_through_verbatim() {
    for raw in [
        r"C:\Users\me\%USERNAME% & co\report final.docx",
        r"D:\data\a&b\%OS%",
        "relative dir/notes & %USERNAME%.txt",
    ] {
        let path = Path::new(raw);
        let (result, seen) = launch_local(path);
        assert!(result.is_ok(), "{raw}: {result:?}");
        assert_eq!(seen.as_deref(), Some(path.as_os_str()), "{raw}");
    }
}

#[test]
fn empty_or_nul_paths_are_rejected_as_invalid_input() {
    for raw in ["", "a\0b"] {
        let (result, seen) = launch_local(Path::new(raw));
        let error = result.expect_err("rejected");
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput, "{raw:?}");
        assert!(seen.is_none(), "{raw:?}");
    }
}

#[test]
fn local_launcher_errors_pass_through() {
    let launch = |_: &Path| Err(io::Error::from(io::ErrorKind::NotFound));
    let result = open_path_with(Path::new("report.docx"), launch);
    assert_eq!(result.expect_err("fails").kind(), io::ErrorKind::NotFound);
}

// mac 分支（保护清单 §51）：系统设置深链只放行两个固定前缀。
#[test]
fn settings_links_only_accept_known_prefixes() {
    let ok = "x-apple.systempreferences:com.apple.preference.notifications";
    let mut seen = None;
    open_settings_link_with(ok, |t| {
        seen = Some(t.to_owned());
        Ok(())
    })
    .expect("allowed");
    assert_eq!(seen.as_deref(), Some(ok));
    assert!(open_settings_link_with("ms-settings:notifications", |_| Ok(())).is_ok());
    for bad in [
        "https://example.com",
        "file:///etc/passwd",
        "x-apple.systempreferences:",
        "x-apple.systempreferences:a b",
        "ms-settings:a\"&calc",
    ] {
        let result = open_settings_link_with(bad, |_| panic!("must not launch {bad}"));
        assert!(result.is_err(), "{bad}");
    }
}
