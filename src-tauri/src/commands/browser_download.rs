//! 内嵌浏览器标签「右键另存为 / 下载」的落盘策略（纯逻辑，无 Tauri 依赖）。
//!
//! WebView2 / WKWebView 的原生下载（右键「图片另存为」「链接另存为」、页面触发
//! 的 `download` 属性等）由宿主 `commands::browser_tab` 的 `on_download` 回调接管。
//! 本模块负责把浏览器下载资源落到当前项目工作区：既包含 WebView 原生下载的
//! 落点计算，也包含注入脚本兜底菜单触发的宿主下载（`stabledge-download://`）。
//!
//! 设计要点：
//!
//! - **落点收敛在工作区**：根目录优先取当前活动工作区，否则回退 Projects home
//!   （与 `FileSecurityGuard` 的可写 allowlist 同源——两者都读 `user.db` 运行时
//!   状态）。再固定追加 [`DOWNLOADS_SUBDIR`] 子目录，避免直接污染工作区根。
//! - **文件名只取末段并清洗**：从 URL 末段推断文件名，剥离路径分隔符、控制字符与
//!   前导点，杜绝 `..` 目录穿越；推不出名字时退化为 [`DEFAULT_DOWNLOAD_STEM`]。
//! - **同名去重**：已存在则追加 ` (n)` 后缀（浏览器惯例），上限 [`DOWNLOAD_DEDUP_MAX`]
//!   防御极端目录。
//!
//! 落盘后的事件回传（`browser_tab_downloaded`）与安全 scope 由调用方
//! `commands::browser_tab` 负责，本模块不触达 Tauri / AppState。

use crate::ipc::{
    constants::{events, windows as win_labels},
    payloads::BrowserTabDownloadedPayload,
};
use crate::storage::workspace_runtime::WorkspaceRuntime;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

/// 工作区内承载浏览器下载文件的固定子目录名。
const DOWNLOADS_SUBDIR: &str = "downloads";

/// 推断不出文件名时的兜底主名（无扩展名；用户可在文件树重命名）。
const DEFAULT_DOWNLOAD_STEM: &str = "download";

/// 同名去重的最大尝试次数；超过即退回带后缀的最后一次候选，避免无界循环。
const DOWNLOAD_DEDUP_MAX: u32 = 1000;

/// 右键菜单脚本触发的宿主下载超时（秒）。图片另存为应快速完成，避免长时间占用。
const SCRIPTED_DOWNLOAD_TIMEOUT_SECS: u64 = 30;

/// 宿主下载最大响应体（50 MiB）。该路径面向网页图片/小资源，不承担大文件下载器职责。
const SCRIPTED_DOWNLOAD_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// 页面内右键「保存到工作区」菜单用的宿主下载伪 scheme。
pub const SCRIPTED_DOWNLOAD_SCHEME: &str = "stabledge-download";

/// 响应 `Content-Type`（essence，已去参数小写）→ 落盘扩展名映射。
///
/// 仅在 URL 末段推不出扩展名时使用（存网页链接常见：`/article` → `article.html`）；
/// 只覆盖右键保存场景的常见类型，未命中保持无扩展名（用户可在文件树重命名）。
const CONTENT_TYPE_EXTENSIONS: &[(&str, &str)] = &[
    ("text/html", "html"),
    ("application/xhtml+xml", "html"),
    ("text/plain", "txt"),
    ("application/pdf", "pdf"),
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/svg+xml", "svg"),
];

/// 计算一次浏览器下载的最终落盘绝对路径。
///
/// 步骤：解析工作区下载目录 → 确保目录存在 → 从 URL 推断并清洗文件名 → 同名去重。
/// 目录创建失败时返回 `Err`（调用方据此放弃接管、让原生下载走默认行为）。
pub fn plan_download_path(user_root: &Path, url: &url::Url) -> Result<PathBuf, String> {
    plan_download_path_with_type(user_root, url, None)
}

