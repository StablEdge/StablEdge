use super::constants::{
    FAVICON_FETCH_TIMEOUT_SECS, FAVICON_HTML_SCAN_MAX_BYTES, FAVICON_MAX_BYTES,
    FAVICON_SERVICE_FALLBACKS, FAVICON_STATIC_FALLBACK_PATHS, FAVICON_USER_AGENT,
};
use super::helpers::parse_allowed_url;
use super::preview_protocol::PREVIEW_HTTP_HOST;
use crate::commands::error::CommandResult;
use base64::Engine;
use url::Url;

/// 抓取站点 favicon 并转成 `data:` URL 供前端标签图标渲染。
///
/// 网络出口收敛在宿主（§6：前端 CSP `img-src` 不放宽到任意 https，`data:` 已在
/// 白名单内）。仅对 `http`/`https` 生效。探测顺序（任一命中即返回）：
/// 1. 约定俗成的 `<origin>/favicon.ico`；
/// 2. 页面 HTML 里 `<link rel=icon>` 声明的图标（支持 svg/png 等，排除仅供
///    系统单色着色、直接显示会变成纯黑/纯白色块的 `mask-icon`）；
/// 3. 页面声明的 Web App Manifest（`<link rel=manifest>`）里的 `icons` 数组，
///    按声明宽度从大到小尝试——不少 PWA/SPA 站点只在 manifest 里登记图标，
///    `<head>` 没有独立的 `<link rel=icon>`，光靠第 2 步会大面积落空；
/// 4. 均未命中时，按 Apple 触屏图标的路径惯例做最后兜底
///    （[`FAVICON_STATIC_FALLBACK_PATHS`]）。
/// 5. 仍然落空时请求公共 favicon 索引服务（[`FAVICON_SERVICE_FALLBACKS`]），只
///    传 host，不传 URL path/query。很多浏览器新标签页也依赖类似索引补齐长尾站点。
///
/// content-type 缺失或不规范时按 magic bytes 兜底嗅探；任何网络错误 / 超限
/// 一律返回 `None`，前端回退到默认地球图标。
#[tauri::command]
#[specta::specta]
pub async fn browser_tab_fetch_favicon(url: String) -> CommandResult<Option<String>> {
    const OP: &str = "browser_tab_fetch_favicon";
    let parsed = parse_allowed_url(OP, &url)?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Ok(None);
    }
    // 本地预览页（Windows 上是 http://stabledge-preview.localhost）没有站点图标，
    // 且 `*.localhost` 会解析到回环地址，不能拿去发真实请求。
    let Some(host) = parsed.host_str().filter(|h| *h != PREVIEW_HTTP_HOST) else {
        return Ok(None);
    };
    let origin = match parsed.port() {
        Some(port) => format!("{}://{host}:{port}", parsed.scheme()),
        None => format!("{}://{host}", parsed.scheme()),
    };
    let Some(client) = favicon_http_client() else {
        return Ok(None);
    };

    if let Some(data_url) = fetch_favicon_data_url(&client, &format!("{origin}/favicon.ico")).await
    {
        return Ok(Some(data_url));
    }
    if let Some(data_url) = favicon_from_page(&client, parsed.as_str()).await {
        return Ok(Some(data_url));
    }
    for path in FAVICON_STATIC_FALLBACK_PATHS {
        if let Some(data_url) = fetch_favicon_data_url(&client, &format!("{origin}{path}")).await {
            return Ok(Some(data_url));
        }
    }
    for candidate in favicon_service_candidates(host) {
        if let Some(data_url) = fetch_favicon_data_url(&client, &candidate).await {
            return Ok(Some(data_url));
        }
    }
    Ok(None)
}

/// 生成第三方 favicon 索引服务候选 URL。只嵌入经编码的 host。
pub(super) fn favicon_service_candidates(host: &str) -> Vec<String> {
    let encoded = urlencoding::encode(host);
    FAVICON_SERVICE_FALLBACKS
        .iter()
        .map(|template| template.replace("{host}", encoded.as_ref()))
        .collect()
}

fn favicon_http_client() -> Option<reqwest::Client> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static(
            "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        ),
    );
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(FAVICON_FETCH_TIMEOUT_SECS))
        .user_agent(FAVICON_USER_AGENT)
        .default_headers(headers)
        .build()
        .ok()
}

/// 按 magic bytes 推断图标 MIME；用于 content-type 缺失 / 谎报时兜底。
pub(super) fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon");
    }
    if bytes.starts_with(&[0x47, 0x49, 0x46, 0x38]) {
        return Some("image/gif");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    let head_len = bytes.len().min(1024);
    if let Ok(head) = std::str::from_utf8(&bytes[..head_len]) {
        if head.to_ascii_lowercase().contains("<svg") {
            return Some("image/svg+xml");
        }
    }
    None
}

async fn fetch_favicon_data_url(client: &reqwest::Client, candidate: &str) -> Option<String> {
    let resp = match client.get(candidate).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return None,
    };
    let header_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|ct| ct.split(';').next())
        .map(|m| m.trim().to_ascii_lowercase());
    let bytes = match resp.bytes().await {
        Ok(b) if !b.is_empty() && b.len() <= FAVICON_MAX_BYTES => b,
        _ => return None,
    };
    let mime = match header_mime {
        Some(m) if m.starts_with("image/") => m,
        _ => sniff_image_mime(&bytes)?.to_string(),
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{b64}"))
}

