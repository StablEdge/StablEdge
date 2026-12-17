//! B1 文档 §5 金样：手机端拿同一组输入写解析单测，两端逐字节对得上。
use qrcode::{EcLevel, QrCode, Version};

use super::*;
use crate::mobile::identity::fingerprint_of;

/// §5：只为算摘要的「证书 DER」。
const GOLDEN_DER: &[u8] = b"stabledge-b1-golden-test-certificate-der";
const GOLDEN_F: &str = "UJ5X30C_aPqJDAPjEbAjKuwZwaf0y8kMxm_WgzzULgA";
const GOLDEN_F16: &str = "UJ5X30C_aPqJDAPjEbAjKg";
const GOLDEN_TOKEN: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const GOLDEN_T16: &str = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_PORT: u16 = 47615;
const GOLDEN_EXP: i64 = 2_081_000_000;
/// `i` = `r_` + 字节 0x40..0x50，`j` = 字节 0x20..0x40，`k` = 字节 0x60..0x80（都是 b64u）。
const GOLDEN_RV_ID: &str = "r_QEFCQ0RFRkdISUpLTE1OTw";
const GOLDEN_J: &str = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8";
const GOLDEN_K: &str = "YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8";
const RELAY_TEST_URL: &str = "https://relay.example.com";

const PREFIX: &str = "stabledge-companion://pair?v=3";
const FT: &str = "f=UJ5X30C_aPqJDAPjEbAjKg&t=AAECAwQFBgcICQoLDA0ODw";
const RLY_TAIL: &str = "e=2081000000&r=1&i=r_QEFCQ0RFRkdISUpLTE1OTw\
    &j=ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8&k=YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8";
const H1: &str = "h=192.168.1.20&p=47615";
const H2: &str = "h=192.168.1.20%2C10.0.0.5&p=47615";

fn lan(hosts: &[&str]) -> String {
    let hosts: Vec<String> = hosts.iter().map(|h| (*h).to_owned()).collect();
    ShortPayload::new(&hosts, GOLDEN_PORT, GOLDEN_F, GOLDEN_T16, GOLDEN_EXP, None)
        .expect("short code")
        .to_uri()
}

fn golden_relay(url: &str) -> ShortRelay {
    let fields = RelayFields {
        url: url.into(),
        rv_id: GOLDEN_RV_ID.into(),
        ticket_mac: GOLDEN_J.into(),
    };
    ShortRelay::of(&fields, GOLDEN_K)
}

fn rly(hosts: &[&str]) -> String {
    let hosts: Vec<String> = hosts.iter().map(|h| (*h).to_owned()).collect();
    let relay = Some(golden_relay(RELAY_TEST_URL));
    ShortPayload::new(&hosts, GOLDEN_PORT, GOLDEN_F, GOLDEN_T16, GOLDEN_EXP, relay)
        .expect("short code")
        .to_uri()
}

fn version_of(data: &str, level: EcLevel) -> i16 {
    match QrCode::with_error_correction_level(data.as_bytes(), level)
        .expect("encode")
        .version()
    {
        Version::Normal(v) | Version::Micro(v) => v,
    }
}

#[test]
fn golden_inputs_match_the_b1_document() {
    assert_eq!(fingerprint_of(GOLDEN_DER), GOLDEN_F);
    assert_eq!(prefix16(GOLDEN_F).as_deref(), Some(GOLDEN_F16));
    let token: Vec<u8> = (0u8..32).collect();
    assert_eq!(URL_SAFE_NO_PAD.encode(&token), GOLDEN_TOKEN);
    assert_eq!(prefix16(GOLDEN_TOKEN).as_deref(), Some(GOLDEN_T16));
    // 22 字符的截短不是字符串前缀：第 22 个字符只取第 16 字节的低 2 位。
    assert_ne!(&GOLDEN_F[..22], GOLDEN_F16);
    let bytes = |range: std::ops::Range<u8>| URL_SAFE_NO_PAD.encode(range.collect::<Vec<u8>>());
    assert_eq!(format!("r_{}", bytes(0x40..0x50)), GOLDEN_RV_ID);
    assert_eq!(bytes(0x20..0x40), GOLDEN_J);
    assert_eq!(bytes(0x60..0x80), GOLDEN_K);
}

