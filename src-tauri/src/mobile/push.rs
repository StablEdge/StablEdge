//! 给不在线的手机发系统通知：桌面直连 APNs（docs/手机随行配对方案.md §6.8）。
//!
//! 这是内部自测用的做法——推送密钥（Apple Developer 的 .p8）放在用户自己的电脑上，由用户在
//! 「远端控制 › 手机」导入，存进钥匙串（与证书私钥同一条记录）。交过中转句柄的设备改走中转，
//! 选路见 [`super::push_route`]。
//!
//! 只发标题和一句话（对话标题），不带正文；手机点通知按 `conversation_id` 打开对话。
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde::{Deserialize, Serialize};

use super::devices::PushToken;
use super::service::now_secs;

// 发通知、收 token（两种宿主都用）与导入 / 删除 .p8（只有图形版的推送命令调）在子模块里。
mod app_ops;
#[cfg(feature = "gui")]
pub(super) use app_ops::{import_key, remove_key};
pub(super) use app_ops::{notify, on_token_frame};

/// 手机 App 的 bundle id，即 `apns-topic`。
pub const TOPIC: &str = "com.stabledge.companion";
/// 上行帧：手机上报 APNs token（不回执）。
pub const PUSH_TOKEN_FRAME: &str = "device.push_token";
/// APNs 要求 provider token 20～60 分钟内换新；取 50 分钟。
const JWT_TTL_SECS: i64 = 50 * 60;
const TITLE_MAX_CHARS: usize = 60;
const BODY_MAX_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApnsKey {
    pub key_id: String,
    pub team_id: String,
    /// PKCS#8 私钥 DER，base64url。
    pub key_der: String,
}

// 从 .p8 导入（`ApnsKey::from_p8`）只有图形版的导入命令调，在 `app_ops` 里随命令门控。
impl ApnsKey {
    /// ES256 provider token（JWS compact）。
    pub fn jwt(&self, iat: i64) -> Result<String, String> {
        let der = URL_SAFE_NO_PAD
            .decode(&self.key_der)
            .map_err(|e| e.to_string())?;
        let rng = SystemRandom::new();
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &rng)
            .map_err(|e| e.to_string())?;
        let header = serde_json::json!({ "alg": "ES256", "kid": self.key_id });
        let claims = serde_json::json!({ "iss": self.team_id, "iat": iat });
        let signing_input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let signature = pair
            .sign(&rng, signing_input.as_bytes())
            .map_err(|_| "sign failed".to_owned())?;
        Ok(format!(
            "{signing_input}.{}",
            URL_SAFE_NO_PAD.encode(signature.as_ref())
        ))
    }
}

/// (key_id, 签发时间, token)：同一把钥匙 50 分钟内复用，APNs 不喜欢频繁换 token。
static JWT_CACHE: LazyLock<Mutex<Option<(String, i64, String)>>> =
    LazyLock::new(|| Mutex::new(None));

fn cached_jwt(key: &ApnsKey, now: i64, fresh: bool) -> Result<String, String> {
    let mut cache = JWT_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((kid, iat, token)) = cache.as_ref() {
        if !fresh && kid == &key.key_id && now - iat < JWT_TTL_SECS {
            return Ok(token.clone());
        }
    }
    let token = key.jwt(now)?;
    *cache = Some((key.key_id.clone(), now, token.clone()));
    Ok(token)
}

/// APNs 只说 HTTP/2；rustls 走 ALPN 协商 h2。
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .use_rustls_tls()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap_or_default()
});

fn host(env: &str) -> &'static str {
    if env == "production" {
        "api.push.apple.com"
    } else {
        "api.sandbox.push.apple.com"
    }
}

fn clip(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > limit {
        format!("{}…", flat.chars().take(limit).collect::<String>())
    } else {
        flat
    }
}

pub fn payload(title: &str, body: &str, conversation_id: Option<&str>) -> serde_json::Value {
    let mut value = serde_json::json!({
        "aps": {
            "alert": { "title": clip(title, TITLE_MAX_CHARS), "body": clip(body, BODY_MAX_CHARS) },
            "sound": "default",
        },
    });
    if let Some(id) = conversation_id.filter(|id| !id.is_empty()) {
        value["conversation_id"] = serde_json::Value::String(id.to_owned());
    }
    value
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    /// token 失效（410 / BadDeviceToken / DeviceTokenNotForTopic）：从账本删掉。
    DropToken(String),
    Failed(String),
}

