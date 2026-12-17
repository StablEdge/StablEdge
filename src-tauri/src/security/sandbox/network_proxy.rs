use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use rand::{rngs::OsRng, RngCore};
use std::io;
use std::net::{Ipv6Addr, SocketAddr};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

use crate::security::server::auth::token_matches;

const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_CONNECTIONS: usize = 16;
pub(crate) const PROXY_USERNAME: &str = "stabledge";
const CONNECT_METHOD: &str = "CONNECT";
const IPV6_OPEN: char = '[';
const IPV6_CLOSE_WITH_PORT: &str = "]:";
const PORT_SEPARATOR: char = ':';
const PROXY_AUTHORIZATION_HEADER: &str = "proxy-authorization";
const FORBIDDEN_RESPONSE: &[u8] = b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n";
const ESTABLISHED_RESPONSE: &[u8] = b"HTTP/1.1 200 Connection Established\r\n\r\n";

/// 一次 Skill 脚本调用专用的 CONNECT 代理。不核对域名、地址段和端口（含内网、任意端口），
/// 只检查两项：方法必须是 CONNECT、必须带本次的 Basic 令牌。不做 TLS 中间人，证书由脚本
/// 自己的客户端校验。
pub struct NetworkProxy {
    port: u16,
    token: String,
    shutdown: watch::Sender<bool>,
}

impl NetworkProxy {
    pub async fn start() -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        let mut token_bytes = [0_u8; 32];
        OsRng.fill_bytes(&mut token_bytes);
        let token = URL_SAFE_NO_PAD.encode(token_bytes);
        let expected_auth = proxy_authorization(&token);
        let (shutdown, receiver) = watch::channel(false);
        tokio::spawn(serve(listener, Arc::new(expected_auth), receiver));
        Ok(Self {
            port,
            token,
            shutdown,
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn proxy_url(&self) -> String {
        format!(
            "http://{PROXY_USERNAME}:{}@127.0.0.1:{}",
            self.token, self.port
        )
    }
}

impl Drop for NetworkProxy {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
    }
}

async fn serve(
    listener: TcpListener,
    expected_auth: Arc<String>,
    mut shutdown: watch::Receiver<bool>,
) {
    let permits = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        tokio::select! {
            _ = shutdown.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { break };
                let Ok(permit) = Arc::clone(&permits).try_acquire_owned() else { continue };
                let expected_auth = Arc::clone(&expected_auth);
                tokio::spawn(async move {
                    let _permit = permit;
                    let _ = handle(stream, &expected_auth).await;
                });
            }
        }
    }
}

async fn handle(mut client: TcpStream, expected_auth: &str) -> io::Result<()> {
    let header = read_header(&mut client).await?;
    let text = std::str::from_utf8(&header)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid proxy request"))?;
    let Some((host, port)) = authorized_connect_target(text, expected_auth) else {
        client.write_all(FORBIDDEN_RESPONSE).await?;
        return Ok(());
    };
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await?
        .collect();
    let mut upstream = connect_first(&addresses).await?;
    client.write_all(ESTABLISHED_RESPONSE).await?;
    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

fn authorized_connect_target(text: &str, expected_auth: &str) -> Option<(String, u16)> {
    let mut lines = text.split("\r\n");
    let first = lines.next().unwrap_or_default();
    let mut request = first.split_whitespace();
    let method = request.next().unwrap_or_default();
    let authority = request.next().unwrap_or_default();
    let version = request.next().unwrap_or_default();
    // 口令比较走网关唯一的常量时间实现，不按前缀长度泄露耗时。
    let authorized = lines.any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case(PROXY_AUTHORIZATION_HEADER)
                && token_matches(Some(value.trim()), expected_auth)
        })
    });
    if method != CONNECT_METHOD || !supported_connect_version(version) || !authorized {
        return None;
    }
    parse_authority(authority)
}

/// `host:port` 或 `[IPv6]:port`。不带括号时 host 不能含 `:`，括号里必须是合法 IPv6；
/// 端口只接受 1-65535 的纯数字。格式不对返回 `None`（调用方回 403）。
fn parse_authority(authority: &str) -> Option<(String, u16)> {
    let (host, port) = if let Some(rest) = authority.strip_prefix(IPV6_OPEN) {
        let (address, port) = rest.split_once(IPV6_CLOSE_WITH_PORT)?;
        address.parse::<Ipv6Addr>().ok()?;
        (address, port)
    } else {
        let (host, port) = authority.rsplit_once(PORT_SEPARATOR)?;
        if host.is_empty() || host.contains(PORT_SEPARATOR) {
            return None;
        }
        (host, port)
    };
    if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let port = port.parse::<u16>().ok().filter(|port| *port != 0)?;
    Some((host.to_ascii_lowercase(), port))
}

fn proxy_authorization(token: &str) -> String {
    format!(
        "Basic {}",
        STANDARD.encode(format!("{PROXY_USERNAME}:{token}"))
    )
}

fn supported_connect_version(version: &str) -> bool {
    matches!(version, "HTTP/1.0" | "HTTP/1.1")
}

async fn read_header(stream: &mut TcpStream) -> io::Result<Vec<u8>> {
    let mut header = Vec::with_capacity(1024);
    let mut byte = [0_u8; 1];
    while header.len() < MAX_HEADER_BYTES {
        if stream.read(&mut byte).await? == 0 {
            break;
        }
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            return Ok(header);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "proxy header too large",
    ))
}

async fn connect_first(addresses: &[SocketAddr]) -> io::Result<TcpStream> {
    let mut last_error = None;
    for address in addresses {
        match TcpStream::connect(address).await {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| io::Error::other("no resolved address")))
}

#[cfg(test)]
#[path = "network_proxy_tests.rs"]
mod tests;
