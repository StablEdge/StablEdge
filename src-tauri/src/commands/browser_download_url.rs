//! 宿主下载（`stabledge-download://` / 原生右键菜单「保存到工作区」）的 URL 前置校验。
//!
//! 从 `commands::browser_download::download_url_to_workspace` 抽出：只做纯判断，
//! 不发请求、不触达文件系统，便于单测覆盖每条拒绝规则。

use crate::commands::browser_tab::preview_protocol::PREVIEW_HTTP_HOST;
use crate::forge::constants::{SCHEME_HTTP, SCHEME_HTTPS};

/// 预览页资源被拒绝时的错误文案。
const PREVIEW_RESOURCE_REJECTED: &str =
    "preview resources are local files; save them from the file tree";

/// 校验宿主下载的目标 URL：只允许 http / https，且拒绝本地预览 host。
pub(crate) fn validate_download_url(url: &url::Url) -> Result<(), String> {
    if !matches!(url.scheme(), SCHEME_HTTP | SCHEME_HTTPS) {
        return Err(format!("unsupported download scheme: {}", url.scheme()));
    }
    // 本地预览页（Windows 上是 `http://stabledge-preview.localhost`）的资源只存在于宿主协议里，
    // `*.localhost` 会解析到回环地址，绝不能当成真实 http 去请求。
    if url.host_str() == Some(PREVIEW_HTTP_HOST) {
        return Err(PREVIEW_RESOURCE_REJECTED.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> url::Url {
        url::Url::parse(s).unwrap()
    }

    #[test]
    fn validate_download_url_allows_http_and_https() {
        assert_eq!(validate_download_url(&url("http://h.com/a.png")), Ok(()));
        assert_eq!(validate_download_url(&url("https://h.com/a.png")), Ok(()));
    }

    #[test]
    fn validate_download_url_rejects_other_schemes() {
        assert_eq!(
            validate_download_url(&url("file:///C:/a.png")),
            Err("unsupported download scheme: file".to_string())
        );
        assert_eq!(
            validate_download_url(&url("ftp://h.com/a.png")),
            Err("unsupported download scheme: ftp".to_string())
        );
        assert_eq!(
            validate_download_url(&url("data:text/plain,hi")),
            Err("unsupported download scheme: data".to_string())
        );
    }

    #[test]
    fn validate_download_url_rejects_preview_host() {
        let preview = format!("http://{PREVIEW_HTTP_HOST}/root/a.png");
        assert_eq!(
            validate_download_url(&url(&preview)),
            Err("preview resources are local files; save them from the file tree".to_string())
        );
        let preview_https = format!("https://{PREVIEW_HTTP_HOST}/root/a.png");
        assert!(validate_download_url(&url(&preview_https)).is_err());
    }
}