/// 同 [`plan_download_path`]，可额外携带响应 `Content-Type` 用于补全扩展名。
///
/// 原生 `on_download` 回调拿不到响应头（走 [`plan_download_path`]）；宿主自行
/// 请求的脚本下载通道在收到响应后调用本函数。
pub fn plan_download_path_with_type(
    user_root: &Path,
    url: &url::Url,
    content_type: Option<&str>,
) -> Result<PathBuf, String> {
    let dir = resolve_download_dir(user_root)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("create download dir {}: {e}", dir.display()))?;
    let file_name = complete_file_name(url, content_type);
    Ok(unique_destination(&dir, &file_name))
}

/// 页面内「保存到工作区」菜单触发的宿主下载。
///
/// 这条路径作为 WebView 原生右键菜单不触发 `on_download` 时的兜底：外部页面用
/// `stabledge-download://save?url=...&referer=...` 把目标资源告诉宿主，宿主带
/// Referer 下载到同一个工作区 `downloads/` 子目录。Cookie 不在此路径暴露给宿主；
/// 若站点必须 Cookie 校验，仍需依赖原生 `on_download` 路径。
pub async fn download_url_to_workspace(
    user_root: &Path,
    url: &url::Url,
    referer: Option<&str>,
) -> Result<PathBuf, String> {
    super::browser_download_url::validate_download_url(url)?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(
            SCRIPTED_DOWNLOAD_TIMEOUT_SECS,
        ))
        .build()
        .map_err(|e| format!("build download client: {e}"))?;
    let mut req = client.get(url.as_str());
    if let Some(value) = referer.and_then(|r| reqwest::header::HeaderValue::from_str(r).ok()) {
        req = req.header(reqwest::header::REFERER, value);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("request failed with status {status}"));
    }
    if resp.content_length().unwrap_or(0) > SCRIPTED_DOWNLOAD_MAX_BYTES {
        return Err("download response too large".to_string());
    }
    // 落点在响应到达后才规划：URL 推不出扩展名时按 Content-Type 补全
    // （保存链接网页 `/article` → `article.html`）。
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = resp.bytes().await.map_err(|e| format!("read body: {e}"))?;
    if bytes.len() as u64 > SCRIPTED_DOWNLOAD_MAX_BYTES {
        return Err("download response too large".to_string());
    }
    let destination = plan_download_path_with_type(user_root, url, content_type.as_deref())?;
    tokio::fs::write(&destination, bytes)
        .await
        .map_err(|e| format!("write {}: {e}", destination.display()))?;
    Ok(destination)
}

/// 若 `target` 是注入脚本发出的 `stabledge-download://save?...` 请求，则启动宿主下载。
///
/// 返回 `true` 表示该新窗口请求已被本模块消费，调用方应 `Deny` 原生弹窗。
pub fn spawn_scripted_download_if_requested(
    app: &AppHandle,
    user_root: PathBuf,
    tab_id: String,
    target: &url::Url,
) -> bool {
    if target.scheme() != SCRIPTED_DOWNLOAD_SCHEME {
        return false;
    }

    let params: std::collections::HashMap<_, _> = target.query_pairs().into_owned().collect();
    let Some(raw_url) = params.get("url").cloned() else {
        emit_scripted_download_failed(app, tab_id);
        return true;
    };
    spawn_workspace_download(
        app,
        user_root,
        tab_id,
        raw_url,
        params.get("referer").cloned(),
    );
    true
}

/// 把目标资源异步下载到工作区并回传完成/失败事件。
///
/// 原生右键菜单（`browser_native_menu`，Windows）与注入式自绘菜单（非 Windows
/// 兜底）的共用入口：两条触发通道收敛到同一落盘 / 事件语义。
pub fn spawn_workspace_download(
    app: &AppHandle,
    user_root: PathBuf,
    tab_id: String,
    raw_url: String,
    referer: Option<String>,
) {
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        let parsed = match url::Url::parse(&raw_url) {
            Ok(u) => u,
            Err(e) => {
                tracing::warn!(
                    target: "stabledge::browser_download",
                    tab_id = tab_id.as_str(), error = %e,
                    "workspace browser download url rejected"
                );
                emit_scripted_download_failed(&app, tab_id);
                return;
            }
        };

        match download_url_to_workspace(&user_root, &parsed, referer.as_deref()).await {
            Ok(path) => emit_scripted_download_finished(&app, tab_id, path),
            Err(e) => {
                tracing::warn!(
                    target: "stabledge::browser_download",
                    tab_id = tab_id.as_str(), error = %e,
                    "workspace browser download failed"
                );
                emit_scripted_download_failed(&app, tab_id);
            }
        }
    });
}

