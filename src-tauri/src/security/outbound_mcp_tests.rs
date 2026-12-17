use super::*;

// 用户 2026-11-01 的决定：编译期断言，改常量时这里必须同步。
const _: () = assert!(MCP_ALLOW_HTTP_LOOPBACK);
const _: () = assert!(MCP_ALLOW_NON_443_PORT);
const _: () = assert!(!MCP_ALLOW_PRIVATE_NETWORK_DEFAULT);
const _: () = assert!(MCP_MAX_REDIRECTS == 3);

fn strict() -> McpOutboundRules {
    McpOutboundRules::new(false)
}

fn with_private() -> McpOutboundRules {
    McpOutboundRules::new(true)
}

fn url(raw: &str) -> url::Url {
    url::Url::parse(raw).expect("url")
}

#[test]
fn production_rules_follow_the_constants() {
    assert_eq!(
        strict(),
        McpOutboundRules {
            allow_http_loopback: true,
            allow_non_443_port: true,
            allow_private_network: false,
        }
    );
    assert!(with_private().allow_private_network);
}

#[test]
fn mcp_profile_allow_matrix() {
    for raw in [
        "https://mcp.example.com/mcp",
        "https://mcp.example.com:8443/mcp",
        "http://127.0.0.1:8931/mcp",
        "http://[::1]:3000/mcp",
        "http://localhost:3000/mcp",
        "https://localhost/mcp",
        "https://1.1.1.1/mcp",
    ] {
        assert!(validate_mcp_url(raw, &strict()).is_ok(), "{raw}");
    }
}

#[test]
fn mcp_profile_reject_matrix() {
    for (raw, expected) in [
        ("http://mcp.example.com/mcp", OutboundUrlError::Insecure),
        ("http://10.0.0.5/mcp", OutboundUrlError::Insecure),
        ("https://10.0.0.5/mcp", OutboundUrlError::Insecure),
        ("https://192.168.1.2:8080/mcp", OutboundUrlError::Insecure),
        ("https://[fd00::1]/mcp", OutboundUrlError::Insecure),
        ("https://169.254.169.254/latest", OutboundUrlError::Insecure),
        ("https://[fe80::1]/mcp", OutboundUrlError::Insecure),
        ("https://198.18.0.1/mcp", OutboundUrlError::Insecure),
        ("ftp://example.com/mcp", OutboundUrlError::Insecure),
        ("https://user:pw@example.com/mcp", OutboundUrlError::Invalid),
        ("http://user@127.0.0.1/mcp", OutboundUrlError::Invalid),
        ("not a url", OutboundUrlError::Invalid),
    ] {
        assert_eq!(validate_mcp_url(raw, &strict()), Err(expected), "{raw}");
    }
}

#[test]
fn private_network_opt_in_keeps_link_local_and_metadata_blocked() {
    for raw in [
        "https://10.0.0.5/mcp",
        "https://192.168.1.2:8080/mcp",
        "https://100.64.1.1/mcp",
        "https://[fd12::1]/mcp",
    ] {
        assert!(validate_mcp_url(raw, &with_private()).is_ok(), "{raw}");
    }
    for raw in [
        "https://169.254.169.254/latest",
        "https://169.254.1.1/",
        "https://100.100.100.200/",
        "https://[fe80::1]/",
        "https://[fd00:ec2::254]/",
        "https://[::ffff:169.254.169.254]/",
        "http://10.0.0.5/mcp",
    ] {
        assert!(validate_mcp_url(raw, &with_private()).is_err(), "{raw}");
    }
}

#[test]
fn injected_rules_can_disable_loopback() {
    let rules = McpOutboundRules {
        allow_http_loopback: false,
        allow_non_443_port: false,
        allow_private_network: false,
    };
    assert!(validate_mcp_url("http://127.0.0.1:8080/mcp", &rules).is_err());
    assert!(validate_mcp_url("https://localhost/mcp", &rules).is_err());
    assert!(validate_mcp_url("https://example.com:8443/mcp", &rules).is_err());
    assert!(validate_mcp_url("https://example.com/mcp", &rules).is_ok());
}

#[test]
fn resolver_filter_rejects_private_answers_by_default() {
    let private: IpAddr = "10.1.2.3".parse().unwrap();
    let link_local: IpAddr = "169.254.169.254".parse().unwrap();
    let fake: IpAddr = "198.18.0.9".parse().unwrap();
    let public: IpAddr = "93.184.216.34".parse().unwrap();
    let loopback: IpAddr = "127.0.0.1".parse().unwrap();
    assert!(!is_mcp_allowed_ip(private, &strict(), true));
    assert!(is_mcp_allowed_ip(private, &with_private(), true));
    assert!(!is_mcp_allowed_ip(link_local, &with_private(), true));
    assert!(is_mcp_allowed_ip(fake, &strict(), true));
    assert!(!is_mcp_allowed_ip(fake, &strict(), false));
    assert!(is_mcp_allowed_ip(public, &strict(), true));
    assert!(is_mcp_allowed_ip(loopback, &strict(), true));
    assert!(is_mcp_allowed_resolved("localhost", loopback, &strict()));
    assert!(
        !is_mcp_allowed_resolved("evil.example.com", loopback, &strict()),
        "rebinding a public name to loopback is refused"
    );
    assert!(!is_mcp_allowed_resolved(
        "evil.example.com",
        private,
        &strict()
    ));
    assert!(is_mcp_allowed_resolved("nas.lan", private, &with_private()));
    assert!(!is_mcp_allowed_resolved(
        "x.lan",
        link_local,
        &with_private()
    ));
}

#[test]
fn redirect_rules() {
    let rules = strict();
    let start = url("https://mcp.example.com/mcp");
    let first = std::slice::from_ref(&start);
    assert!(check_redirect(&url("https://mcp.example.com/v2"), first, &rules).is_ok());
    assert_eq!(
        check_redirect(&url("http://mcp.example.com/v2"), first, &rules),
        Err(RedirectRejection::Downgrade)
    );
    assert_eq!(
        check_redirect(&url("https://other.example.com/v2"), first, &rules),
        Err(RedirectRejection::CrossOrigin)
    );
    let chain = vec![start.clone(); MCP_MAX_REDIRECTS];
    assert!(check_redirect(&url("https://mcp.example.com/x"), &chain, &rules).is_ok());
    let too_long = vec![start; MCP_MAX_REDIRECTS + 1];
    assert_eq!(
        check_redirect(&url("https://mcp.example.com/x"), &too_long, &rules),
        Err(RedirectRejection::TooMany)
    );
    let local = url("http://127.0.0.1:9000/mcp");
    assert!(check_redirect(
        &url("http://127.0.0.1:9000/v2"),
        std::slice::from_ref(&local),
        &rules
    )
    .is_ok());
    assert_eq!(
        check_redirect(&url("http://127.0.0.1:9001/v2"), &[local], &rules),
        Err(RedirectRejection::CrossOrigin)
    );
}

#[test]
fn localhost_names() {
    assert!(is_localhost_name("LOCALHOST"));
    assert!(is_localhost_name("api.localhost"));
    assert!(!is_localhost_name("localhost.example.com"));
}
