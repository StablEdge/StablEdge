//! 邀请码加入：输入解析、路径编码、白名单、业务码分流（不发请求）。

use super::*;

fn reply(http_status: u16, body: Value) -> UbReply {
    UbReply {
        http_status,
        body: Some(body),
    }
}

#[test]
fn bare_codes_are_trimmed_and_kept_whole() {
    assert_eq!(
        parse_invite_input("  AbC-123 \n").as_deref(),
        Some("AbC-123")
    );
    assert_eq!(parse_invite_input("   "), None);
    // 不是 http(s) 的「协议:」写法照整串处理。
    assert_eq!(parse_invite_input("code:42").as_deref(), Some("code:42"));
}

#[test]
fn links_yield_the_invite_code_or_token_query_and_ignore_the_fragment() {
    let link = "https://example.test/join?from=mail&invite_code=XY%2F9#token=nope";
    assert_eq!(parse_invite_input(link).as_deref(), Some("XY/9"));
    let token = "http://example.test/i?token=T0K#frag";
    assert_eq!(parse_invite_input(token).as_deref(), Some("T0K"));
    // 两个都有时先取 invite_code。
    let both = "https://example.test/?token=B&invite_code=A";
    assert_eq!(parse_invite_input(both).as_deref(), Some("A"));
    // 链接里没有码：取不出来。
    assert_eq!(
        parse_invite_input("https://example.test/join#invite_code=X"),
        None
    );
}

#[test]
fn path_segments_escape_slash_percent_and_space() {
    assert_eq!(encode_segment("a/b%c d"), "a%2Fb%25c%20d");
    assert_eq!(encode_segment("Az09-._~"), "Az09-._~");
    assert_eq!(encode_segment("邀"), "%E9%82%80");
}

#[test]
fn lookup_passes_only_whitelisted_fields() {
    let data = json!({
        "company_name": "甲", "short_name": "J", "logo_url": "https://l", "department_name": "研发",
        "role": "member", "require_approval": true, "expires_at": "2026-12-01", "invite_kind": "link",
        "invitee_phone": "138", "invitee_name": "张三", "inviter_name": "李四", "message": "hi",
        "department_uuid": null,
    });
    let out = whitelist(&data);
    let keys: Vec<&str> = out
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys.len(), LOOKUP_FIELDS.len());
    for field in ["invitee_phone", "invitee_name", "inviter_name", "message"] {
        assert!(out.get(field).is_none(), "{field}");
    }
    assert_eq!(whitelist(&Value::Null), json!({}));
}

#[test]
fn business_codes_map_to_join_codes() {
    let cases = [
        (404, json!({"code": 4803}), codes::INVITE_INVALID),
        (404, json!({"detail": "Not Found"}), codes::INVITE_INVALID),
        (400, json!({"code": 4805}), codes::INVITE_INVALID),
        (400, json!({"code": 4813}), codes::INVITE_INVALID),
        (400, json!({"code": 4806}), codes::INVITE_UNAVAILABLE),
        (409, json!({"code": 4804}), codes::SEATS_EXCEEDED),
        (401, json!({"code": 4807}), codes::AUTH_REQUIRED),
        (401, json!({}), codes::AUTH_REQUIRED),
        (403, json!({"code": 4815}), codes::ACCOUNT_INACTIVE),
        (
            403,
            json!({"data": {"error": "INVITE_ACCOUNT_INACTIVE"}}),
            codes::ACCOUNT_INACTIVE,
        ),
        (500, json!({"code": 5000}), codes::FAILED),
    ];
    for (status, body, expected) in cases {
        let got = classify(&reply(status, body.clone()), Stage::Join);
        assert_eq!(got, Err(JoinError::of(expected)), "{status} {body}");
    }
}

#[test]
fn seats_code_is_only_trusted_on_the_join_endpoint() {
    let seats = reply(409, json!({"code": 4804}));
    assert_eq!(
        classify(&seats, Stage::Lookup),
        Err(JoinError::of(codes::FAILED))
    );
}

#[test]
fn already_member_and_pending_approval_are_outcomes_not_errors() {
    let member = reply(409, json!({"code": 4105}));
    assert_eq!(
        classify(&member, Stage::Join),
        Ok(JoinOutcome::AlreadyMember)
    );
    let pending = reply(409, json!({"code": 4904}));
    assert_eq!(
        classify(&pending, Stage::Join),
        Ok(JoinOutcome::PendingApproval)
    );
    assert!(classify(&member, Stage::Lookup).is_err());
}

#[test]
fn join_replies_are_read_by_their_flags() {
    let direct = json!({"joined": true, "company_uuid": "c1", "role": "member"});
    assert_eq!(
        joined_from(Some(&direct)),
        Ok(JoinOutcome::Joined {
            company_uuid: "c1".into()
        })
    );
    let approval = json!({"approval_submitted": true, "approval_uuid": "a1",
        "next_action": "wait_invite_approval"});
    assert_eq!(
        joined_from(Some(&approval)),
        Ok(JoinOutcome::PendingApproval)
    );
    assert_eq!(joined_from(None), Err(JoinError::of(codes::FAILED)));
    assert_eq!(JoinOutcome::PendingApproval.status(), "pending_approval");
}

#[test]
fn only_network_failures_are_retryable() {
    assert!(JoinError::of(codes::NETWORK).retryable());
    assert!(!JoinError::of(codes::FAILED).retryable());
}
