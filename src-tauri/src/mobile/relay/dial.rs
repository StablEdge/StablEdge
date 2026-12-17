//! 拨中转的 WSS：TCP → TLS（webpki 根证书）→ 带签名头的 WS 升级（relay-service.md §4.2、§1.2）。
//!
//! 401 时按 `X-Relay-Server-Time` 校时后重签一次；校时后仍 401 计入连续失败，由控制循环判断何时停。
use std::net::IpAddr;
use std::sync::atomic::{AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::rustls;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::WebSocketStream;

use super::constants::{
    DIAL_TIMEOUT_SECS, HEADER_NONCE, HEADER_SERVER_TIME, HEADER_SIGNATURE, HEADER_TS, HTTPS_SCHEME,
    HTTP_UNAUTHORIZED, WSS_SCHEME,
};
use super::noise::Key32;
use super::sign::{decode_key, request_nonce, ws_signature};

/// 只在回环地址上放行明文：单测用本机假中转，正式地址一律 https（配置校验另把关）。
const HTTP_SCHEME: &str = "http";
const WS_SCHEME: &str = "ws";

pub trait RelayIo: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> RelayIo for T {}
pub type RelayWs = WebSocketStream<Box<dyn RelayIo>>;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DialError {
    #[error("relay url invalid")]
    BadUrl,
    #[error("relay rejected upgrade: http {status}")]
    Http {
        status: u16,
        server_time: Option<i64>,
    },
    #[error("relay unreachable: {0}")]
    Io(String),
    #[error("relay dial timed out")]
    Timeout,
}

static TLS: LazyLock<Option<Arc<rustls::ClientConfig>>> = LazyLock::new(|| {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let builder = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .ok()?;
    Some(Arc::new(
        builder.with_root_certificates(roots).with_no_client_auth(),
    ))
});

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 中转基础地址拆出来的拨号目标。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
    /// Host 头与 URL 用：默认端口时不带端口号。
    pub authority: String,
    pub tls: bool,
}

impl Endpoint {
    pub fn parse(base: &str) -> Option<Self> {
        let url = url::Url::parse(base).ok()?;
        let tls = match url.scheme() {
            HTTPS_SCHEME => true,
            HTTP_SCHEME => false,
            _ => return None,
        };
        if !matches!(url.path(), "" | "/") || url.query().is_some() || !url.username().is_empty() {
            return None;
        }
        let host = url.host_str()?.to_owned();
        if !tls && !host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()) {
            return None;
        }
        let port = url.port_or_known_default()?;
        let authority = match url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.clone(),
        };
        Some(Self {
            host,
            port,
            authority,
            tls,
        })
    }

    fn ws_url(&self, path_and_query: &str) -> String {
        let scheme = if self.tls { WSS_SCHEME } else { WS_SCHEME };
        format!("{scheme}://{}{path_and_query}", self.authority)
    }

    async fn connect_io(&self) -> Result<Box<dyn RelayIo>, DialError> {
        let tcp = TcpStream::connect((self.host.as_str(), self.port))
            .await
            .map_err(|error| DialError::Io(error.to_string()))?;
        let _ = tcp.set_nodelay(true);
        if !self.tls {
            return Ok(Box::new(tcp));
        }
        let config = TLS
            .clone()
            .ok_or_else(|| DialError::Io("tls config".into()))?;
        let name = ServerName::try_from(self.host.clone()).map_err(|_| DialError::BadUrl)?;
        let tls = tokio_rustls::TlsConnector::from(config)
            .connect(name, tcp)
            .await
            .map_err(|error| DialError::Io(error.to_string()))?;
        Ok(Box::new(tls))
    }
}

fn classify(error: WsError) -> DialError {
    match error {
        WsError::Http(response) => DialError::Http {
            status: response.status().as_u16(),
            server_time: response
                .headers()
                .get(HEADER_SERVER_TIME)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse().ok()),
        },
        other => DialError::Io(other.to_string()),
    }
}

/// 一个 rv_id 的签名器：持有 rv_secret 解码后的密钥与时钟偏移。
pub struct Signer {
    endpoint: Endpoint,
    rv_id: String,
    key: Key32,
    offset_ms: AtomicI64,
    bad_signature_streak: AtomicU32,
}

impl Signer {
    pub fn new(base: &str, rv_id: &str, rv_secret: &str) -> Option<Self> {
        Some(Self {
            endpoint: Endpoint::parse(base.trim_end_matches('/'))?,
            rv_id: rv_id.to_owned(),
            key: decode_key(rv_secret)?,
            offset_ms: AtomicI64::new(0),
            bad_signature_streak: AtomicU32::new(0),
        })
    }