async fn favicon_from_page(client: &reqwest::Client, page_url: &str) -> Option<String> {
    let resp = match client.get(page_url).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return None,
    };
    let base = resp.url().clone();
    let bytes = resp.bytes().await.ok()?;
    let scan_len = bytes.len().min(FAVICON_HTML_SCAN_MAX_BYTES);
    let html = String::from_utf8_lossy(&bytes[..scan_len]).into_owned();

    for href in extract_icon_hrefs(&html) {
        let Ok(abs) = base.join(&href) else {
            continue;
        };
        if !matches!(abs.scheme(), "http" | "https") {
            continue;
        }
        if let Some(data_url) = fetch_favicon_data_url(client, abs.as_str()).await {
            return Some(data_url);
        }
    }

    let manifest_href = extract_manifest_href(&html)?;
    let manifest_url = base.join(&manifest_href).ok()?;
    favicon_from_manifest(client, &manifest_url).await
}

async fn favicon_from_manifest(client: &reqwest::Client, manifest_url: &Url) -> Option<String> {
    if !matches!(manifest_url.scheme(), "http" | "https") {
        return None;
    }
    let resp = match client.get(manifest_url.clone()).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return None,
    };
    let base = resp.url().clone();
    let bytes = match resp.bytes().await {
        Ok(b) if !b.is_empty() && b.len() <= FAVICON_MAX_BYTES => b,
        _ => return None,
    };
    let manifest: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    for src in rank_manifest_icon_srcs(&manifest) {
        let Ok(abs) = base.join(&src) else {
            continue;
        };
        if !matches!(abs.scheme(), "http" | "https") {
            continue;
        }
        if let Some(data_url) = fetch_favicon_data_url(client, abs.as_str()).await {
            return Some(data_url);
        }
    }
    None
}

/// 从 manifest `icons` 取出 `src`，按声明宽度从大到小排序。
pub(super) fn rank_manifest_icon_srcs(manifest: &serde_json::Value) -> Vec<String> {
    let Some(icons) = manifest.get("icons").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut candidates: Vec<(u32, String)> = icons
        .iter()
        .filter_map(|icon| {
            let src = icon.get("src")?.as_str()?.trim();
            if src.is_empty() {
                return None;
            }
            let width = icon
                .get("sizes")
                .and_then(|s| s.as_str())
                .and_then(|s| s.split(['x', 'X']).next())
                .and_then(|w| w.parse::<u32>().ok())
                .unwrap_or(0);
            Some((width, src.to_string()))
        })
        .collect();
    candidates.sort_by_key(|(width, _)| std::cmp::Reverse(*width));
    candidates.into_iter().map(|(_, src)| src).collect()
}

/// 从 HTML 中提取所有 `rel` 含 `icon` 的 `<link>` 的 `href`（按文档顺序）。
pub(super) fn extract_icon_hrefs(html: &str) -> Vec<String> {
    let Ok(link_re) = regex::Regex::new(r#"(?is)<link\b[^>]*>"#) else {
        return Vec::new();
    };
    let Ok(rel_re) = regex::Regex::new(r#"(?is)\brel\s*=\s*["']([^"']*)["']"#) else {
        return Vec::new();
    };
    let Ok(href_re) = regex::Regex::new(r#"(?is)\bhref\s*=\s*["']([^"']*)["']"#) else {
        return Vec::new();
    };
    let mut hrefs = Vec::new();
    for tag in link_re.find_iter(html) {
        let tag = tag.as_str();
        let rel_ok = rel_re
            .captures(tag)
            .map(|c| {
                let rel = c[1].to_ascii_lowercase();
                rel.contains("icon") && !rel.contains("mask-icon")
            })
            .unwrap_or(false);
        if !rel_ok {
            continue;
        }
        if let Some(c) = href_re.captures(tag) {
            let href = c[1].trim();
            if !href.is_empty() {
                hrefs.push(href.to_string());
            }
        }
    }
    hrefs
}

/// 提取 `<link rel=manifest>` 的首个非空 `href`。
pub(super) fn extract_manifest_href(html: &str) -> Option<String> {
    let link_re = regex::Regex::new(r#"(?is)<link\b[^>]*>"#).ok()?;
    let rel_re = regex::Regex::new(r#"(?is)\brel\s*=\s*["']([^"']*)["']"#).ok()?;
    let href_re = regex::Regex::new(r#"(?is)\bhref\s*=\s*["']([^"']*)["']"#).ok()?;
    for tag in link_re.find_iter(html) {
        let tag = tag.as_str();
        let rel_ok = rel_re
            .captures(tag)
            .map(|c| {
                c[1].to_ascii_lowercase()
                    .split_whitespace()
                    .any(|token| token == "manifest")
            })
            .unwrap_or(false);
        if !rel_ok {
            continue;
        }
        if let Some(c) = href_re.captures(tag) {
            let href = c[1].trim();
            if !href.is_empty() {
                return Some(href.to_string());
            }
        }
    }
    None
}
