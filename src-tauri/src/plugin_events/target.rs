//! 事件连接（`events.connect`）的目标地址判定与固定解析，判定规则与 `host.net.fetch` 共用
//! [`crate::plugin::host_net`] 的地址策略，不另写一份。
//!
//! 每次建连（首连和每次重连）都会重新读取该 Worker 的 `net.local` 授权、重新解析并判定目标，
//! 在发出任何凭据或请求头之前完成。判定通过后：SSE 把这组地址固定进 reqwest
//! （`resolve_to_addrs`）；WebSocket 直接拨这组地址，Host 头和 TLS SNI 仍用 URL 里的主机名。
//! 两条路径都不跟随重定向：reqwest 用 `Policy::none()`，tungstenite 收到非 101 时直接报错。

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, LazyLock};

use rusqlite::params;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::rustls;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::WebSocketStream;
use url::Host;

use crate::plugin::codes::PLUGIN_HOST_NET_FAILED;
use crate::plugin::host_net::{resolve_target_with, HostLookup, NetTargetPolicy};
use crate::plugin::host_permissions::HOST_PERMISSION_NET_LOCAL;
use crate::storage::db::user_schema::open_user_db;

use crate::plugin_events::{EventSpec, CONNECT_TIMEOUT};

const EVENT_URL_INVALID: &str = "PLUGIN_EVENT_URL_INVALID";
const SECURE_WEBSOCKET_SCHEME: &str = "wss";

pub(super) trait EventIo: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> EventIo for T {}
pub(super) type EventWebSocket = WebSocketStream<Box<dyn EventIo>>;

/// tokio-tungstenite 未开 TLS feature：wss 由这里自己用 tokio-rustls 拨，根证书取 webpki-roots。
static TLS_CONFIG: LazyLock<Option<Arc<rustls::ClientConfig>>> = LazyLock::new(|| {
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

/// 判定通过的连接目标。域名目标带着本次解析出的地址，本次连接只能拨这组地址；
/// IP 字面量目标为 `None`，直接拨 URL 里的地址。
pub(super) struct PinnedTarget {
    resolved: Option<(String, Vec<SocketAddr>)>,
}

impl PinnedTarget {
    pub(super) fn pin(&self, builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        match &self.resolved {
            Some((domain, addrs)) => builder.resolve_to_addrs(domain, addrs),
            None => builder,
        }
    }

    fn socket_addrs(&self, url: &url::Url) -> Result<Vec<SocketAddr>, DialError> {
        if let Some((_, addrs)) = &self.resolved {
            return Ok(addrs.clone());
        }
        let port = url.port_or_known_default().ok_or_else(url_invalid)?;
        let ip = match url.host() {
            Some(Host::Ipv4(ip)) => IpAddr::V4(ip),
            Some(Host::Ipv6(ip)) => IpAddr::V6(ip),
            _ => return Err(url_invalid()),
        };
        Ok(vec![SocketAddr::new(ip, port)])
    }
}

/// WebSocket 拨号失败。不直接返回 `tungstenite::Error`：它带完整 HTTP 响应，体积太大。
pub(super) enum DialError {
    /// 服务端对升级请求回 401，调用方可以强制刷新 OAuth 后重试一次。
    Unauthorized,
    Failed(String),
}

impl From<WsError> for DialError {
    fn from(error: WsError) -> Self {
        match error {
            WsError::Http(response) if response.status() == StatusCode::UNAUTHORIZED => {
                Self::Unauthorized
            }
            other => Self::Failed(other.to_string()),
        }
    }
}

impl From<std::io::Error> for DialError {
    fn from(error: std::io::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

fn url_invalid() -> DialError {
    DialError::Failed(EVENT_URL_INVALID.to_owned())
}

/// 每次建连前调用：重新读取 `net.local` 授权，重新解析并判定频道 URL 的目标。
/// 被拒时返回 `PLUGIN_HOST_NET_PRIVATE_TARGET:<说明>`，此时还没有解析凭据、没有发出请求。
pub(super) async fn guard_target(
    spec: &EventSpec,
    lookup: &HostLookup,
) -> Result<PinnedTarget, String> {
    let url = url::Url::parse(&spec.channel.url).map_err(|_| EVENT_URL_INVALID.to_owned())?;
    let policy = net_target_policy(spec)?;
    let resolved = resolve_target_with(&url, policy, CONNECT_TIMEOUT, lookup)
        .await
        .map_err(|error| format!("{}:{}", error.code, error.message))?;
    Ok(PinnedTarget { resolved })
}

/// 与 Worker `host.net.fetch` 相同的取法：该频道所属 Worker 是否持有生效的 `net.local` grant。
fn net_target_policy(spec: &EventSpec) -> Result<NetTargetPolicy, String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1
            FROM plugin_worker_grant grant_record
            JOIN plugin_registry plugin ON plugin.plugin_id=grant_record.plugin_id
            WHERE grant_record.plugin_id=?1
              AND grant_record.worker_id=?2
              AND grant_record.permission=?3
              AND grant_record.granted=1
              AND grant_record.revoked_at IS NULL
              AND plugin.status='enabled'
        )",
        params![
            spec.plugin_id,
            spec.channel.worker,
            HOST_PERMISSION_NET_LOCAL
        ],
        |row| row.get::<_, bool>(0),
    )
    .map(NetTargetPolicy::from_local_grant)
    .map_err(|error| error.to_string())
}

/// 拨固定地址并完成 WebSocket 握手。`request` 由原 URL 构造，Host 头保持原主机名；
/// wss 的 SNI 与证书校验同样用原主机名。
pub(super) async fn dial_websocket(
    target: &PinnedTarget,
    url: &url::Url,
    request: Request,
) -> Result<EventWebSocket, DialError> {
    let addrs = target.socket_addrs(url)?;
    let tcp = TcpStream::connect(addrs.as_slice()).await?;
    let io: Box<dyn EventIo> = if url.scheme() == SECURE_WEBSOCKET_SCHEME {
        let config = TLS_CONFIG
            .clone()
            .ok_or_else(|| DialError::Failed(PLUGIN_HOST_NET_FAILED.to_owned()))?;
        let tls = tokio_rustls::TlsConnector::from(config)
            .connect(server_name(url)?, tcp)
            .await?;
        Box::new(tls)
    } else {
        Box::new(tcp)
    };
    let (stream, _) = tokio_tungstenite::client_async(request, io).await?;
    Ok(stream)
}

fn server_name(url: &url::Url) -> Result<ServerName<'static>, DialError> {
    match url.host() {
        Some(Host::Domain(domain)) => {
            ServerName::try_from(domain.to_owned()).map_err(|_| url_invalid())
        }
        Some(Host::Ipv4(ip)) => Ok(ServerName::from(IpAddr::V4(ip))),
        Some(Host::Ipv6(ip)) => Ok(ServerName::from(IpAddr::V6(ip))),
        None => Err(url_invalid()),
    }
}

#[cfg(test)]
#[path = "target_live_tests.rs"]
mod live_tests;
#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
