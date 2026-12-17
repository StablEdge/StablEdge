//! 单测用的内存后端：记录调用、按预设返回。

use super::*;
use std::sync::Mutex;

#[derive(Debug, Default)]
pub struct MockBackend {
    pub calls: Mutex<Vec<String>>,
    pub eval_result: Mutex<Option<String>>,
    /// 非空时按顺序弹出作为 `evaluate` 返回（优先于 `eval_result`）。
    pub eval_sequence: Mutex<Vec<String>>,
    pub next_tab_seq: Mutex<u32>,
    /// 设为 `true` 模拟 Edge 后端（走 Cookie 同步路径）。
    pub cookie_sync: bool,
    /// `get_cookies` 的预设返回。
    pub exported_cookies: Mutex<Vec<CookieRecord>>,
    /// 设为 `true` 时下一次 `open` 模拟反爬升级：忽略 `reuse_tab`、返回新标签且
    /// `session_restarted = true`（用后自动复位）。
    pub restart_on_next_open: Mutex<bool>,
    /// 设为 `true` 模拟能拦截页面内 `file://` 的后端（Edge）。
    pub intercepts_files: bool,
}

impl MockBackend {
    pub fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    fn record(&self, entry: String) {
        self.calls.lock().unwrap().push(entry);
    }
}

impl BrowserBackend for MockBackend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebView2
    }

    fn open<'a>(
        &'a self,
        thread_id: &'a str,
        url: &'a str,
        reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>> {
        Box::pin(async move {
            self.record(format!("open:{thread_id}:{url}:{reuse_tab:?}"));
            let restarted = std::mem::take(&mut *self.restart_on_next_open.lock().unwrap());
            if let (Some(tab), false) = (reuse_tab, restarted) {
                return Ok(OpenOutcome::tab(tab));
            }
            let mut seq = self.next_tab_seq.lock().unwrap();
            *seq += 1;
            let tab_id = format!("mock-tab-{}", *seq);
            if restarted {
                return Ok(OpenOutcome {
                    tab_id,
                    notice: Some("mock antibot escalation".to_string()),
                    session_restarted: true,
                });
            }
            Ok(OpenOutcome::tab(tab_id))
        })
    }

    fn click<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record(format!("click:{thread_id}:{tab_id}:{selector}"));
            Ok(())
        })
    }

    fn type_text<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record(format!("type:{thread_id}:{tab_id}:{selector}:{text}"));
            Ok(())
        })
    }

    fn evaluate<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        _script: String,
    ) -> BoxFuture<'a, BackendResult<String>> {
        Box::pin(async move {
            self.record(format!("evaluate:{thread_id}:{tab_id}"));
            {
                let mut seq = self.eval_sequence.lock().unwrap();
                if !seq.is_empty() {
                    return Ok(seq.remove(0));
                }
            }
            Ok(self
                .eval_result
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_else(|| r#"{"ok":true,"value":""}"#.to_string()))
        })
    }

    fn screenshot_png<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>> {
        Box::pin(async move {
            self.record(format!("screenshot:{thread_id}:{tab_id}"));
            // 1x1 透明 PNG。
            Ok(vec![
                0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
                0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
                0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
                0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
                0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
            ])
        })
    }

    fn close_tab<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record(format!("close_tab:{thread_id}:{tab_id}"));
            Ok(())
        })
    }

    fn close_all<'a>(&'a self, thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record(format!("close_all:{thread_id}"));
            Ok(())
        })
    }

    fn press_key<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        key: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record(format!("press_key:{thread_id}:{tab_id}:{key}"));
            Ok(())
        })
    }

    fn supports_cookie_sync(&self) -> bool {
        self.cookie_sync
    }

    fn set_cookies<'a>(
        &'a self,
        thread_id: &'a str,
        cookies: Vec<CookieRecord>,
    ) -> BoxFuture<'a, BackendResult<InjectReport>> {
        Box::pin(async move {
            self.record(format!("set_cookies:{thread_id}:{}", cookies.len()));
            Ok(InjectReport::all_applied(cookies.len()))
        })
    }

    fn get_cookies<'a>(
        &'a self,
        thread_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<CookieRecord>>> {
        Box::pin(async move {
            self.record(format!("get_cookies:{thread_id}"));
            Ok(self.exported_cookies.lock().unwrap().clone())
        })
    }

    fn shutdown_all<'a>(&'a self) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.record("shutdown_all".to_string());
            Ok(())
        })
    }

    fn intercepts_file_requests(&self) -> bool {
        self.intercepts_files
    }

    /// 与 Edge 后端一致：支持 Cookie 同步的那种也能按 thread 换独立 profile。
    fn supports_isolated_profile(&self) -> bool {
        self.cookie_sync
    }

    /// 记录为 `profile:<thread>:<目录 | none>`。
    fn set_profile_override<'a>(
        &'a self,
        thread_id: &'a str,
        dir: Option<PathBuf>,
    ) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let shown = dir.map_or_else(|| "none".to_string(), |d| d.display().to_string());
            self.record(format!("profile:{thread_id}:{shown}"));
            false
        })
    }
}
