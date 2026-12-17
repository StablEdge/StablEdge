//! web_research 服务入口。

use super::constants::{ENGINE_BAIDU_HTML, ENGINE_GOOGLE_HTML};
use super::error::WebResearchError;
use super::extract::extract_document;
use super::http_get::get_limited;
use super::prefs::{load_prefs, WebResearchPrefs};
use super::serp::{build_search_url, clamp_max_results, parse_serp_html, provider_id};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct FetchPageResult {
    pub url: String,
    pub final_url: String,
    pub title: Option<String>,
    pub content_markdown: String,
    pub truncated: bool,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResultItem {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebSearchResult {
    pub results: Vec<SearchResultItem>,
    pub provider: String,
    pub query: String,
}

fn ensure_enabled(user_root: &Path) -> Result<(), WebResearchError> {
    if load_prefs(user_root).enabled {
        Ok(())
    } else {
        Err(WebResearchError::Disabled("联网调研已在设置中关闭".into()))
    }
}

pub async fn fetch_page(
    user_root: &Path,
    url: &str,
    timeout_secs: Option<u64>,
) -> Result<FetchPageResult, WebResearchError> {
    ensure_enabled(user_root)?;
    let fetched = get_limited(url, timeout_secs).await?;
    let extracted = extract_document(&fetched.content_type, &fetched.bytes)
        .map_err(WebResearchError::Validation)?;
    tracing::info!(
        code = "WEB_RESEARCH_FETCH",
        url_prefix = %truncate_log(url),
        final_url_prefix = %truncate_log(&fetched.final_url),
        bytes = fetched.bytes.len(),
        truncated = extracted.truncated,
        "web_research fetch_page completed"
    );
    Ok(FetchPageResult {
        url: url.trim().to_string(),
        final_url: fetched.final_url,
        title: extracted.title,
        content_markdown: extracted.content_markdown,
        truncated: extracted.truncated,
        content_type: extracted.content_type,
    })
}

pub async fn search_web(
    user_root: &Path,
    query: &str,
    max_results: Option<usize>,
    provider: Option<&str>,
) -> Result<WebSearchResult, WebResearchError> {
    ensure_enabled(user_root)?;
    let mut prefs = load_prefs(user_root);
    apply_provider_override(&mut prefs, provider)?;
    let limit = clamp_max_results(max_results);
    let search_url = build_search_url(&prefs, query)?;
    let fetched = get_limited(&search_url, None).await?;
    let html = String::from_utf8_lossy(&fetched.bytes);
    let results = parse_serp_html(&prefs, &html, limit)?;
    let provider = provider_id(&prefs);
    tracing::info!(
        code = "WEB_RESEARCH_SEARCH",
        provider = %provider,
        query_prefix = %truncate_log(query),
        result_count = results.len(),
        bytes = fetched.bytes.len(),
        "web_research web_search completed"
    );
    Ok(WebSearchResult {
        results,
        provider,
        query: query.trim().to_string(),
    })
}

fn apply_provider_override(
    prefs: &mut WebResearchPrefs,
    provider: Option<&str>,
) -> Result<(), WebResearchError> {
    if let Some(provider) = provider {
        prefs.engine = match provider {
            "baidu" => ENGINE_BAIDU_HTML.to_string(),
            "google" => ENGINE_GOOGLE_HTML.to_string(),
            _ => {
                return Err(WebResearchError::Validation(format!(
                    "不支持的搜索 Provider: {provider}"
                )));
            }
        };
    }
    Ok(())
}

fn truncate_log(value: &str) -> String {
    value.chars().take(120).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_provider_overrides_saved_default() {
        let mut prefs = WebResearchPrefs::default();
        apply_provider_override(&mut prefs, Some("google")).expect("google");
        assert_eq!(prefs.engine, ENGINE_GOOGLE_HTML);

        apply_provider_override(&mut prefs, Some("baidu")).expect("baidu");
        assert_eq!(prefs.engine, ENGINE_BAIDU_HTML);
    }

    #[test]
    fn rejects_provider_outside_tool_enum() {
        let mut prefs = WebResearchPrefs::default();
        assert!(apply_provider_override(&mut prefs, Some("bing")).is_err());
    }
}
