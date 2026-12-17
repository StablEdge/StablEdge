//! 中转请求签名与入场票据（relay-service.md §1.1–1.2、§4.2–4.3）。
//!
//! HMAC 密钥一律是 secret（43 字符 base64url）解码后的 32 字节，不是 ASCII 串本身。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

use super::constants::{
    DEVICE_TAG_PREFIX, DEVICE_TICKET_EXP, JOIN_PREFIX, MASK_VISIBLE_CHARS, METHOD_GET, METHOD_POST,
    RELAY_KEY_LEN, REQUEST_NONCE_BYTES, SIGNATURE_VERSION, SIG_PREFIX, TICKET_SEPARATOR,
};
use super::noise::{hmac256, Key32};

/// 严格解码 base64url：拒绝填充、非法字符和长度不符（§1.1）。
pub fn decode_key(secret: &str) -> Option<Key32> {
    if secret.contains('=') {
        return None;
    }
    let raw = URL_SAFE_NO_PAD.decode(secret).ok()?;
    if raw.len() != RELAY_KEY_LEN {
        return None;
    }
    raw.try_into().ok()
}

pub fn b64u(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// 请求 nonce：base64url(16 字节随机)。
pub fn request_nonce() -> String {
    crate::mobile::auth::random_b64(REQUEST_NONCE_BYTES)
}

/// 规范路径：路径 + "?" + 按键名字节序排序的 k=v，不做百分号编码（参数只含 base64url 字符）。
pub fn canonical_path(path: &str, params: &[(&str, &str)]) -> String {
    if params.is_empty() {
        return path.to_owned();
    }
    let mut sorted = params.to_vec();
    sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let query: Vec<String> = sorted.iter().map(|(k, v)| format!("{k}={v}")).collect();
    format!("{path}?{}", query.join("&"))
}

fn signature(key: &Key32, method: &str, canonical: &str, body: &[u8]) -> String {
    let head = format!("{SIG_PREFIX}{method}\n{canonical}\n");
    let mac = hmac256(key, &[head.as_bytes(), body]);
    format!("{SIGNATURE_VERSION}{}", b64u(&mac))
}

/// WS 升级签名：签名体 = ts + "\n" + nonce。
pub fn ws_signature(
    key: &Key32,
    path: &str,
    params: &[(&str, &str)],
    ts: &str,
    nonce: &str,
) -> String {
    let body = format!("{ts}\n{nonce}");
    signature(
        key,
        METHOD_GET,
        &canonical_path(path, params),
        body.as_bytes(),
    )
}

/// HTTP POST 签名：签名体 = 线上原样请求体字节。
pub fn http_signature(key: &Key32, path: &str, body: &[u8]) -> String {
    signature(key, METHOD_POST, path, body)
}

/// 入场票据 MAC：`HMAC(rv_key, JOIN_PREFIX ‖ rv_id ‖ "\n" ‖ tag ‖ "\n" ‖ exp)`。
pub fn ticket_mac(key: &Key32, rv_id: &str, tag: &str, exp: &str) -> String {
    let msg = format!("{JOIN_PREFIX}{rv_id}\n{tag}\n{exp}");
    b64u(&hmac256(key, &[msg.as_bytes()]))
}

pub fn device_tag(device_id: &str) -> String {
    format!("{DEVICE_TAG_PREFIX}{device_id}")
}

/// 设备票据 `d:<device_id>.0.<mac>`，随 `pair.accepted.body.relay.ticket` 下发。
pub fn device_ticket(key: &Key32, rv_id: &str, device_id: &str) -> String {
    let tag = device_tag(device_id);
    let mac = ticket_mac(key, rv_id, &tag, DEVICE_TICKET_EXP);
    format!("{tag}{TICKET_SEPARATOR}{DEVICE_TICKET_EXP}{TICKET_SEPARATOR}{mac}")
}

/// 日志脱敏：只露前几个字符。
pub fn mask(secret: &str) -> String {
    let head: String = secret.chars().take(MASK_VISIBLE_CHARS).collect();
    if head.is_empty() {
        return String::new();
    }
    format!("{head}…")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::relay::constants::{PAIR_TAG, PATH_PUSH_SEND, PATH_RV_ACCEPT, PATH_RV_HOST};
    use crate::mobile::relay::test_vectors::{encode_hex, section, text};

    #[test]
    fn ws_signatures_and_pair_ticket_match_vectors() {
        let a = section("a_rv_ws_signatures");
        let key = decode_key(&text(&a, "rv_secret_b64u")).expect("key");
        assert_eq!(encode_hex(&key), text(&a, "hmac_key_hex"));
        let rv_id = text(&a, "rv_id");
        let exp = text(&a, "pair_join_exp");
        let mac = ticket_mac(&key, &rv_id, PAIR_TAG, &exp);
        assert_eq!(mac, text(&a, "pair_join_ticket_mac_b64u"));
        assert_eq!(format!("pair.{exp}.{mac}"), text(&a, "pair_join_ticket"));

        let host = &a["host"];
        let params = [("rv_id", rv_id.as_str())];
        assert_eq!(
            canonical_path(PATH_RV_HOST, &params),
            text(host, "canonical_path")
        );
        let sig = ws_signature(
            &key,
            PATH_RV_HOST,
            &params,
            &text(host, "x_relay_ts"),
            &text(host, "x_relay_nonce"),
        );
        assert_eq!(sig, text(host, "x_relay_signature"));

        let accept = &a["accept"];
        let sid = text(accept, "sid");
        // 故意乱序：排序后才对得上。
        let params = [("sid", sid.as_str()), ("rv_id", rv_id.as_str())];
        assert_eq!(
            canonical_path(PATH_RV_ACCEPT, &params),
            text(accept, "canonical_path")
        );
        let sig = ws_signature(
            &key,
            PATH_RV_ACCEPT,
            &params,
            &text(accept, "x_relay_ts"),
            &text(accept, "x_relay_nonce"),
        );
        assert_eq!(sig, text(accept, "x_relay_signature"));
    }

    #[test]
    fn push_send_signature_matches_vector() {
        let a = section("a_push_send_signature");
        let key = decode_key(&text(&a, "push_secret_b64u")).expect("key");
        assert_eq!(encode_hex(&key), text(&a, "hmac_key_hex"));
        assert_eq!(text(&a, "canonical_path"), PATH_PUSH_SEND);
        let body = text(&a, "request_body_utf8");
        assert_eq!(
            http_signature(&key, PATH_PUSH_SEND, body.as_bytes()),
            text(&a, "x_relay_signature")
        );
    }

    #[test]
    fn device_ticket_shape_and_strict_key_decoding() {
        let key = [7u8; RELAY_KEY_LEN];
        let ticket = device_ticket(&key, "r_x", "dev_1");
        let mac = ticket_mac(&key, "r_x", "d:dev_1", "0");
        assert_eq!(ticket, format!("d:dev_1.0.{mac}"));
        assert!(decode_key(&b64u(&key)).is_some());
        assert!(decode_key(&format!("{}=", b64u(&key))).is_none());
        assert!(decode_key(&b64u(&[1u8; 16])).is_none());
        assert!(decode_key("not base64!").is_none());
        assert_eq!(mask("abcdefghij"), "abcdef…");
        assert_eq!(mask(""), "");
        assert_eq!(request_nonce().len(), 22);
    }
}
