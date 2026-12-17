//! 预览 URL ↔ 本地路径映射、root-id 与根注册表。
//!
//! 预览 URL = `<origin>/<root-id>/<逐段 percent-encode 的相对路径>`。root-id 只是
//! 根路径的摘要，真实路径只存在宿主内存的注册表里：页面看不到绝对路径，未登记的
//! root-id 一律 404。注册表是进程级的，账号切换后旧根仍在表里，但每次取文件都会
//! 重新过当前 `fs_guard`，不会因此越权。

use super::constants::{PREVIEW_URL_HOST, PREVIEW_URL_SCHEME, ROOT_ID_HEX_LEN, VERBATIM_PREFIX};
use crate::security::path_norm::{is_filesystem_root, norm, path_starts_with, strip_unc_prefix};
use crate::security::FileSecurityGuard;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use url::Url;

/// 路径段非法时的拒绝原因（handler 映射成 400）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BadPreviewPath;

/// 解析后的预览请求路径。`is_dir` 表示以 `/` 结尾或只有 root-id（取 index.html）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewPath {
    pub root_id: String,
    pub segments: Vec<String>,
    pub is_dir: bool,
}

/// root-id 的规范化输入：去 `\\?\`、分隔符统一为 `/`、去尾部 `/`（盘符根除外），
/// `case_fold` 为真（Windows）时转小写。金样见 `tests/fixtures/preview_root_id_vectors.json`。
pub(crate) fn normalize_root_key(raw: &str, case_fold: bool) -> String {
    let stripped = raw.strip_prefix(VERBATIM_PREFIX).unwrap_or(raw);
    let mut key = stripped.replace('\\', "/");
    while key.len() > 1 && key.ends_with('/') && !key.ends_with(":/") {
        key.pop();
    }
    if case_fold {
        key = key.to_lowercase();
    }
    key
}

/// SHA-256(规范化路径) 的前 [`ROOT_ID_HEX_LEN`] 个 hex 字符。
pub(crate) fn root_id_for_key(key: &str) -> String {
    let hex = format!("{:x}", Sha256::digest(key.as_bytes()));
    hex[..ROOT_ID_HEX_LEN].to_string()
}

fn root_key(root: &Path) -> String {
    normalize_root_key(&root.to_string_lossy(), cfg!(windows))
}

fn registry() -> &'static RwLock<HashMap<String, PathBuf>> {
    static REGISTRY: OnceLock<RwLock<HashMap<String, PathBuf>>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

/// 登记根目录并返回 root-id。同一 id 已绑定到另一个路径（摘要碰撞）时返回 `None`。
pub(crate) fn register_root(root: &Path) -> Option<String> {
    let key = root_key(root);
    let id = root_id_for_key(&key);
    let mut map = registry().write().ok()?;
    match map.get(&id) {
        Some(existing) if root_key(existing) != key => None,
        Some(_) => Some(id),
        None => {
            // 存去掉 `\\?\` 的形态：verbatim 路径不做尾部 `.` / 空格等归一，会让同一文件
            // 在预览与 fs_guard 两侧解析出不同结果。
            map.insert(id.clone(), strip_unc_prefix(root).to_path_buf());
            Some(id)
        }
    }
}

pub(crate) fn lookup_root(root_id: &str) -> Option<PathBuf> {
    registry().read().ok()?.get(root_id).cloned()
}

/// 是否为本协议的预览 URL（只看 scheme + host，不看 root-id 是否登记）。
pub(crate) fn is_preview_url(url: &Url) -> bool {
    url.scheme() == PREVIEW_URL_SCHEME
        && url.host_str() == Some(PREVIEW_URL_HOST)
        && url.port().is_none()
}