/// §5 G4、G5、G6：`m=lan` 不带 `e`。
#[test]
fn lan_goldens_are_byte_exact_and_carry_no_expiry() {
    let g4 = lan(&["192.168.1.20"]);
    assert_eq!(g4, format!("{PREFIX}&m=lan&{H1}&{FT}"));
    let g5 = lan(&["192.168.1.20", "10.0.0.5"]);
    assert_eq!(g5, format!("{PREFIX}&m=lan&{H2}&{FT}"));
    let g6 = lan(&["192.168.100.200"]);
    assert_eq!((g4.len(), g5.len(), g6.len()), (109, 120, 112));
    let keys: Vec<String> = url::Url::parse(&g5)
        .unwrap()
        .query_pairs()
        .map(|(k, _)| k.into_owned())
        .collect();
    assert_eq!(keys, ["v", "m", "h", "p", "f", "t"]);
}

/// §5 R1、R2、R3：`m=rly`，`r=1` 即 relay-test，只走中转时不带 `h/p`。
#[test]
fn relay_goldens_are_byte_exact() {
    let r1 = rly(&["192.168.1.20"]);
    assert_eq!(r1, format!("{PREFIX}&m=rly&{H1}&{FT}&{RLY_TAIL}"));
    let r2 = rly(&[]);
    assert_eq!(r2, format!("{PREFIX}&m=rly&{FT}&{RLY_TAIL}"));
    let r3 = rly(&["192.168.1.20", "10.0.0.5"]);
    assert_eq!(r3, format!("{PREFIX}&m=rly&{H2}&{FT}&{RLY_TAIL}"));
    assert_eq!((r1.len(), r2.len(), r3.len()), (245, 222, 256));
}

/// 图形版 M 档：`m=lan` v7（原 v2 最常见那张是 v15），`m=rly` v11～v12。终端 L 档：`m=lan`
/// 不超过 v6，`m=rly` 是 v10。
#[test]
fn short_codes_fit_the_target_qr_versions() {
    for uri in [lan(&["192.168.1.20"]), lan(&["192.168.1.20", "10.0.0.5"])] {
        assert_eq!(version_of(&uri, EcLevel::M), 7, "{uri}");
        assert!(version_of(&uri, EcLevel::L) <= 6, "{uri}");
    }
    assert_eq!(version_of(&rly(&["192.168.1.20"]), EcLevel::M), 11);
    assert_eq!(version_of(&rly(&[]), EcLevel::M), 11);
    assert_eq!(
        version_of(&rly(&["192.168.1.20", "10.0.0.5"]), EcLevel::M),
        12
    );
    let modules = crate::qr::render_modules(&rly(&["192.168.1.20", "10.0.0.5"])).unwrap();
    assert_eq!(modules.len(), 17 + 4 * 10);
}

#[test]
fn relay_code_uses_the_shared_table_or_the_full_url() {
    assert_eq!(relay_code(RELAY_TEST_URL), "1");
    assert_eq!(relay_code("https://relay.example.com/"), "1");
    let custom = "https://relay.example.com";
    assert_eq!(relay_code(custom), custom);
    let relay = Some(golden_relay(custom));
    let hosts = vec!["192.168.1.20".to_owned()];
    let uri = ShortPayload::new(&hosts, GOLDEN_PORT, GOLDEN_F, GOLDEN_T16, GOLDEN_EXP, relay)
        .unwrap()
        .to_uri();
    assert!(
        uri.contains("&r=https%3A%2F%2Frelay.example.com&i="),
        "{uri}"
    );
}

#[test]
fn no_short_code_without_any_route_or_with_a_bad_fingerprint() {
    let none = ShortPayload::new(&[], GOLDEN_PORT, GOLDEN_F, GOLDEN_T16, GOLDEN_EXP, None);
    assert_eq!(none, None);
    let hosts = vec!["192.168.1.20".to_owned()];
    for bad in ["", "not base64!", GOLDEN_F16] {
        let short = ShortPayload::new(&hosts, GOLDEN_PORT, bad, GOLDEN_T16, GOLDEN_EXP, None);
        assert_eq!(short, None, "{bad}");
    }
}
