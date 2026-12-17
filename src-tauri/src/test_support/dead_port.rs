//! 「这个端口上没有服务」的测试夹具。
//!
//! 旧写法是先绑 `127.0.0.1:0` 拿到端口再立刻放掉。`test:rust` 多线程并行时，别的测试起模拟服务
//! 也绑端口 0，可能正好拿到这个刚放掉的端口，请求就打到别人的服务上，偶发拿到错误的错误码。
//!
//! 这里改成只 bind 不 listen，并在夹具存活期间一直占着：别人拿不到这个端口，连过去又会被拒绝
//! （Linux 和 Windows 都是），正好是「端口上没服务」的语义。不用 9 这类保留端口，因为机器上
//! 可能真跑着对应服务。

use std::net::SocketAddr;

use tokio::net::TcpSocket;

const LOOPBACK_ANY_PORT: &str = "127.0.0.1:0";

/// 占着一个不监听的本机端口；被 drop 之前别的测试拿不到它。
pub(crate) struct DeadPort {
    _socket: TcpSocket,
    addr: SocketAddr,
}

impl DeadPort {
    pub(crate) fn new() -> Self {
        let socket = TcpSocket::new_v4().expect("create tcp socket");
        socket
            .bind(LOOPBACK_ANY_PORT.parse().expect("loopback addr"))
            .expect("bind loopback port 0");
        let addr = socket.local_addr().expect("bound local addr");
        Self {
            _socket: socket,
            addr,
        }
    }

    pub(crate) fn port(&self) -> u16 {
        self.addr.port()
    }

    /// `http://127.0.0.1:<port>`，不带结尾斜杠。
    pub(crate) fn http_base(&self) -> String {
        format!("http://{}", self.addr)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn connecting_is_refused_while_the_port_stays_reserved() {
        let dead = DeadPort::new();
        assert_ne!(dead.port(), 0);
        let err = tokio::net::TcpStream::connect(dead.addr).await.unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::ConnectionRefused);
        let taken = std::net::TcpListener::bind(dead.addr);
        assert!(
            taken.is_err(),
            "port must stay reserved while the fixture lives"
        );
    }
}
