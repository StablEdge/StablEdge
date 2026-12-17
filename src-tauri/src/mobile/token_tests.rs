use super::*;

#[test]
fn token_is_single_use() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    assert_eq!(issued.token.len(), 43);
    assert_eq!(issued.expires_at, 100 + PAIR_CODE_NO_EXPIRY_SECS);
    assert_eq!(tokens.consume(&issued.token, 101), Ok(()));
    // 用过一次就没了：重放拿到的是"当前没有令牌"。
    assert_eq!(
        tokens.consume(&issued.token, 102),
        Err(TokenRejection::NoneActive)
    );
}

#[test]
fn a_wrong_guess_burns_the_token() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    assert_eq!(tokens.consume("guess", 101), Err(TokenRejection::Mismatch));
    // 猜错一次正主也用不了了，必须换码：局域网里暴力猜不出任何东西。
    assert_eq!(
        tokens.consume(&issued.token, 102),
        Err(TokenRejection::NoneActive)
    );
}

#[test]
fn expired_token_is_rejected() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    assert!(tokens.active(100 + PAIR_CODE_NO_EXPIRY_SECS - 1).is_some());
    assert!(tokens.active(100 + PAIR_CODE_NO_EXPIRY_SECS).is_none());
    assert_eq!(
        tokens.consume(&issued.token, 100 + PAIR_CODE_NO_EXPIRY_SECS),
        Err(TokenRejection::Expired)
    );
}

#[test]
fn issuing_a_new_code_voids_the_old_one() {
    let mut tokens = PairingTokens::default();
    let old = tokens.issue(100);
    let new = tokens.issue(110);
    assert_ne!(old.token, new.token);
    assert_eq!(
        tokens.consume(&old.token, 111),
        Err(TokenRejection::Mismatch)
    );
}

#[test]
fn held_token_waits_for_the_user_and_blocks_a_second_hello() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    assert_eq!(tokens.offered_exp(101), Some(issued.expires_at));
    let generation = tokens.hold(&issued.token, 101).expect("held");
    // 待确认：第二次 pair.hello 被拒，中转也不再放 pair 入场。
    assert_eq!(tokens.hold(&issued.token, 102), Err(TokenRejection::Busy));
    assert_eq!(tokens.offered_exp(102), None);
    assert!(tokens.active(102).is_some());
    // 用户拒绝：码恢复可用。
    tokens.release(generation, false);
    assert_eq!(tokens.offered_exp(103), Some(issued.expires_at));
    let generation = tokens.hold(&issued.token, 103).expect("held again");
    // 用户允许：核销，同一令牌再来被拒。
    tokens.release(generation, true);
    assert_eq!(
        tokens.hold(&issued.token, 104),
        Err(TokenRejection::NoneActive)
    );
}

#[test]
fn late_release_does_not_touch_a_refreshed_code() {
    let mut tokens = PairingTokens::default();
    let old = tokens.issue(100);
    let generation = tokens.hold(&old.token, 101).unwrap();
    let new = tokens.issue(102);
    tokens.release(generation, true);
    assert_eq!(tokens.offered_exp(103), Some(new.expires_at));
    assert_eq!(tokens.consume(&new.token, 103), Ok(()));
}

#[test]
fn codes_are_far_future_and_every_exp_is_unique() {
    use crate::mobile::relay::constants::{MS_PER_SEC, PAIR_EXP_MAX_SECS};
    use crate::mobile::relay::control::{decide, Gate, IncomingTag, Verdict};
    let mut tokens = PairingTokens::default();
    let now = 1_793_404_800;
    let first = tokens.issue(now);
    // 同一秒内刷新两次：exp 仍不同。
    let second = tokens.issue(now);
    assert!(first.expires_at >= now + PAIR_CODE_NO_EXPIRY_SECS);
    assert!(second.expires_at < PAIR_EXP_MAX_SECS);
    assert_ne!(first.expires_at, second.expires_at);
    // 旧码的中转 incoming（exp 毫秒）被拒，新码的放行。
    let gate = |exp_secs: i64| Gate {
        incoming_exp_ms: u64::try_from(exp_secs).ok().map(|s| s * MS_PER_SEC),
        current_pair_exp_secs: tokens
            .offered_exp(now + 1)
            .and_then(|e| u64::try_from(e).ok()),
        device_exists: false,
        banned: false,
    };
    assert_eq!(
        decide(&IncomingTag::Pair, gate(first.expires_at)),
        Verdict::Reject
    );
    assert_eq!(
        decide(&IncomingTag::Pair, gate(second.expires_at)),
        Verdict::Accept
    );
}

#[test]
fn pairing_success_voids_the_code_and_the_next_one_works() {
    let mut tokens = PairingTokens::default();
    let used = tokens.issue(100);
    let generation = tokens.hold(&used.token, 101).unwrap();
    tokens.release(generation, true);
    assert_eq!(
        tokens.hold(&used.token, 102),
        Err(TokenRejection::NoneActive)
    );
    // 面板收到 accepted 后重新取码：旧令牌仍被拒，新码可用。
    let next = tokens.issue(103);
    assert!(next.expires_at > used.expires_at);
    assert_eq!(
        tokens.consume(&used.token, 104),
        Err(TokenRejection::Mismatch)
    );
    let next = tokens.issue(105);
    assert_eq!(tokens.consume(&next.token, 106), Ok(()));
}

#[test]
fn short_token_is_the_first_16_bytes_encoded_on_their_own() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    assert_eq!(issued.short_token.len(), 22);
    let full = URL_SAFE_NO_PAD.decode(&issued.token).unwrap();
    let short = URL_SAFE_NO_PAD.decode(&issued.short_token).unwrap();
    assert_eq!(short, full[..SHORT_PREFIX_BYTES]);
}

#[test]
fn the_short_form_is_accepted_only_when_a_short_code_was_issued() {
    let mut tokens = PairingTokens::default();
    let long_only = tokens.issue(100);
    // 没出过短码：拿前缀来算猜错，码作废。
    assert_eq!(
        tokens.consume(&long_only.short_token, 101),
        Err(TokenRejection::Mismatch)
    );
    assert_eq!(
        tokens.consume(&long_only.token, 102),
        Err(TokenRejection::NoneActive)
    );

    let short = tokens.issue_short(103);
    assert_eq!(tokens.consume(&short.short_token, 104), Ok(()));
    // 两种写法共用一个槽位：短的用过，长的也没了。
    assert_eq!(
        tokens.consume(&short.token, 105),
        Err(TokenRejection::NoneActive)
    );

    let both = tokens.issue_short(106);
    assert_eq!(
        tokens.consume(&both.token, 107),
        Ok(()),
        "full value still works"
    );
}

#[test]
fn a_string_prefix_of_the_full_token_is_not_the_short_form() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue_short(100);
    let generation = tokens.hold(&issued.short_token, 101).expect("held");
    // 待确认期间另一种写法同样被挡。
    assert_eq!(tokens.hold(&issued.token, 102), Err(TokenRejection::Busy));
    tokens.release(generation, false);
    let wrong = &issued.token[..22];
    if wrong != issued.short_token {
        assert_eq!(tokens.hold(wrong, 103), Err(TokenRejection::Mismatch));
    }
}

#[test]
fn revoke_clears_the_code() {
    let mut tokens = PairingTokens::default();
    let issued = tokens.issue(100);
    tokens.revoke();
    assert!(tokens.active(101).is_none());
    assert_eq!(
        tokens.consume(&issued.token, 101),
        Err(TokenRejection::NoneActive)
    );
}