    pub fn rv_id(&self) -> &str {
        &self.rv_id
    }

    pub fn bad_signature_streak(&self) -> u32 {
        self.bad_signature_streak.load(Ordering::Relaxed)
    }

    fn headers(&self, path: &str, params: &[(&str, &str)]) -> [(&'static str, String); 3] {
        let ts = (now_ms() + self.offset_ms.load(Ordering::Relaxed)).to_string();
        let nonce = request_nonce();
        let signature = ws_signature(&self.key, path, params, &ts, &nonce);
        [
            (HEADER_TS, ts),
            (HEADER_NONCE, nonce),
            (HEADER_SIGNATURE, signature),
        ]
    }

    async fn open(
        &self,
        path: &str,
        params: &[(&str, &str)],
        max_message: usize,
    ) -> Result<RelayWs, DialError> {
        let query: Vec<String> = params.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let url = self.endpoint.ws_url(&format!("{path}?{}", query.join("&")));
        let mut request = url.into_client_request().map_err(|_| DialError::BadUrl)?;
        for (name, value) in self.headers(path, params) {
            let value = HeaderValue::from_str(&value).map_err(|_| DialError::BadUrl)?;
            request
                .headers_mut()
                .insert(HeaderName::from_static(name), value);
        }
        let config = WebSocketConfig {
            max_message_size: Some(max_message),
            max_frame_size: Some(max_message),
            ..WebSocketConfig::default()
        };
        let dial = async {
            let io = self.endpoint.connect_io().await?;
            tokio_tungstenite::client_async_with_config(request, io, Some(config))
                .await
                .map(|(ws, _)| ws)
                .map_err(classify)
        };
        tokio::time::timeout(Duration::from_secs(DIAL_TIMEOUT_SECS), dial)
            .await
            .map_err(|_| DialError::Timeout)?
    }

    /// 拨号；401 时校时后重试一次（§1.2）。
    pub async fn connect(
        &self,
        path: &str,
        params: &[(&str, &str)],
        max_message: usize,
    ) -> Result<RelayWs, DialError> {
        let result = match self.open(path, params, max_message).await {
            Err(DialError::Http {
                status: HTTP_UNAUTHORIZED,
                server_time,
            }) => {
                if let Some(server_time) = server_time {
                    self.offset_ms
                        .store(server_time - now_ms(), Ordering::Relaxed);
                }
                let retried = self.open(path, params, max_message).await;
                if matches!(
                    retried,
                    Err(DialError::Http {
                        status: HTTP_UNAUTHORIZED,
                        ..
                    })
                ) {
                    self.bad_signature_streak.fetch_add(1, Ordering::Relaxed);
                }
                retried
            }
            other => other,
        };
        if result.is_ok() {
            self.bad_signature_streak.store(0, Ordering::Relaxed);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_accepts_https_and_loopback_http_only() {
        let e = Endpoint::parse("https://relay.example.com").unwrap();
        assert_eq!(
            (e.port, e.tls, e.authority.as_str()),
            (443, true, "relay.example.com")
        );
        assert_eq!(
            e.ws_url("/v1/rv/host?rv_id=r_x"),
            "wss://relay.example.com/v1/rv/host?rv_id=r_x"
        );
        let local = Endpoint::parse("http://127.0.0.1:8080").unwrap();
        assert_eq!(
            (local.port, local.tls, local.authority.as_str()),
            (8080, false, "127.0.0.1:8080")
        );
        assert!(Endpoint::parse("http://relay.example.com").is_none());
        assert!(Endpoint::parse("https://relay.example.com/sub").is_none());
        assert!(Endpoint::parse("wss://relay.example.com").is_none());
        assert!(Endpoint::parse("https://u@relay.example.com").is_none());
    }

    #[test]
    fn signer_requires_valid_secret_and_trims_base() {
        let secret = super::super::sign::b64u(&[1u8; 32]);
        let signer = Signer::new("https://relay.example.com/", "r_x", &secret).unwrap();
        assert_eq!(signer.endpoint.authority, "relay.example.com");
        assert_eq!(
            signer.endpoint.ws_url("/v1/rv/host"),
            "wss://relay.example.com/v1/rv/host"
        );
        assert!(Signer::new("https://relay.example.com", "r_x", "short").is_none());
        assert_eq!(signer.bad_signature_streak(), 0);
    }
}
