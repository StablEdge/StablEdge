//! 往入口页里插桥脚本 `<script>`。
//!
//! 插在 `<head ...>` 开标签之后：桥要先于页面脚本运行，才能接住资源加载失败和脚本报错。
//! 没有 `<head>` 时插在 `<html ...>` 之后；再没有就插在 `<!doctype ...>` 之后（插到 doctype
//! 前面会让页面掉进怪异模式）；都没有就放最前面。按字节查找，不假设页面是 UTF-8。

use super::constants::{BRIDGE_ASSET, HTML_PREVIEW_ASSET_PREFIX, INJECTED_ATTR};

fn bridge_tag(token: &str) -> String {
    format!(
        r#"<script {INJECTED_ATTR}="bridge" src="{HTML_PREVIEW_ASSET_PREFIX}/{token}/{BRIDGE_ASSET}"></script>"#
    )
}

/// `lower`（已转小写）里第一个 `<name` 开标签（后面紧跟空白 / `>` / `/`，所以 `<header>` 不算），
/// 返回标签结束（`>` 之后）的位置。
fn open_tag_end(lower: &[u8], name: &[u8]) -> Option<usize> {
    let mut from = 0;
    while from < lower.len() {
        let rel = lower[from..]
            .windows(name.len() + 1)
            .position(|w| w[0] == b'<' && &w[1..] == name)?;
        let start = from + rel;
        let after = start + 1 + name.len();
        match lower.get(after) {
            Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r') | Some(b'/') => {
                let close = lower[after..].iter().position(|&b| b == b'>')?;
                return Some(after + close + 1);
            }
            _ => from = after,
        }
    }
    None
}

fn insert_at(html: &[u8], at: usize, tag: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(html.len() + tag.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&html[at..]);
    out
}

pub(crate) fn inject_bridge(html: &[u8], token: &str) -> Vec<u8> {
    let tag = bridge_tag(token);
    let lower = html.to_ascii_lowercase();
    let at = open_tag_end(&lower, b"head")
        .or_else(|| open_tag_end(&lower, b"html"))
        .or_else(|| open_tag_end(&lower, b"!doctype"))
        .unwrap_or(0);
    insert_at(html, at, &tag)
}