fn emit_scripted_download_finished(app: &AppHandle, tab_id: String, path: PathBuf) {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    tracing::info!(
        target: "stabledge::browser_download",
        tab_id = tab_id.as_str(),
        "scripted browser download finished"
    );
    let _ = app.emit_to(
        win_labels::MAIN,
        events::BROWSER_TAB_DOWNLOADED,
        BrowserTabDownloadedPayload {
            tab_id,
            path: path.to_string_lossy().to_string(),
            file_name,
            success: true,
        },
    );
}

fn emit_scripted_download_failed(app: &AppHandle, tab_id: String) {
    let _ = app.emit_to(
        win_labels::MAIN,
        events::BROWSER_TAB_DOWNLOADED,
        BrowserTabDownloadedPayload {
            tab_id,
            path: String::new(),
            file_name: String::new(),
            success: false,
        },
    );
}

/// 工作区下载目录：`<活动工作区 | Projects home>/downloads`。
///
/// 与 `FileSecurityGuard` 同读 `user.db` 运行时状态；账号尚未配置全局目录时拒绝下载。
fn resolve_download_dir(user_root: &Path) -> Result<PathBuf, String> {
    let root = WorkspaceRuntime::load(user_root)
        .map_err(|error| format!("load workspace runtime: {error}"))?
        .workspace_root()
        .ok_or_else(|| "GLOBAL_HOME_NOT_CONFIGURED".to_string())?;
    Ok(root.join(DOWNLOADS_SUBDIR))
}

/// 推断文件名；URL 末段无扩展名且 `Content-Type` 命中映射时补全扩展名。
fn complete_file_name(url: &url::Url, content_type: Option<&str>) -> String {
    let file_name = infer_file_name(url);
    if !split_stem_ext(&file_name).1.is_empty() {
        return file_name;
    }
    match content_type.and_then(extension_for_content_type) {
        Some(ext) => format!("{file_name}.{ext}"),
        None => file_name,
    }
}

/// `Content-Type` essence（去 `; charset=...` 参数、小写）查 [`CONTENT_TYPE_EXTENSIONS`]。
fn extension_for_content_type(content_type: &str) -> Option<&'static str> {
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    CONTENT_TYPE_EXTENSIONS
        .iter()
        .find(|(ct, _)| *ct == essence)
        .map(|(_, ext)| *ext)
}

/// 从 URL 末段推断文件名并清洗；推不出则用 [`DEFAULT_DOWNLOAD_STEM`]。
fn infer_file_name(url: &url::Url) -> String {
    let raw = url
        .path_segments()
        .and_then(|mut segs| segs.rfind(|s| !s.is_empty()))
        .map(|s| {
            urlencoding::decode(s)
                .map(|d| d.into_owned())
                .unwrap_or_else(|_| s.to_string())
        })
        .unwrap_or_default();
    let cleaned = sanitize_file_name(&raw);
    if cleaned.is_empty() {
        DEFAULT_DOWNLOAD_STEM.to_string()
    } else {
        cleaned
    }
}

/// 把任意字符串压成单段安全文件名：只保留文件名分量、去掉控制字符与路径分隔符、
/// 剥离前导点（杜绝 `..` / 隐藏文件穿越）。
fn sanitize_file_name(raw: &str) -> String {
    // 防御嵌入分隔符：只取最后一段（`a/b\c` → `c`）。
    let last = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let filtered: String = last
        .chars()
        .filter(|c| !c.is_control() && !is_reserved_name_char(*c))
        .collect();
    filtered.trim().trim_start_matches('.').trim().to_string()
}

