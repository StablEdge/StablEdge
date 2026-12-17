//! URL 入口规则：scheme 白名单、`about:` 收窄、`file:` 需要后端能拦页面内请求。

use super::file_entry::normalize_url;
use super::*;
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::file_access::codes::ERROR_FILE_GUARD_UNAVAILABLE;
use crate::agent_browser::{AgentBrowserError, AgentBrowserState};
use std::sync::Arc;
use tokio::sync::RwLock;

const FILE_URL: &str = "file:///C:/workspace/page.html";

fn state_with(intercepts_files: bool) -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend {
        intercepts_files,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(AgentBrowserState::with_backend(mock.clone())));
    (state, mock)
}

#[test]
fn only_about_blank_is_allowed_among_about_pages() {
    assert_eq!(normalize_url("about:blank").unwrap(), "about:blank");
    for raw in [
        "about:version",
        "about:settings",
        "about:flags",
        "about:blank#x",
    ] {
        assert!(
            matches!(normalize_url(raw), Err(AgentBrowserError::Validation(_))),
            "{raw} must be rejected"
        );
    }
}

#[test]
fn browser_internal_and_wrapper_schemes_are_rejected() {
    for raw in [
        "view-source:file:///C:/secret.txt",
        "view-source:https://example.com/",
        "filesystem:file:///temporary/x",
        "blob:file:///0000-1111",
        "chrome://settings",
        "edge://version",
        "devtools://devtools/bundled/inspector.html",
        "javascript:alert(1)",
        "ftp://example.com/",
    ] {
        assert!(
            matches!(normalize_url(raw), Err(AgentBrowserError::Validation(_))),
            "{raw} must be rejected"
        );
    }
}

#[test]
fn data_and_file_urls_stay_in_the_whitelist() {
    assert!(normalize_url("data:text/html,<p>hi</p>").is_ok());
    assert_eq!(normalize_url(FILE_URL).unwrap(), FILE_URL);
}

#[tokio::test]
async fn file_url_is_refused_when_the_backend_cannot_intercept() {
    let (state, mock) = state_with(false);
    let err = open(&state, "t1", FILE_URL, false, false)
        .await
        .unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Unsupported(msg) if msg.starts_with(ERROR_FILE_GUARD_UNAVAILABLE)),
        "{err:?}"
    );
    assert!(mock.calls().is_empty(), "backend must not be asked to open");
}

#[tokio::test]
async fn file_url_reaches_a_backend_that_intercepts() {
    let (state, mock) = state_with(true);
    open(&state, "t1", FILE_URL, false, false).await.unwrap();
    assert!(
        mock.calls().iter().any(|call| call.contains(FILE_URL)),
        "{:?}",
        mock.calls()
    );
}

#[tokio::test]
async fn web_urls_do_not_need_file_interception() {
    let (state, _) = state_with(false);
    assert!(open(&state, "t1", "https://example.com/", false, false)
        .await
        .is_ok());
}
