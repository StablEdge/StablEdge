//! 纯终端宿主的兜底后端：没有内嵌 WebView2，系统 Edge 又缺失 / 过旧 / 被环境变量强制
//! 走 webview2 时落到这里。每个动作都回 `AGENT_BROWSER_UNAVAILABLE`，提示用户装 Edge。
//!
//! `kind()` 仍报 `WebView2`：`BackendKind` 是前端与生成代码共用的取值，不能加变体；
//! 纯终端没有设置页读它。

use super::{BackendKind, BackendResult, BoxFuture, BrowserBackend, OpenOutcome};
use crate::agent_browser::AgentBrowserError;

/// 纯终端宿主没有可用浏览器时的错误码（`docs/error-codes.md` §72.2）。
pub const AGENT_BROWSER_UNAVAILABLE: &str = "AGENT_BROWSER_UNAVAILABLE";

/// 占位后端：所有动作都失败，提示安装 Microsoft Edge。
#[derive(Debug, Default)]
pub struct UnavailableBackend;

fn unavailable<T>() -> BackendResult<T> {
    Err(AgentBrowserError::Unsupported(format!(
        "{AGENT_BROWSER_UNAVAILABLE}: 需要安装 Microsoft Edge（纯终端宿主的后台浏览器只用系统 Edge），\
         安装或升级后重试"
    )))
}

impl BrowserBackend for UnavailableBackend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebView2
    }

    fn open<'a>(
        &'a self,
        _thread_id: &'a str,
        _url: &'a str,
        _reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>> {
        Box::pin(async { unavailable() })
    }

    fn click<'a>(
        &'a self,
        _thread_id: &'a str,
        _tab_id: &'a str,
        _selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async { unavailable() })
    }

    fn type_text<'a>(
        &'a self,
        _thread_id: &'a str,
        _tab_id: &'a str,
        _selector: &'a str,
        _text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async { unavailable() })
    }

    fn evaluate<'a>(
        &'a self,
        _thread_id: &'a str,
        _tab_id: &'a str,
        _script: String,
    ) -> BoxFuture<'a, BackendResult<String>> {
        Box::pin(async { unavailable() })
    }

    fn screenshot_png<'a>(
        &'a self,
        _thread_id: &'a str,
        _tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>> {
        Box::pin(async { unavailable() })
    }

    fn close_tab<'a>(
        &'a self,
        _thread_id: &'a str,
        _tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        // 什么都没开过，关闭视为成功，免得收尾路径报错。
        Box::pin(async { Ok(()) })
    }

    fn close_all<'a>(&'a self, _thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async { Ok(()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn actions_fail_with_unavailable_code() {
        let backend = UnavailableBackend;
        let err = backend
            .open("t1", "https://example.com", None)
            .await
            .unwrap_err();
        assert!(err
            .to_string()
            .starts_with(&format!("{AGENT_BROWSER_UNAVAILABLE}: ")));
        assert!(backend.screenshot_png("t1", "x").await.is_err());
        assert!(backend.close_all("t1").await.is_ok());
    }
}