/// Windows / 跨平台都不安全的文件名保留字符。
fn is_reserved_name_char(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

/// 同名去重：`name.ext` 已存在则尝试 `name (1).ext` / `name (2).ext` …
fn unique_destination(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = split_stem_ext(file_name);
    let mut last = candidate;
    for i in 1..=DOWNLOAD_DEDUP_MAX {
        let name = format!("{stem} ({i}){ext}");
        let p = dir.join(&name);
        if !p.exists() {
            return p;
        }
        last = p;
    }
    last
}

/// 拆 `stem` 与 `.ext`（含点）。无扩展名 / 隐藏文件（`.gitignore`）时 `ext` 为空。
fn split_stem_ext(file_name: &str) -> (String, String) {
    match file_name.rfind('.') {
        // `.gitignore` 这类前导点文件不视为扩展名分隔。
        Some(idx) if idx > 0 => (file_name[..idx].to_string(), file_name[idx..].to_string()),
        _ => (file_name.to_string(), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn url(s: &str) -> url::Url {
        url::Url::parse(s).unwrap()
    }

    #[test]
    fn infers_name_from_url_last_segment() {
        assert_eq!(
            infer_file_name(&url("https://h.com/a/b/photo.jpg")),
            "photo.jpg"
        );
        assert_eq!(
            infer_file_name(&url("https://h.com/img/cat.PNG?x=1")),
            "cat.PNG"
        );
    }

    #[test]
    fn decodes_percent_encoded_name() {
        assert_eq!(
            infer_file_name(&url("https://h.com/my%20file.png")),
            "my file.png"
        );
    }

    #[test]
    fn falls_back_when_no_segment() {
        assert_eq!(
            infer_file_name(&url("https://h.com/")),
            DEFAULT_DOWNLOAD_STEM
        );
        assert_eq!(
            infer_file_name(&url("https://h.com")),
            DEFAULT_DOWNLOAD_STEM
        );
    }

    #[test]
    fn sanitize_strips_traversal_and_separators() {
        // 嵌入分隔符 / 穿越只保留末段且去前导点。
        assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_file_name("a\\b\\c.txt"), "c.txt");
        assert_eq!(sanitize_file_name("...hidden"), "hidden");
        assert_eq!(sanitize_file_name("na:me*?.png"), "name.png");
        assert_eq!(sanitize_file_name("   "), "");
    }

    #[test]
    fn completes_extension_from_content_type_when_url_has_none() {
        // 保存链接网页：URL 无扩展名 → 按 text/html 补 .html（含 charset 参数）。
        assert_eq!(
            complete_file_name(
                &url("https://h.com/article"),
                Some("text/html; charset=utf-8")
            ),
            "article.html"
        );
        assert_eq!(
            complete_file_name(&url("https://h.com/img/raw"), Some("image/PNG")),
            "raw.png"
        );
    }

    #[test]
    fn keeps_url_extension_over_content_type() {
        assert_eq!(
            complete_file_name(&url("https://h.com/photo.jpg"), Some("text/html")),
            "photo.jpg"
        );
    }

    #[test]
    fn leaves_name_untouched_for_unknown_or_missing_content_type() {
        assert_eq!(
            complete_file_name(&url("https://h.com/blob"), Some("application/x-unknown")),
            "blob"
        );
        assert_eq!(complete_file_name(&url("https://h.com/blob"), None), "blob");
    }

    #[test]
    fn split_stem_ext_handles_dotfiles_and_plain() {
        assert_eq!(split_stem_ext("photo.jpg"), ("photo".into(), ".jpg".into()));
        assert_eq!(
            split_stem_ext("archive.tar.gz"),
            ("archive.tar".into(), ".gz".into())
        );
        assert_eq!(split_stem_ext("README"), ("README".into(), String::new()));
        assert_eq!(
            split_stem_ext(".gitignore"),
            (".gitignore".into(), String::new())
        );
    }

    #[test]
    fn unique_destination_appends_suffix_on_collision() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        // 首个不冲突：原名。
        assert_eq!(unique_destination(d, "a.png"), d.join("a.png"));
        // 制造冲突后追加 (1)。
        std::fs::write(d.join("a.png"), b"x").unwrap();
        assert_eq!(unique_destination(d, "a.png"), d.join("a (1).png"));
        std::fs::write(d.join("a (1).png"), b"x").unwrap();
        assert_eq!(unique_destination(d, "a.png"), d.join("a (2).png"));
    }

    #[test]
    fn plan_download_path_rejects_unconfigured_global_home() {
        let dir = tempdir().unwrap();
        assert_eq!(
            resolve_download_dir(dir.path()).unwrap_err(),
            "GLOBAL_HOME_NOT_CONFIGURED"
        );
    }
}