fn is_root_id(raw: &str) -> bool {
    raw.len() == ROOT_ID_HEX_LEN
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn segment_is_safe(seg: &str) -> bool {
    !matches!(seg, "." | "..") && !seg.contains(['/', '\\', ':', '\0'])
}

/// 解析请求路径（仍是 percent-encoded 的 `/<root-id>/<seg>/...`），逐段解码并拒绝
/// `.`、`..`、含 `/` `\` `:` NUL 的段（盘符首段因含 `:` 一并拒绝）与中间空段。
pub(crate) fn parse_preview_path(raw_path: &str) -> Result<PreviewPath, BadPreviewPath> {
    let mut parts = raw_path.strip_prefix('/').ok_or(BadPreviewPath)?.split('/');
    let root_id = parts
        .next()
        .filter(|id| is_root_id(id))
        .ok_or(BadPreviewPath)?;
    let raw_segments: Vec<&str> = parts.collect();
    let mut segments = Vec::with_capacity(raw_segments.len());
    let mut is_dir = raw_segments.is_empty();
    for (i, raw) in raw_segments.iter().enumerate() {
        if raw.is_empty() {
            if i + 1 != raw_segments.len() {
                return Err(BadPreviewPath);
            }
            is_dir = true;
            continue;
        }
        let decoded = urlencoding::decode(raw).map_err(|_| BadPreviewPath)?;
        if !segment_is_safe(&decoded) {
            return Err(BadPreviewPath);
        }
        segments.push(decoded.into_owned());
    }
    Ok(PreviewPath {
        root_id: root_id.to_string(),
        segments,
        is_dir,
    })
}

/// 在 fs_guard 的允许根与激活工作区中取包含 `file` 的**最长**根（跳过盘符根）；
/// 都不包含（Full 模式无工作区等）时取文件所在目录。
pub(crate) fn choose_root(guard: &FileSecurityGuard, file: &Path) -> Option<PathBuf> {
    let file = norm(file);
    guard
        .allowed_roots()
        .iter()
        .map(PathBuf::as_path)
        .chain(guard.active_workspace())
        .map(norm)
        .filter(|root| !is_filesystem_root(root) && path_starts_with(&file, root))
        .filter(|root| root.is_dir())
        .max_by_key(|root| strip_unc_prefix(root).components().count())
        .or_else(|| file.parent().map(Path::to_path_buf))
}

/// 由 root-id + 相对路径拼预览 URL，保留来源 URL 的 query 与 fragment。
pub(crate) fn preview_url_for(
    root_id: &str,
    rel: &Path,
    trailing_dir: bool,
    source: &Url,
) -> Option<Url> {
    let mut url = Url::parse(&format!("{PREVIEW_URL_SCHEME}://{PREVIEW_URL_HOST}/")).ok()?;
    {
        let mut segs = url.path_segments_mut().ok()?;
        segs.clear().push(root_id);
        for component in rel.components() {
            match component {
                Component::Normal(seg) => {
                    segs.push(seg.to_str()?);
                }
                _ => return None,
            }
        }
        // 目录（含根本身）必须以 `/` 结尾，页面里的相对链接才会解析到目录内。
        if trailing_dir || rel.components().next().is_none() {
            segs.push("");
        }
    }
    url.set_query(source.query());
    url.set_fragment(source.fragment());
    Some(url)
}

/// `file:` URL → 预览 URL：先过 `validate_path`（范围校验），再选根、登记、拼 URL。
pub(crate) fn upgrade_file_url(guard: &FileSecurityGuard, file_url: &Url) -> Result<Url, String> {
    let path = file_url
        .to_file_path()
        .map_err(|_| "invalid file url".to_string())?;
    let resolved = guard
        .validate_path(&path.to_string_lossy())
        .map_err(|e| format!("local path rejected: {e}"))?;
    let root = norm(&choose_root(guard, &resolved).ok_or("no preview root")?);
    let rel = strip_unc_prefix(&resolved)
        .strip_prefix(strip_unc_prefix(&root))
        .map_err(|_| "file outside preview root".to_string())?;
    let id = register_root(&root).ok_or("preview root id collision")?;
    preview_url_for(&id, rel, file_url.path().ends_with('/'), file_url)
        .ok_or_else(|| "preview url not representable".to_string())
}

/// 预览 URL → `file:` URL（root 必须已登记），保留 query 与 fragment。
pub(crate) fn preview_to_file_url(url: &Url) -> Option<Url> {
    if !is_preview_url(url) {
        return None;
    }
    let parsed = parse_preview_path(url.path()).ok()?;
    let mut path = lookup_root(&parsed.root_id)?;
    path.extend(&parsed.segments);
    let mut file = Url::from_file_path(&path).ok()?;
    if parsed.is_dir && !file.path().ends_with('/') {
        file.set_path(&format!("{}/", file.path()));
    }
    file.set_query(url.query());
    file.set_fragment(url.fragment());
    Some(file)
}

/// 两个预览 URL 是否指向同一资源（按解码后的路径段 + query 比较，忽略 fragment）。
///
/// WebView2 报告的导航 URL 与 `url` crate 的 percent-encode 结果在 `'` `|` 等字符上
/// 可能不同，逐字符比较会让宿主自己发起的导航被误拦。
pub(crate) fn same_preview_resource(a: &Url, b: &Url) -> bool {
    if !is_preview_url(a) || !is_preview_url(b) || a.query() != b.query() {
        return false;
    }
    matches!(
        (parse_preview_path(a.path()), parse_preview_path(b.path())),
        (Ok(x), Ok(y)) if x == y
    )
}

/// 预览 URL 的 root-id 是否已登记。
pub(crate) fn preview_root_registered(url: &Url) -> bool {
    is_preview_url(url)
        && parse_preview_path(url.path())
            .ok()
            .and_then(|p| lookup_root(&p.root_id))
            .is_some()
}
