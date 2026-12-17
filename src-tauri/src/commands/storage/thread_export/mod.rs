//! 对话导出 Markdown（前端 `src/features/chat/markdown-export/` 的 Rust 移植，供终端桥
//! `threads.export` 用；图形版仍走前端那一份，两边口径逐项一致，改一边要同改另一边）。
//!
//! 页眉 + 全部条目，最后整篇跑一遍凭据档脱敏（不遮邮箱、不遮用户目录，见 [`redact`]）。
//! 渲染是纯函数：读库、取时间、找父对话标题、写文件都由调用方做，翻译函数也由调用方传入。
//!
//! 已知差异（不影响内容）：导出时间由调用方按本地时间格式化；JSON 参数重排时浮点数按 Rust 写法
//! （`1.0` 不写成 `1`）。

mod collect;
mod constants;
mod file_name;
mod redact;
mod render;
mod safe;
mod tool;

use serde_json::Value;

pub(crate) use constants::keys;
pub(crate) use file_name::markdown_export_file_name;

use safe::{escape_inline, js_trim};

/// 导出用的翻译函数：完整语言键 + 插值参数（`{{name}}`）。
pub(crate) type Translate<'a> = &'a dyn Fn(&str, &[(&str, &str)]) -> String;

pub(crate) struct ExportInput<'a> {
    pub title: &'a str,
    /// 落库的全部段（前端 `ChatSegment` 形状，顺序不限）。
    pub segments: &'a [Value],
    /// 页眉里的导出时间（调用方格式化好）。
    pub now_text: &'a str,
    /// 分叉来源的父对话标题；不是分叉对话时为 `None`，父对话已删时为空串。
    pub forked_from_title: Option<&'a str>,
    /// 导出时仍在流式中的回合 id：它的段只是半截，不导出，页眉注明对话仍在进行。
    pub streaming_turn_id: Option<&'a str>,
}

fn render_header(input: &ExportInput<'_>, t: Translate<'_>) -> String {
    let title = match js_trim(input.title) {
        "" => t(keys::UNTITLED, &[]),
        title => title.to_owned(),
    };
    let mut lines = vec![format!("# {}", escape_inline(&title)), String::new()];
    lines.push(format!(
        "- {}",
        t(keys::EXPORTED_AT, &[("time", input.now_text)])
    ));
    if let Some(parent) = input.forked_from_title {
        let parent = match js_trim(parent) {
            "" => t(keys::UNTITLED, &[]),
            parent => parent.to_owned(),
        };
        let parent = escape_inline(&parent);
        lines.push(format!("- {}", t(keys::FORKED_FROM, &[("title", &parent)])));
    }
    if input.streaming_turn_id.is_some_and(|turn| !turn.is_empty()) {
        lines.push(format!("- {}", t(keys::STREAMING, &[])));
    }
    lines.join("\n")
}

/// 整篇 Markdown（末尾带换行）。
pub(crate) fn export_markdown(input: &ExportInput<'_>, t: Translate<'_>) -> String {
    let segments = collect::prepare_segments(input.segments, input.streaming_turn_id);
    let items = collect::collect_export_items(&segments);
    let mut blocks = vec![render_header(input, t)];
    blocks.extend(
        items
            .iter()
            .map(|item| render::render_item(item, t))
            .filter(|block| !block.is_empty()),
    );
    format!("{}\n", redact::redact_credentials(&blocks.join("\n\n")))
}

#[cfg(test)]
#[path = "export_tests.rs"]
mod export_tests;
#[cfg(test)]
#[path = "render_tests.rs"]
mod render_tests;
