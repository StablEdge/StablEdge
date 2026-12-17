use super::*;

const TOKEN: &str = "test-token";

fn connect_request(method: &str, authority: &str, auth: Option<&str>) -> String {
    let auth_line = auth
        .map(|value| format!("Proxy-Authorization: {value}\r\n"))
        .unwrap_or_default();
    format!("{method} {authority} HTTP/1.1\r\nHost: {authority}\r\n{auth_line}\r\n")
}

async fn proxy_reply(proxy: &NetworkProxy, request: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", proxy.port()))
        .await
        .unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = [0_u8; 128];
    let read = stream.read(&mut response).await.unwrap_or(0);
    String::from_utf8_lossy(&response[..read]).into_owned()
}

#[tokio::test]
async fn proxy_rejects_requests_without_call_token() {
    let proxy = NetworkProxy::start().await.unwrap();
    let reply = proxy_reply(&proxy, &connect_request("CONNECT", "example.com:443", None)).await;
    assert!(reply.starts_with("HTTP/1.1 403"), "{reply}");
}

#[tokio::test]
async fn proxy_rejects_non_connect_methods_and_malformed_authorities_with_403() {
    let proxy = NetworkProxy::start().await.unwrap();
    let auth = proxy_authorization(proxy.token());
    let mut requests = vec![connect_request("GET", "example.com:443", Some(&auth))];
    for authority in ["[::1", "host:0", "host:+1", "host:99999", "a:b:443"] {
        requests.push(connect_request("CONNECT", authority, Some(&auth)));
    }
    for request in requests {
        let reply = proxy_reply(&proxy, &request).await;
        assert!(reply.starts_with("HTTP/1.1 403"), "{request} -> {reply}");
    }
}

/// 代理不再只连公网 / 443：本机任意端口也能建立隧道。
#[tokio::test]
async fn authorized_connect_reaches_loopback_on_any_port() {
    let target = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = target.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = target.accept().await {
            held.push(stream);
        }
    });
    let proxy = NetworkProxy::start().await.unwrap();
    let auth = proxy_authorization(proxy.token());
    for authority in [format!("127.0.0.1:{port}"), format!("localhost:{port}")] {
        let reply = proxy_reply(&proxy, &connect_request("CONNECT", &authority, Some(&auth))).await;
        assert!(reply.starts_with("HTTP/1.1 200"), "{authority} -> {reply}");
    }
}

#[test]
fn any_host_and_port_with_token_passes_to_the_connect_stage() {
    let auth = proxy_authorization(TOKEN);
    for (authority, host, port) in [
        ("api.open-meteo.com:443", "api.open-meteo.com", 443),
        ("Mixed.Case.Example:443", "mixed.case.example", 443),
        ("example.com:8443", "example.com", 8443),
        ("example.com:80", "example.com", 80),
        ("localhost:6379", "localhost", 6379),
        ("10.0.0.5:8080", "10.0.0.5", 8080),
        ("[::1]:8443", "::1", 8443),
    ] {
        let request = connect_request("CONNECT", authority, Some(&auth));
        assert_eq!(
            authorized_connect_target(&request, &auth),
            Some((host.to_string(), port)),
            "{authority}"
        );
    }
}

#[test]
fn authorization_still_requires_connect_and_token() {
    let auth = proxy_authorization(TOKEN);
    let wrong = proxy_authorization("other-token");
    for request in [
        connect_request("CONNECT", "example.com:443", None),
        connect_request("CONNECT", "example.com:443", Some(&wrong)),
        connect_request("POST", "example.com:8080", Some(&auth)),
    ] {
        assert_eq!(
            authorized_connect_target(&request, &auth),
            None,
            "{request}"
        );
    }
}

/// 口令走常量时间比较 `token_matches`：只有完全一致才放行，差一个字符、长短不一或缺头都拒绝。
#[test]
fn proxy_authorization_requires_exact_constant_time_match() {
    let auth = proxy_authorization(TOKEN);
    let target = Some(("example.com".to_string(), 443));
    let authorize = |header: Option<&str>| {
        authorized_connect_target(
            &connect_request("CONNECT", "example.com:443", header),
            &auth,
        )
    };
    assert_eq!(authorize(Some(&auth)), target, "exact credential");
    let mut flipped = auth.clone();
    let last = flipped.pop().expect("credential is non-empty");
    flipped.push(if last == 'A' { 'B' } else { 'A' });
    let shorter = &auth[..auth.len() - 1];
    let longer = format!("{auth}A");
    let wrong = proxy_authorization("other-token");
    for header in [
        Some(flipped.as_str()),
        Some(shorter),
        Some(longer.as_str()),
        Some(wrong.as_str()),
        None,
    ] {
        assert_eq!(authorize(header), None, "{header:?}");
    }
}

#[test]
fn malformed_authorities_are_rejected() {
    for authority in [
        "[::1",
        "[::1]",
        "[nope]:443",
        "host:0",
        "host:+1",
        "host:99999",
        "a:b:443",
        ":443",
        "host:",
    ] {
        assert_eq!(parse_authority(authority), None, "{authority}");
    }
}

#[test]
fn proxy_accepts_python_http_10_connect_shape() {
    assert!(supported_connect_version("HTTP/1.0"));
    assert!(supported_connect_version("HTTP/1.1"));
    assert!(!supported_connect_version("HTTP/2"));
}

#[tokio::test]
async fn proxy_url_uses_nonempty_password_for_urllib_auth() {
    let proxy = NetworkProxy::start().await.unwrap();
    assert_eq!(
        proxy_authorization(proxy.token()),
        format!(
            "Basic {}",
            STANDARD.encode(format!("{PROXY_USERNAME}:{}", proxy.token()))
        )
    );
    assert!(proxy
        .proxy_url()
        .starts_with(&format!("http://{PROXY_USERNAME}:")));
    assert!(!proxy.proxy_url().contains(":@"));
}

#[test]
fn python_connect_with_generated_credentials_is_authorized() {
    let expected_auth = proxy_authorization(TOKEN);
    let request = format!(
        "CONNECT api.open-meteo.com:443 HTTP/1.1\r\n\
         Host: api.open-meteo.com:443\r\n\
         Proxy-Authorization: {expected_auth}\r\n\r\n"
    );
    assert_eq!(
        authorized_connect_target(&request, &expected_auth),
        Some(("api.open-meteo.com".to_string(), 443))
    );
}
