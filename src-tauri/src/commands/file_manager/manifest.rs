//! 跨域共享的工具函数（会话输入目录 / mime / kind）；缩略图见 [`super::thumbnail`]。
//!
//! 这些函数没有任何 `#[tauri::command]` 标注。主要调用方是本模块内部的
//! [`super::chat_attachment`]、[`super::agent_output`]、[`super::fs_local`]
//! 与 [`super::types`]；[`thread_in_dir`] / `guess_mime` / `is_image_ext` 另外开放给
//! [`crate::channel::attachments`] 与网关的截图路由——
//! 它们落的都是 `{thread_id}/in/`，对"文件放哪""这是不是图片""它的 mime 是什么"必须给出
//! 同一个答案。

use std::path::{Path, PathBuf};

/// 一条会话的输入附件目录（`{conversations_dir}/{thread_id}/in`）。
///
/// # 为什么这个段名必须只有一处
///
/// 这是 Agent **唯一**读得到的会话产物落点：`fs_guard` 为 `conversations_dir` 开了显式豁免
/// （"Agent 文件产出的落盘目标，必须始终可写"），且它位于 `user_root` 之下，Restricted 档
/// 也在白名单内。
///
/// 历史上截图与粘贴图片落在 `{工作区}/.stabledge/.cache/image/`，而 `.stabledge` 是
/// `fs_guard` 的硬拦截私有数据目录（路径校验与 shell 命令文本各拦一道）。结果是 Agent 自己
/// 生成的截图，自己读不到、复制不出来、更发不到远端去——唯一碰得到它的是绕过网关直接
/// `open()` 的 `analyze_image`。段名散在四处各自拼接，正是那个 bug 能长期存在的原因。
pub(crate) fn thread_in_dir(conversations_dir: &Path, thread_id: &str) -> PathBuf {
    conversations_dir.join(thread_id).join("in")
}

/// 根据文件名后缀给 wire-level mime 字符串；未知后缀回落
/// `application/octet-stream`。
pub(crate) fn guess_mime(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "doc" | "docx" => "application/msword",
        "xls" | "xlsx" => "application/vnd.ms-excel",
        "ppt" | "pptx" => "application/vnd.ms-powerpoint",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "zip" => "application/zip",
        "rar" => "application/x-rar-compressed",
        "7z" => "application/x-7z-compressed",
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "application/javascript",
        "ts" | "tsx" => "text/typescript",
        "py" => "text/x-python",
        "rs" => "text/x-rust",
        "md" | "mdx" => "text/markdown",
        "txt" | "log" | "csv" | "tsv" => "text/plain",
        "yaml" | "yml" => "text/yaml",
        _ => "application/octet-stream",
    }
}

/// 根据文件名后缀给业务层 file kind 字符串（用于 UI 图标 / 分组）。
pub(super) fn resolve_kind(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "pdf" => "pdf",
        "xls" | "xlsx" | "csv" | "tsv" => "spreadsheet",
        "doc" | "docx" | "rtf" | "odt" => "document",
        "ppt" | "pptx" | "key" => "presentation",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "ico" => "image",
        "mp4" | "avi" | "mov" | "mkv" | "webm" => "video",
        "mp3" | "wav" | "ogg" | "flac" | "aac" => "audio",
        "zip" | "rar" | "7z" | "tar" | "gz" => "archive",
        "js" | "ts" | "jsx" | "tsx" | "py" | "rs" | "go" | "java" | "c" | "cpp" | "h" | "cs"
        | "rb" | "php" | "sh" | "sql" | "json" | "xml" | "yaml" | "yml" | "html" | "css"
        | "scss" => "code",
        "md" | "mdx" => "markdown",
        "txt" | "log" | "ini" | "cfg" | "conf" => "text",
        _ => "generic",
    }
}

/// 模型 image block 接受的 media type 白名单（Anthropic / OpenAI 只认这四种）。
///
/// 三端各一份、值必须一致（`src/components/Chat/modelImageMedia.test.ts` 跨端锁定）：
/// Python `python/app/api/agent/image_media_constants.py`、
/// TS `src/components/Chat/modelImageMedia.ts`。
pub(crate) const MODEL_IMAGE_MEDIA_TYPES: &[&str] =
    &["image/png", "image/jpeg", "image/gif", "image/webp"];

/// 入口额外接受、由 sidecar 用 PIL 转码成 JPEG 的位图。
pub(crate) const MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES: &[&str] = &["image/bmp"];

/// 这个附件能否走「发给模型的图片通道」（`is_image` / channel 入站图片 / 出站图片类型）。
///
/// 按 `guess_mime` 落到白名单或可转码位图才算；svg / ico 本地仍按图片预览
/// （见 [`is_preview_image_ext`]），但发给模型时按普通文件处理，由模型用 text_file 读取。
pub(crate) fn is_image_ext(name: &str) -> bool {
    let mime = guess_mime(name);
    MODEL_IMAGE_MEDIA_TYPES.contains(&mime) || MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES.contains(&mime)
}

/// 本地预览（缩略图）按图片处理的文件，含 svg / ico；与模型通道无关。
pub(super) fn is_preview_image_ext(name: &str) -> bool {
    resolve_kind(name) == "image"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_image_channel_excludes_svg_case_insensitively() {
        for name in ["logo.svg", "Logo.SVG", "icon.Svg", "favicon.ico"] {
            assert!(!is_image_ext(name), "{name}");
        }
        for name in [
            "a.png", "B.PNG", "c.Jpg", "d.jpeg", "e.GIF", "f.webp", "g.BMP",
        ] {
            assert!(is_image_ext(name), "{name}");
        }
        assert!(!is_image_ext("notes.txt"));
    }

    #[test]
    fn svg_keeps_local_image_preview() {
        assert!(is_preview_image_ext("Logo.SVG"));
        assert_eq!(resolve_kind("logo.svg"), "image");
        assert_eq!(guess_mime("logo.SVG"), "image/svg+xml");
    }
}
