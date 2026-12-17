//! 宿主里共用的一份 [`KbClient`]：手机随行（`mobile::business::headless::kb`）和终端桥（`tui_bridge::kb_read`）
//! 共享连接池与搜索索引缓存，不各建一份。凭据每次请求向 broker 取租约，这里不持有 token。

use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use super::{KbAckError, KbClient, DEFAULT_REQUEST_TIMEOUT};

/// §76 宿主码里调用方要按码分流的几个（其余归「其他失败」）。
pub(crate) mod host_codes {
    #[cfg_attr(feature = "me", allow(unused_imports))]
    pub(crate) use super::super::codes::KB_CLIENT_UNREACHABLE;
    /// 其余几个只给终端桥的码表对照测试用（桥码逐字等于这里的码）。
    #[cfg(test)]
    #[cfg_attr(feature = "me", allow(unused_imports))]
    pub(crate) use super::super::codes::{
        KB_CLIENT_BAD_REQUEST, KB_CLIENT_FORBIDDEN, KB_CLIENT_NOT_FOUND, KB_CLIENT_NOT_SIGNED_IN,
    };
}

static CLIENT: OnceLock<KbClient> = OnceLock::new();

/// 第一次用时按宿主 broker 建好（宿主状态要已就绪）。
pub(crate) fn shared_client() -> &'static KbClient {
    CLIENT.get_or_init(|| {
        let broker = crate::host::app_state().credential_broker.clone();
        KbClient::from_broker(broker, DEFAULT_REQUEST_TIMEOUT)
    })
}

/// 给一次调用包上截止时间；到点回 [`KbClient::deadline_exceeded`]。
pub(crate) async fn within<T>(
    deadline: Duration,
    call: impl Future<Output = Result<T, KbAckError>>,
) -> Result<T, KbAckError> {
    tokio::time::timeout(deadline, call)
        .await
        .unwrap_or_else(|_| Err(KbClient::deadline_exceeded()))
}
