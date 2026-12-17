//! 宿主生成的目录索引页。
//!
//! Chromium 自带的目录列表在 Fetch 里没有响应阶段可改写（实测只暂停请求阶段），
//! 原样放行就会把受保护的子项名字列出来。所以目录 URL 不交给 Chromium，由宿主
//! 读目录、逐项过同一个判定器，只把通过的条目写进页面，再 `Fetch.fulfillRequest` 回去。
//! 条目链接是绝对 `file://` URL，点进去还会再判一次。

use std::path::Path;
use url::Url;

/// 目录条目名后缀，与 Chromium 自带列表的习惯一致。
const DIR_SUFFIX: &str = "/";
const TRUNCATED_NOTICE: &str = "<p>(listing truncated)</p>";
const TITLE_PREFIX: &str = "Index of ";

/// 一个通过判定的目录条目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexEntry {
    pub name: String,
    pub is_dir: bool,
    pub href: String,
}

impl IndexEntry {
    /// 由真实路径生成条目；路径转不成 URL（理论上不会）时返回 `None`，该条目不展示。
    pub fn from_path(name: String, path: &Path, is_dir: bool) -> Option<Self> {
        let href = if is_dir {
            Url::from_directory_path(path).ok()?
        } else {
            Url::from_file_path(path).ok()?
        };
        Some(Self {
            name,
            is_dir,
            href: href.to_string(),
        })
    }
}

/// 渲染索引页 HTML。`entries` 必须已经全部通过判定。
///
/// 用 `format!` 一次拼好而不是模板替换：文件名里出现占位符文字时，逐个 `replace`
/// 会把它当占位符再替换一遍。
pub fn render(dir_display: &str, entries: &[IndexEntry], truncated: bool) -> String {
    let items: String = entries
        .iter()
        .map(|entry| {
            let suffix = if entry.is_dir { DIR_SUFFIX } else { "" };
            let href = escape_html(&entry.href);
            let name = escape_html(&format!("{}{suffix}", entry.name));
            format!("<li><a href=\"{href}\">{name}</a></li>")
        })
        .collect();
    let title = escape_html(&format!("{TITLE_PREFIX}{dir_display}"));
    let notice = if truncated { TRUNCATED_NOTICE } else { "" };
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>{title}</title></head>\
         <body><h1>{title}</h1><ul>{items}</ul>{notice}</body></html>"
    )
}

/// 文件名里可能有 `<`、`&`、引号，原样拼进 HTML 会变成页面脚本。
pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}