/// APNs 的回执：200 成功，其余带 `{"reason": ...}`。
pub fn classify(status: u16, body: &str) -> Outcome {
    if status == 200 {
        return Outcome::Sent;
    }
    let reason = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v["reason"].as_str().map(str::to_owned))
        .unwrap_or_else(|| format!("http {status}"));
    match (status, reason.as_str()) {
        (410, _) | (400, "BadDeviceToken") | (400, "DeviceTokenNotForTopic") => {
            Outcome::DropToken(reason)
        }
        _ => Outcome::Failed(reason),
    }
}

async fn send_one(key: &ApnsKey, token: &PushToken, body: &serde_json::Value) -> Outcome {
    let url = format!("https://{}/3/device/{}", host(&token.env), token.token);
    let mut fresh = false;
    loop {
        let jwt = match cached_jwt(key, now_secs(), fresh) {
            Ok(jwt) => jwt,
            Err(error) => return Outcome::Failed(error),
        };
        let response = CLIENT
            .post(&url)
            .header("authorization", format!("bearer {jwt}"))
            .header("apns-topic", TOPIC)
            .header("apns-push-type", "alert")
            .header("apns-priority", "10")
            .json(body)
            .send()
            .await;
        let response = match response {
            Ok(response) => response,
            Err(error) => return Outcome::Failed(error.to_string()),
        };
        let status = response.status().as_u16();
        let text = response.text().await.unwrap_or_default();
        let outcome = classify(status, &text);
        // provider token 过期：换一个再试一次。
        if !fresh && status == 403 && text.contains("ExpiredProviderToken") {
            fresh = true;
            continue;
        }
        return outcome;
    }
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct MobilePushResult {
    pub device_id: String,
    pub ok: bool,
    pub reason: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;
    use ring::signature::{KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};

    fn p8() -> (String, Vec<u8>) {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let pair =
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, doc.as_ref(), &rng).unwrap();
        let b64 = STANDARD.encode(doc.as_ref());
        let lines: Vec<&str> = b64
            .as_bytes()
            .chunks(64)
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect();
        let pem = format!(
            "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
            lines.join("\n")
        );
        (pem, pair.public_key().as_ref().to_vec())
    }

    #[test]
    fn imports_p8_and_signs_a_verifiable_jwt() {
        let (pem, public) = p8();
        let key = ApnsKey::from_p8(&pem, "abc123defg", "KS7U8CQZ5A").unwrap();
        assert_eq!(key.key_id, "ABC123DEFG");
        let jwt = key.jwt(1_700_000_000).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let header: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["alg"], "ES256");
        assert_eq!(header["kid"], "ABC123DEFG");
        let claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["iss"], "KS7U8CQZ5A");
        let signature = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        assert_eq!(signature.len(), 64);
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &public)
            .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &signature)
            .expect("signature verifies");
    }

    #[test]
    fn rejects_bad_input() {
        let (pem, _) = p8();
        assert_eq!(ApnsKey::from_p8(&pem, "short", "KS7U8CQZ5A"), Err("key_id"));
        assert_eq!(ApnsKey::from_p8(&pem, "ABC123DEFG", "x"), Err("team_id"));
        assert_eq!(
            ApnsKey::from_p8("-----BEGIN-----\nAAAA\n", "ABC123DEFG", "KS7U8CQZ5A"),
            Err("p8")
        );
    }

    #[test]
    fn classifies_apns_replies() {
        assert_eq!(classify(200, ""), Outcome::Sent);
        assert!(matches!(
            classify(410, r#"{"reason":"Unregistered"}"#),
            Outcome::DropToken(_)
        ));
        assert!(matches!(
            classify(400, r#"{"reason":"BadDeviceToken"}"#),
            Outcome::DropToken(_)
        ));
        assert_eq!(
            classify(403, r#"{"reason":"InvalidProviderToken"}"#),
            Outcome::Failed("InvalidProviderToken".into())
        );
        assert_eq!(classify(500, "oops"), Outcome::Failed("http 500".into()));
    }

    #[test]
    fn payload_is_short_and_carries_the_conversation() {
        let long = "字".repeat(300);
        let value = payload("需要你确认", &long, Some("thread-1"));
        assert_eq!(value["conversation_id"], "thread-1");
        let body = value["aps"]["alert"]["body"].as_str().unwrap();
        assert_eq!(body.chars().count(), BODY_MAX_CHARS + 1);
        assert!(payload("t", "b", None).get("conversation_id").is_none());
    }
}
