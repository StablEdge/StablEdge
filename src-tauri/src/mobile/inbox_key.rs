//! 渠道待批准条目给手机的不透明 key（系统通知方案 D9）：`account_id` ‖ U+001F ‖ `peer_id` 再 base64url
//! （无填充）。推送明文 `x`、`channel_peer.list` 的 `key`、`channel_peer.resolve` 的入参都是它；
//! 手机只原样带回，不解析。放行 / 忽略只认账号加会话，不需要 provider。
use base64::Engine;

const SEPARATOR: char = '\u{1f}';

fn engine() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

pub(crate) fn encode(account_id: &str, peer_id: &str) -> String {
    engine().encode(format!("{account_id}{SEPARATOR}{peer_id}"))
}

/// 解出 `(account_id, peer_id)`；解不开、缺分隔符、任一段为空都是 `None`
/// （空 `peer_id` 在账本里表示整个账号，绝不能放过去）。
pub(crate) fn decode(key: &str) -> Option<(String, String)> {
    let raw = String::from_utf8(engine().decode(key).ok()?).ok()?;
    let (account, peer) = raw.split_once(SEPARATOR)?;
    (!account.is_empty() && !peer.is_empty()).then(|| (account.to_owned(), peer.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_round_trip_and_reject_empty_parts() {
        let key = encode("bot-1", "oc_x:1");
        assert!(!key.contains('=') && !key.contains('+') && !key.contains('/'));
        assert_eq!(decode(&key), Some(("bot-1".into(), "oc_x:1".into())));
        for bad in [
            encode("bot-1", ""),
            encode("", "oc_x"),
            engine().encode("no-separator"),
        ] {
            assert_eq!(decode(&bad), None, "{bad}");
        }
        assert_eq!(decode("***"), None);
    }
}
