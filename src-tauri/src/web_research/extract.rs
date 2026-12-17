//! HTML / 文本抽取与截断。

use super::constants::MAX_CONTENT_CHARS;
use scraper::{Html, Selector};

pub struct ExtractedDocument {
    pub title: Option<String>,
    pub content_markdown: String,
    pub truncated: bool,
    pub content_type: String,
}

pub fn truncate_chars(input: &str, max_chars: usize) -> (String, bool) {
    let count = input.chars().count();
    if count <= max_chars {
        return (input.to_string(), false);
    }
    let truncated: String = input.chars().take(max_chars).collect();
    (truncated, true)
}

fn looks_like_html(content_type: &str, body: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    if lower.contains("text/html") || lower.contains("application/xhtml") {
        return true;
    }
    let trimmed = body.trim_start();
    trimmed.starts_with("<!DOCTYPE") || trimmed.starts_with("<html") || trimmed.starts_with("<HTML")
}

fn is_textual_type(content_type: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    lower.starts_with("text/")
        || lower.contains("json")
        || lower.contains("xml")
        || lower.contains("javascript")
        || lower.contains("markdown")
}

/// 将响应字节转为模型可读正文。
pub fn extract_document(content_type: &str, bytes: &[u8]) -> Result<ExtractedDocument, String> {
    let body = String::from_utf8_lossy(bytes).into_owned();
    if looks_like_html(content_type, &body) {
        return Ok(html_to_markdown(&body));
    }
    if !is_textual_type(content_type) {
        let sample: String = body.chars().take(200).collect();
        if sample
            .chars()
            .filter(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            .count()
            > 5
        {
            return Err(format!("不支持的内容类型: {content_type}"));
        }
    }
    let (content_markdown, truncated) = truncate_chars(body.trim(), MAX_CONTENT_CHARS);
    Ok(ExtractedDocument {
        title: None,
        content_markdown,
        truncated,
        content_type: content_type.to_string(),
    })
}

fn html_to_markdown(html: &str) -> ExtractedDocument {
    let document = Html::parse_document(html);
    let title = select_text(&document, "title");

    let mut parts: Vec<String> = Vec::new();
    append_headings(&document, &mut parts);
    append_paragraphs(&document, &mut parts);
    append_list_items(&document, &mut parts);
    append_links(&document, &mut parts);

    let mut markdown = if parts.is_empty() {
        // 回退：去 script/style 后取可见文本
        strip_noisy_tags(html)
    } else {
        parts.join("\n\n")
    };
    markdown = collapse_blank_lines(markdown.trim());
    let (content_markdown, truncated) = truncate_chars(&markdown, MAX_CONTENT_CHARS);
    ExtractedDocument {
        title,
        content_markdown,
        truncated,
        content_type: "text/html".into(),
    }
}

fn select_text(document: &Html, selector: &str) -> Option<String> {
    let sel = Selector::parse(selector).ok()?;
    document
        .select(&sel)
        .next()
        .map(|el| el.text().collect::<String>().trim().to_string())
        .filter(|value| !value.is_empty())
}

fn append_headings(document: &Html, parts: &mut Vec<String>) {
    for level in 1..=6 {
        let Ok(sel) = Selector::parse(&format!("h{level}")) else {
            continue;
        };
        for el in document.select(&sel) {
            let text = el.text().collect::<String>().trim().to_string();
            if !text.is_empty() {
                parts.push(format!("{} {text}", "#".repeat(level)));
            }
        }
    }
}

fn append_paragraphs(document: &Html, parts: &mut Vec<String>) {
    let Ok(sel) = Selector::parse("p") else {
        return;
    };
    for el in document.select(&sel) {
        let text = el.text().collect::<String>();
        let text = collapse_ws(&text);
        if !text.is_empty() {
            parts.push(text);
        }
    }
}

fn append_list_items(document: &Html, parts: &mut Vec<String>) {
    let Ok(sel) = Selector::parse("li") else {
        return;
    };
    let mut items = Vec::new();
    for el in document.select(&sel) {
        let text = collapse_ws(&el.text().collect::<String>());
        if !text.is_empty() {
            items.push(format!("- {text}"));
        }
    }
    if !items.is_empty() {
        parts.push(items.join("\n"));
    }
}

fn append_links(document: &Html, parts: &mut Vec<String>) {
    let Ok(sel) = Selector::parse("a[href]") else {
        return;
    };
    let mut links = Vec::new();
    for el in document.select(&sel).take(40) {
        let href = el.value().attr("href").unwrap_or("").trim();
        let label = collapse_ws(&el.text().collect::<String>());
        if href.is_empty() || href.starts_with('#') {
            continue;
        }
        if label.is_empty() {
            links.push(href.to_string());
        } else {
            links.push(format!("[{label}]({href})"));
        }
    }
    if !links.is_empty() {
        parts.push(links.join("\n"));
    }
}

fn strip_noisy_tags(html: &str) -> String {
    let without_script = regex::Regex::new(r"(?is)<script[^>]*>.*?</script>")
        .map(|re| re.replace_all(html, "").into_owned())
        .unwrap_or_else(|_| html.to_string());
    let without_style = regex::Regex::new(r"(?is)<style[^>]*>.*?</style>")
        .map(|re| re.replace_all(&without_script, "").into_owned())
        .unwrap_or(without_script);
    let no_tags = regex::Regex::new(r"(?s)<[^>]+>")
        .map(|re| re.replace_all(&without_style, " ").into_owned())
        .unwrap_or(without_style);
    collapse_ws(&no_tags)
}

fn collapse_ws(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn collapse_blank_lines(input: &str) -> String {
    let mut result = String::new();
    let mut blank = 0;
    for line in input.lines() {
        if line.trim().is_empty() {
            blank += 1;
            if blank <= 2 {
                result.push('\n');
            }
        } else {
            blank = 0;
            result.push_str(line.trim_end());
            result.push('\n');
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_by_chars() {
        let (text, truncated) = truncate_chars("abcdefghij", 5);
        assert_eq!(text, "abcde");
        assert!(truncated);
    }

    #[test]
    fn extracts_heading_and_paragraph() {
        let html = r#"<html><head><title>T</title></head><body><h1>Hello</h1><p>World text</p><a href="https://ex.com">site</a></body></html>"#;
        let doc = extract_document("text/html", html.as_bytes()).expect("ok");
        assert_eq!(doc.title.as_deref(), Some("T"));
        assert!(doc.content_markdown.contains("# Hello"));
        assert!(doc.content_markdown.contains("World text"));
        assert!(doc.content_markdown.contains("[site](https://ex.com)"));
    }
}
