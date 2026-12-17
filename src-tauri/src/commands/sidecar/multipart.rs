//! 知识库上传的 `multipart/form-data` 请求体（管道只传原始字节，表单由宿主自己拼）。
//!
//! 格式照浏览器（WHATWG）的做法：文件名按 UTF-8 原样放进 `filename="..."`，其中的 `"`
//! 转成 `%22`；Starlette 按 UTF-8 解这个字段，和 WebView 直接提交表单时收到的一样。

const CRLF: &str = "\r\n";
const DASHES: &str = "--";
/// boundary 只要求在请求体里不重复，不带品牌名（品牌字面量门禁 check:brand，Me 等形态共用这份代码）。
const BOUNDARY_PREFIX: &str = "----FormBoundary";
const CONTENT_TYPE_PREFIX: &str = "multipart/form-data; boundary=";
const FILE_PART_CONTENT_TYPE: &str = "application/octet-stream";
const QUOTE: &str = "\"";
const ESCAPED_QUOTE: &str = "%22";

/// 拼好的表单：`content_type` 带 boundary，`body` 是完整请求体。
pub(super) struct Multipart {
    pub content_type: String,
    pub body: Vec<u8>,
}

/// 一个文件字段 + 一个文本字段（知识库上传正好是这个形状）。
pub(super) fn file_and_text(
    file_field: &str,
    filename: &str,
    bytes: &[u8],
    text_field: &str,
    text: &str,
) -> Multipart {
    let boundary = format!("{BOUNDARY_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let filename = filename.replace(QUOTE, ESCAPED_QUOTE);
    let mut body = Vec::with_capacity(bytes.len() + text.len() + 512);
    let mut push = |s: &str| body.extend_from_slice(s.as_bytes());
    push(&format!(
        "{DASHES}{boundary}{CRLF}Content-Disposition: form-data; name=\"{file_field}\"; \
         filename=\"{filename}\"{CRLF}Content-Type: {FILE_PART_CONTENT_TYPE}{CRLF}{CRLF}"
    ));
    body.extend_from_slice(bytes);
    let mut push = |s: &str| body.extend_from_slice(s.as_bytes());
    push(&format!(
        "{CRLF}{DASHES}{boundary}{CRLF}Content-Disposition: form-data; name=\"{text_field}\"\
         {CRLF}{CRLF}{text}{CRLF}{DASHES}{boundary}{DASHES}{CRLF}"
    ));
    Multipart {
        content_type: format!("{CONTENT_TYPE_PREFIX}{boundary}"),
        body,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_has_both_parts_and_closing_boundary() {
        let form = file_and_text("file", "报告\"v2\".txt", b"\x00\x01", "path", "/docs");
        let boundary = form.content_type.strip_prefix(CONTENT_TYPE_PREFIX).unwrap();
        let body = String::from_utf8_lossy(&form.body);
        assert!(body.starts_with(&format!("--{boundary}\r\n")));
        assert!(body.contains("name=\"file\"; filename=\"报告%22v2%22.txt\"\r\n"));
        assert!(body.contains("\r\n\r\n\u{0}\u{1}\r\n"));
        assert!(body.contains("name=\"path\"\r\n\r\n/docs\r\n"));
        assert!(body.ends_with(&format!("--{boundary}--\r\n")));
    }
}
