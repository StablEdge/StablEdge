//! 工具结果整理（§8.6）。在 JSON 层处理 `CallToolResult`，不依赖 rmcp 的
//! non_exhaustive 枚举，新协议加了内容类型也不会编译失败（未知类型降级为说明文字）。
//!
//! P1 偏差：没有对话附件通道，超出预算的部分直接截断并标 `truncated`；
//! `audio` 只回一行说明；嵌入 `resource` 的 blob 只回 URI。

use super::codes::{McpError, McpResult, LOCAL_MCP_RESULT_TOO_LARGE};
use super::constants::{
    CHARS_PER_TOKEN_ESTIMATE, ERROR_TEXT_KEEP_CHARS, ERROR_TEXT_MAX_CHARS, MAX_MESSAGE_BYTES,
    RESULT_WARN_TOKENS,
};
use super::gateway_types::{CallResponse, ContentItem};
use crate::security::secret_env::mask::Masker;
use serde_json::Value;

const TRUNCATION_MARKER: &str = "\n…[truncated by StablEdge]…\n";

#[derive(Debug)]
pub struct Shaped {
    pub response: CallResponse,
    pub result_bytes: usize,
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn keep_head_tail(text: &str) -> String {
    let count = text.chars().count();
    if count <= ERROR_TEXT_MAX_CHARS {
        return text.to_owned();
    }
    let head: String = text.chars().take(ERROR_TEXT_KEEP_CHARS).collect();
    let tail: String = text.chars().skip(count - ERROR_TEXT_KEEP_CHARS).collect();
    format!("{head}{TRUNCATION_MARKER}{tail}")
}

struct Budget {
    remaining: usize,
    truncated: bool,
}

impl Budget {
    fn take_text(&mut self, text: &str) -> Option<String> {
        if self.remaining == 0 {
            self.truncated = true;
            return None;
        }
        let count = text.chars().count();
        if count <= self.remaining {
            self.remaining -= count;
            return Some(text.to_owned());
        }
        let cut: String = text.chars().take(self.remaining).collect();
        self.remaining = 0;
        self.truncated = true;
        Some(format!("{cut}{TRUNCATION_MARKER}"))
    }
}

fn content_item(block: &Value, budget: &mut Budget, masker: &Masker) -> Option<ContentItem> {
    let text = |t: &str, budget: &mut Budget| {
        budget
            .take_text(&masker.apply(t))
            .map(|text| ContentItem::Text { text })
    };
    match str_field(block, "type").unwrap_or_default() {
        "text" => text(str_field(block, "text").unwrap_or_default(), budget),
        "image" => Some(ContentItem::Image {
            mime: str_field(block, "mimeType").unwrap_or_default().to_owned(),
            data_base64: str_field(block, "data").unwrap_or_default().to_owned(),
        }),
        "audio" => text(
            &format!(
                "[audio content omitted: {}]",
                str_field(block, "mimeType").unwrap_or("unknown")
            ),
            budget,
        ),
        "resource_link" => Some(ContentItem::ResourceLink {
            uri: str_field(block, "uri").unwrap_or_default().to_owned(),
            name: str_field(block, "name").map(str::to_owned),
        }),
        "resource" => {
            let resource = block.get("resource").unwrap_or(&Value::Null);
            match str_field(resource, "text") {
                Some(body) => text(body, budget),
                None => Some(ContentItem::ResourceLink {
                    uri: str_field(resource, "uri").unwrap_or_default().to_owned(),
                    name: None,
                }),
            }
        }
        other => text(
            &format!("[unsupported content type `{other}` omitted]"),
            budget,
        ),
    }
}

/// `result`：rmcp `CallToolResult` 序列化后的 JSON。`output_token_limit` 来自服务器配置。
pub fn shape(result: &Value, output_token_limit: u32, masker: &Masker) -> McpResult<Shaped> {
    let result_bytes = result.to_string().len();
    if result_bytes > MAX_MESSAGE_BYTES {
        return Err(McpError::new(
            LOCAL_MCP_RESULT_TOO_LARGE,
            format!("tool result is {result_bytes} bytes; limit is {MAX_MESSAGE_BYTES}"),
        ));
    }
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let estimated_tokens = result_bytes / CHARS_PER_TOKEN_ESTIMATE;
    if estimated_tokens > RESULT_WARN_TOKENS {
        tracing::warn!(
            result_bytes,
            estimated_tokens,
            warn_tokens = RESULT_WARN_TOKENS,
            output_token_limit,
            "mcp tool result is large"
        );
    }
    let limit = usize::try_from(output_token_limit).unwrap_or(usize::MAX);
    let mut budget = Budget {
        remaining: limit.saturating_mul(CHARS_PER_TOKEN_ESTIMATE),
        truncated: false,
    };
    let mut content = Vec::new();
    for block in result
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(mut item) = content_item(block, &mut budget, masker) {
            if let (true, ContentItem::Text { text }) = (is_error, &mut item) {
                *text = keep_head_tail(text);
            }
            content.push(item);
        }
    }
    let has_text = content
        .iter()
        .any(|item| matches!(item, ContentItem::Text { .. }));
    let structured = result
        .get("structuredContent")
        .filter(|v| !v.is_null())
        .and_then(|value| {
            let rendered = masker.apply(&value.to_string());
            let size = rendered.chars().count();
            if size <= budget.remaining {
                budget.remaining -= size;
                serde_json::from_str(&rendered).ok()
            } else {
                budget.truncated = true;
                None
            }
        });
    if !has_text && structured.is_none() && content.is_empty() {
        if let Some(raw) = result.get("structuredContent").filter(|v| !v.is_null()) {
            if let Some(text) = budget.take_text(&masker.apply(&raw.to_string())) {
                content.push(ContentItem::Text { text });
            }
        }
    }
    Ok(Shaped {
        response: CallResponse::Ok {
            is_error,
            content,
            structured,
            truncated: budget.truncated,
            safety_auto_allowed: false,
            server_rule_allowed: false,
        },
        result_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::secret_env::SecretValue;
    use serde_json::json;

    fn masker() -> Masker {
        Masker::new(&[SecretValue {
            name: "TOKEN".into(),
            value: "s3cr3t-value".into(),
        }])
    }

    fn ok_parts(shaped: Shaped) -> (bool, Vec<ContentItem>, Option<Value>, bool) {
        match shaped.response {
            CallResponse::Ok {
                is_error,
                content,
                structured,
                truncated,
                ..
            } => (is_error, content, structured, truncated),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn content_types_are_mapped_and_masked() {
        let result = json!({"content": [
            {"type": "text", "text": "token=s3cr3t-value"},
            {"type": "image", "data": "AAAA", "mimeType": "image/png"},
            {"type": "resource_link", "uri": "https://x", "name": "x"},
            {"type": "resource", "resource": {"uri": "file:///a", "blob": "AA"}},
            {"type": "audio", "data": "AA", "mimeType": "audio/wav"},
            {"type": "hologram"}
        ], "structuredContent": {"a": 1}});
        let (is_error, content, structured, truncated) =
            ok_parts(shape(&result, 1_000, &masker()).unwrap());
        assert!(!is_error && !truncated);
        assert_eq!(
            content[0],
            ContentItem::Text {
                text: "token=***TOKEN***".into()
            }
        );
        assert!(matches!(content[1], ContentItem::Image { .. }));
        assert!(matches!(content[2], ContentItem::ResourceLink { .. }));
        assert!(
            matches!(content[3], ContentItem::ResourceLink { .. }),
            "blob is not inlined"
        );
        assert_eq!(content.len(), 6);
        assert_eq!(structured, Some(json!({"a": 1})));
    }

    #[test]
    fn budget_truncates() {
        let long = "x".repeat(10_000);
        let result =
            json!({"content": [{"type": "text", "text": long}, {"type": "text", "text": "y"}]});
        let (_, content, _, truncated) = ok_parts(shape(&result, 1_000, &masker()).unwrap());
        assert!(truncated);
        assert_eq!(content.len(), 1);
    }

    #[test]
    fn error_text_keeps_head_and_tail() {
        let long = format!("{}{}", "a".repeat(8_000), "b".repeat(8_000));
        let result = json!({"isError": true, "content": [{"type": "text", "text": long}]});
        let (is_error, content, _, _) = ok_parts(shape(&result, 100_000, &masker()).unwrap());
        assert!(is_error);
        let ContentItem::Text { text } = &content[0] else {
            panic!()
        };
        assert!(text.starts_with('a') && text.ends_with('b') && text.contains("truncated"));
    }

    #[test]
    fn structured_only_falls_back_to_text_when_over_budget() {
        let result = json!({"structuredContent": {"k": "v".repeat(10)}});
        let (_, content, structured, _) = ok_parts(shape(&result, 1_000, &masker()).unwrap());
        assert!(content.is_empty());
        assert!(structured.is_some());
    }
}
