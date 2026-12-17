//! 二维码载荷（docs/手机随行配对方案.md §3；中转字段见 relay-service.md §5）。
//!
//! ```text
//! stabledge-companion://pair?v=2&a=<app>&h=<host1,host2>&p=<port>&f=<fp>&t=<token>&e=<exp>&n=<name>
//!                            &r=<relay>&i=<rv_id>&j=<pair_ticket_mac>&k=<desktop_noise_pub>
//! ```
//!
//! v2 起 `h` 可空（只走中转）；`r/i/j` 要么都有要么都没有；`k` 是桌面 Noise 静态公钥。
//! 用 URI 而不是 JSON：系统相机扫到能直接唤起 App。解析放在这里只为测试双向一致，手机端
//! 按同一份字段表自己解析（iOS `PairPayload.swift`）。
use qrcode::render::svg;
use qrcode::{EcLevel, QrCode};

pub const SCHEME: &str = "stabledge-companion";
/// 出码一律 v2：v1 的手机端不认识 v2 会提示升级 App。
pub const PROTOCOL_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayFields {
    /// 中转 HTTP 基础地址（`r`）。
    pub url: String,
    /// 会合 id（`i`）。
    pub rv_id: String,
    /// 配对票据 MAC（`j`），票据全文 = `pair.<e>.<j>`。
    pub ticket_mac: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingPayload {
    pub version: u32,
    /// 应用标识（tauri `identifier`）：正式版与内部版不同，手机据此区分。
    pub app_id: String,
    pub hosts: Vec<String>,
    pub port: u16,
    /// 证书 DER 的 SHA-256，base64url 无填充。
    pub fingerprint: String,
    pub token: String,
    pub expires_at: i64,
    pub computer_name: String,
    pub relay: Option<RelayFields>,
    /// 桌面 Noise 静态公钥（`k`，base64url 32 字节）。
    pub noise_key: Option<String>,
}

impl PairingPayload {
    pub fn to_uri(&self) -> String {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query
            .append_pair("v", &self.version.to_string())
            .append_pair("a", &self.app_id)
            .append_pair("h", &self.hosts.join(","))
            .append_pair("p", &self.port.to_string())
            .append_pair("f", &self.fingerprint)
            .append_pair("t", &self.token)
            .append_pair("e", &self.expires_at.to_string())
            .append_pair("n", &self.computer_name);
        if let Some(relay) = &self.relay {
            query
                .append_pair("r", &relay.url)
                .append_pair("i", &relay.rv_id)
                .append_pair("j", &relay.ticket_mac);
        }
        if let Some(key) = &self.noise_key {
            query.append_pair("k", key);
        }
        format!("{SCHEME}://pair?{}", query.finish())
    }

    #[cfg(test)]
    pub fn parse(uri: &str) -> Option<Self> {
        let parsed = url::Url::parse(uri).ok()?;
        if parsed.scheme() != SCHEME || parsed.host_str() != Some("pair") {
            return None;
        }
        let get = |key: &str| {
            parsed
                .query_pairs()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.into_owned())
        };
        let relay = match (get("r"), get("i"), get("j")) {
            (Some(url), Some(rv_id), Some(ticket_mac)) => Some(RelayFields {
                url,
                rv_id,
                ticket_mac,
            }),
            (None, None, None) => None,
            _ => return None,
        };
        Some(Self {
            version: get("v")?.parse().ok()?,
            app_id: get("a")?,
            hosts: get("h")?
                .split(',')
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect(),
            port: get("p")?.parse().ok()?,
            fingerprint: get("f")?,
            token: get("t")?,
            expires_at: get("e")?.parse().ok()?,
            computer_name: get("n").unwrap_or_default(),
            relay,
            noise_key: get("k"),
        })
    }
}

/// 编码。纠错档取 M：载荷约 200 字节，L 档在手机屏幕反光下容易扫不出。
fn encode(data: &str) -> Result<QrCode, String> {
    QrCode::with_error_correction_level(data.as_bytes(), EcLevel::M)
        .map_err(|error| error.to_string())
}

/// 渲染成 SVG。终端版用的模块矩阵在 `crate::qr::render_modules`（纠错档各自定）。
pub fn render_svg(data: &str) -> Result<String, String> {
    let code = encode(data)?;
    Ok(code
        .render::<svg::Color<'_>>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .build())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> PairingPayload {
        PairingPayload {
            version: PROTOCOL_VERSION,
            app_id: "com.agent-desktop.app".into(),
            hosts: vec!["192.168.1.20".into(), "10.0.0.5".into()],
            port: 47321,
            fingerprint: "A".repeat(43),
            token: "t_-".repeat(14) + "x",
            expires_at: 1_761_700_300,
            computer_name: "张三的 MacBook & 工作".into(),
            relay: None,
            noise_key: None,
        }
    }

    #[test]
    fn uri_round_trips_including_non_ascii_names() {
        let payload = sample();
        let uri = payload.to_uri();
        assert!(uri.starts_with("stabledge-companion://pair?v=2&"));
        assert_eq!(PairingPayload::parse(&uri), Some(payload));
    }

    #[test]
    fn relay_only_code_has_empty_hosts_and_all_relay_fields() {
        let payload = PairingPayload {
            hosts: Vec::new(),
            relay: Some(RelayFields {
                url: "https://relay.example.com".into(),
                rv_id: "r_testrv".into(),
                ticket_mac: "B".repeat(43),
            }),
            noise_key: Some("C".repeat(43)),
            ..sample()
        };
        let uri = payload.to_uri();
        assert!(uri.contains("&h=&"));
        assert!(uri.contains("&r=https%3A%2F%2Frelay.example.com&i=r_testrv&j="));
        assert_eq!(PairingPayload::parse(&uri), Some(payload));
    }

    #[test]
    fn foreign_uris_are_not_payloads() {
        assert_eq!(PairingPayload::parse("https://example.com/pair?v=1"), None);
        assert_eq!(
            PairingPayload::parse("stabledge-companion://other?v=1"),
            None
        );
    }

    #[test]
    fn svg_renders() {
        let svg = render_svg(&sample().to_uri()).expect("svg");
        assert!(svg.contains("<svg"));
    }
}
