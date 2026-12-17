use super::*;

const STATE: &str = "state-abc_123";
const ISSUER: &str = "https://auth.example.com";

fn expect(iss_required: bool) -> Expect<'static> {
    Expect {
        state: STATE,
        issuer: ISSUER,
        iss_required,
    }
}

fn get(target: &str) -> String {
    format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
}

#[test]
fn valid_callback_yields_the_code() {
    let head = get(&format!("/callback?code=c-1&state={STATE}"));
    assert_eq!(
        parse_callback(&head, &expect(false)),
        Callback::Code("c-1".into())
    );
    let with_iss = get(&format!(
        "/callback?code=c-2&state={STATE}&iss=https%3A%2F%2Fauth.example.com%2F"
    ));
    assert_eq!(
        parse_callback(&with_iss, &expect(true)),
        Callback::Code("c-2".into())
    );
}

#[test]
fn state_must_match_exactly() {
    for target in [
        "/callback?code=c".to_owned(),
        "/callback?code=c&state=".to_owned(),
        "/callback?code=c&state=wrong".to_owned(),
        format!("/callback?code=c&state={STATE}x"),
        format!("/callback?code=c&state={STATE}&state={STATE}"),
    ] {
        assert_eq!(
            parse_callback(&get(&target), &expect(false)),
            Callback::Rejected,
            "{target}"
        );
    }
}

#[test]
fn issuer_is_checked_when_present_or_required() {
    let wrong = get(&format!(
        "/callback?code=c&state={STATE}&iss=https://evil.example"
    ));
    assert_eq!(parse_callback(&wrong, &expect(false)), Callback::Rejected);
    let missing = get(&format!("/callback?code=c&state={STATE}"));
    assert_eq!(parse_callback(&missing, &expect(true)), Callback::Rejected);
}

#[test]
fn errors_and_other_paths() {
    let denied = get(&format!("/callback?error=access_denied&state={STATE}"));
    assert_eq!(
        parse_callback(&denied, &expect(false)),
        Callback::Denied("access_denied".into())
    );
    // 没有正确 state 的 error 也不算数（防伪造请求打断登录）。
    let forged = get("/callback?error=access_denied&state=nope");
    assert_eq!(parse_callback(&forged, &expect(false)), Callback::Rejected);
    assert_eq!(
        parse_callback(&get("/favicon.ico"), &expect(false)),
        Callback::Ignore
    );
    let post = format!("POST /callback?code=c&state={STATE} HTTP/1.1\r\n\r\n");
    assert_eq!(parse_callback(&post, &expect(false)), Callback::Ignore);
    assert_eq!(parse_callback("", &expect(false)), Callback::Ignore);
    let no_code = get(&format!("/callback?state={STATE}"));
    assert_eq!(parse_callback(&no_code, &expect(false)), Callback::Rejected);
}

async fn send(redirect_uri: &str, target: &str) -> String {
    let addr = redirect_uri
        .trim_start_matches("http://")
        .trim_end_matches(OAUTH_CALLBACK_PATH)
        .to_owned();
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(get(target).as_bytes()).await.unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).await.unwrap();
    out
}

#[tokio::test]
async fn listener_skips_forged_requests_then_accepts_the_real_callback() {
    let loopback = Loopback::bind().await.unwrap();
    let uri = loopback.redirect_uri.clone();
    assert!(uri.starts_with("http://127.0.0.1:") && uri.ends_with("/callback"));
    let client = tokio::spawn(async move {
        let forged = send(&uri, "/callback?code=evil&state=wrong").await;
        assert!(forged.starts_with("HTTP/1.1 400"), "{forged}");
        let icon = send(&uri, "/favicon.ico").await;
        assert!(icon.starts_with("HTTP/1.1 404"), "{icon}");
        let ok = send(&uri, &format!("/callback?code=real&state={STATE}")).await;
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
    });
    let code = loopback
        .wait_or(
            &expect(false),
            Duration::from_secs(10),
            std::future::pending(),
        )
        .await
        .unwrap();
    assert_eq!(code, "real");
    client.await.unwrap();
}

#[tokio::test]
async fn listener_times_out() {
    let loopback = Loopback::bind().await.unwrap();
    let error = loopback
        .wait_or(
            &expect(false),
            Duration::from_millis(50),
            std::future::pending(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        error.code,
        super::super::super::codes::LOCAL_MCP_OAUTH_FAILED
    );
}

const REDIRECT: &str = "http://127.0.0.1:40123/callback";

#[test]
fn pasted_callback_must_target_this_listener() {
    let parse = |raw: &str| parse_callback_url(raw, REDIRECT, &expect(false));
    let tail = format!("/callback?code=c-1&state={STATE}");
    assert_eq!(
        parse(&format!(" http://127.0.0.1:40123{tail}\n")),
        Callback::Code("c-1".into())
    );
    for origin in [
        "http://127.0.0.1:40124",
        "http://localhost:40123",
        "https://127.0.0.1:40123",
        "http://u@127.0.0.1:40123",
    ] {
        let pasted = format!("{origin}{tail}");
        assert_eq!(parse(&pasted), Callback::Rejected, "{pasted}");
    }
    let other_path = format!("http://127.0.0.1:40123/favicon.ico?code=c&state={STATE}");
    assert_eq!(parse(&other_path), Callback::Rejected);
    assert_eq!(
        parse(&format!("http://127.0.0.1:40123{tail}#x")),
        Callback::Rejected
    );
    assert_eq!(parse("not a url"), Callback::Rejected);
}

#[test]
fn pasted_callback_reuses_the_state_iss_and_denial_rules() {
    let parse = |raw: &str, iss: bool| parse_callback_url(raw, REDIRECT, &expect(iss));
    let wrong_state = format!("{REDIRECT}?code=c&state=wrong");
    assert_eq!(parse(&wrong_state, false), Callback::Rejected);
    let twice = format!("{REDIRECT}?code=c&code=d&state={STATE}");
    assert_eq!(parse(&twice, false), Callback::Rejected);
    let no_iss = format!("{REDIRECT}?code=c&state={STATE}");
    assert_eq!(parse(&no_iss, true), Callback::Rejected);
    let denied = format!("{REDIRECT}?error=access_denied&state={STATE}");
    assert_eq!(
        parse(&denied, false),
        Callback::Denied("access_denied".into())
    );
}

#[tokio::test]
async fn a_pasted_callback_finishes_the_wait() {
    let loopback = Loopback::bind().await.unwrap();
    let pasted = format!("{}?code=pasted&state={STATE}", loopback.redirect_uri);
    let code = loopback
        .wait_or(&expect(false), Duration::from_secs(10), async {
            Some(pasted)
        })
        .await
        .unwrap();
    assert_eq!(code, "pasted");
}

#[tokio::test]
async fn a_closed_paste_channel_keeps_waiting_for_the_listener() {
    let loopback = Loopback::bind().await.unwrap();
    let error = loopback
        .wait_or(&expect(false), Duration::from_millis(50), async { None })
        .await
        .unwrap_err();
    assert!(error.message.contains("timed out"), "{}", error.message);
}
