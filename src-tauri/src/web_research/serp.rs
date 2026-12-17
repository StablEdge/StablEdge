//! SERP HTML：Baidu + Google（无 API Key）。

use super::constants::{
    BAIDU_HTML_SEARCH_URL_TEMPLATE, DEFAULT_SEARCH_RESULTS, ENGINE_BAIDU_HTML, ENGINE_GOOGLE_HTML,
    GOOGLE_HTML_SEARCH_URL_TEMPLATE, MAX_SEARCH_RESULTS, SEARCH_QUERY_PLACEHOLDER,
};
use super::error::WebResearchError;
use super::prefs::WebResearchPrefs;
use super::service::SearchResultItem;
use scraper::{Html, Selector};

pub fn clamp_max_results(max_results: Option<usize>) -> usize {
    max_results
        .unwrap_or(DEFAULT_SEARCH_RESULTS)
        .clamp(1, MAX_SEARCH_RESULTS)
}

pub fn build_search_url(prefs: &WebResearchPrefs, query: &str) -> Result<String, WebResearchError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(WebResearchError::Validation("query 不能为空".into()));
    }
    let encoded = urlencoding::encode(trimmed);
    let template = match prefs.engine.as_str() {
        ENGINE_GOOGLE_HTML => GOOGLE_HTML_SEARCH_URL_TEMPLATE,
        _ => BAIDU_HTML_SEARCH_URL_TEMPLATE,
    };
    Ok(template.replace(SEARCH_QUERY_PLACEHOLDER, encoded.as_ref()))
}

pub fn provider_id(prefs: &WebResearchPrefs) -> String {
    match prefs.engine.as_str() {
        ENGINE_GOOGLE_HTML => ENGINE_GOOGLE_HTML.to_string(),
        _ => ENGINE_BAIDU_HTML.to_string(),
    }
}

pub fn parse_serp_html(
    prefs: &WebResearchPrefs,
    html: &str,
    limit: usize,
) -> Result<Vec<SearchResultItem>, WebResearchError> {
    let parsed = match prefs.engine.as_str() {
        ENGINE_GOOGLE_HTML => parse_google_html(html, limit),
        _ => parse_baidu_html(html, limit),
    };
    // 解析不到条目时，先分清是「引擎改版」还是「被风控拦下」——后者换选择器没用，
    // 只能换引擎或换出口，报错文案必须说清楚这一点。
    match parsed {
        Err(WebResearchError::Parse(message)) if looks_like_bot_challenge(html) => {
            Err(WebResearchError::Network(format!(
                "搜索引擎返回的是验证页或仅支持 JavaScript 的跳转页，而不是搜索结果（{}）：请在设置里换一个搜索引擎，或改用 browser_* 工具",
                provider_id(prefs)
            )))
            .inspect_err(|_: &WebResearchError| {
                tracing::warn!(detail = %message, "web_research SERP 命中反爬验证页");
            })
        }
        other => other,
    }
}

/// 各家风控页的共同特征：没有结果、却带着挑战表单或 anomaly 上报点。
fn looks_like_bot_challenge(html: &str) -> bool {
    const MARKERS: [&str; 7] = [
        "anomaly.js",
        "challenge-form",
        "cc=botnet",
        "captcha-container",
        "g-recaptcha",
        "httpservice/retry/enablejs",
        "百度安全验证",
    ];
    MARKERS.iter().any(|marker| html.contains(marker))
}

/// 百度网页版结果：`.result/.c-container` → `h3 a` + 摘要。
pub fn parse_baidu_html(
    html: &str,
    limit: usize,
) -> Result<Vec<SearchResultItem>, WebResearchError> {
    let document = Html::parse_document(html);
    let result_sel = Selector::parse(".result, .c-container")
        .map_err(|_| WebResearchError::Parse("Baidu 结果选择器无效".into()))?;
    let title_sel = Selector::parse("h3 a")
        .map_err(|_| WebResearchError::Parse("Baidu 标题选择器无效".into()))?;
    let snippet_sel =
        Selector::parse(".c-abstract, .c-span-last, .c-font-normal, [class*=\"content-right\"]")
            .map_err(|_| WebResearchError::Parse("Baidu 摘要选择器无效".into()))?;

    let mut results = Vec::new();
    for node in document.select(&result_sel) {
        if results.len() >= limit {
            break;
        }
        let Some(anchor) = node.select(&title_sel).next() else {
            continue;
        };
        let title = anchor.text().collect::<String>().trim().to_string();
        let url = normalize_baidu_href(anchor.value().attr("href").unwrap_or("").trim());
        if title.is_empty() || url.is_empty() {
            continue;
        }
        let snippet = node
            .select(&snippet_sel)
            .next()
            .map(|el| el.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        results.push(SearchResultItem {
            title,
            url,
            snippet,
        });
    }
    ensure_non_empty(results)
}

/// Google 网页版结果：结果容器中的 `a > h3` + 摘要。
pub fn parse_google_html(
    html: &str,
    limit: usize,
) -> Result<Vec<SearchResultItem>, WebResearchError> {
    let document = Html::parse_document(html);
    let primary = Selector::parse("div.MjjYud")
        .map_err(|_| WebResearchError::Parse("Google 结果选择器无效".into()))?;
    let fallback = Selector::parse("div.g")
        .map_err(|_| WebResearchError::Parse("Google 兜底选择器无效".into()))?;
    let anchor_sel = Selector::parse("a")
        .map_err(|_| WebResearchError::Parse("Google 链接选择器无效".into()))?;
    let title_sel = Selector::parse("h3")
        .map_err(|_| WebResearchError::Parse("Google 标题选择器无效".into()))?;
    let snippet_sel = Selector::parse(".VwiC3b, .aCOpRe, [data-sncf]")
        .map_err(|_| WebResearchError::Parse("Google 摘要选择器无效".into()))?;

    let mut results = parse_google_nodes(
        document.select(&primary),
        &anchor_sel,
        &title_sel,
        &snippet_sel,
        limit,
    );
    if results.is_empty() {
        results = parse_google_nodes(
            document.select(&fallback),
            &anchor_sel,
            &title_sel,
            &snippet_sel,
            limit,
        );
    }
    ensure_non_empty(results)
}

fn parse_google_nodes<'a>(
    nodes: impl Iterator<Item = scraper::ElementRef<'a>>,
    anchor_sel: &Selector,
    title_sel: &Selector,
    snippet_sel: &Selector,
    limit: usize,
) -> Vec<SearchResultItem> {
    let mut results = Vec::new();
    for node in nodes {
        if results.len() >= limit {
            break;
        }
        let Some(anchor) = node
            .select(anchor_sel)
            .find(|anchor| anchor.select(title_sel).next().is_some())
        else {
            continue;
        };
        let Some(title_node) = anchor.select(title_sel).next() else {
            continue;
        };
        let title = title_node.text().collect::<String>().trim().to_string();
        let url = normalize_google_href(anchor.value().attr("href").unwrap_or("").trim());
        if title.is_empty() || url.is_empty() {
            continue;
        }
        let snippet = node
            .select(snippet_sel)
            .next()
            .map(|el| el.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        results.push(SearchResultItem {
            title,
            url,
            snippet,
        });
    }
    results
}

fn ensure_non_empty(
    results: Vec<SearchResultItem>,
) -> Result<Vec<SearchResultItem>, WebResearchError> {
    if results.is_empty() {
        return Err(WebResearchError::Parse(
            "未能从搜索结果页解析到条目（引擎改版或触发风控时，可改用 browser_*）".into(),
        ));
    }
    Ok(results)
}

fn normalize_baidu_href(href: &str) -> String {
    if href.starts_with("//") {
        return format!("https:{href}");
    }
    if href.starts_with('/') {
        return format!("https://www.baidu.com{href}");
    }
    href.to_string()
}

fn normalize_google_href(href: &str) -> String {
    if href.is_empty() {
        return String::new();
    }
    if let Ok(parsed) = url::Url::parse(href) {
        if let Some(target) = parsed
            .query_pairs()
            .find(|(key, _)| key == "q" || key == "url")
            .map(|(_, value)| value.into_owned())
            .filter(|value| value.starts_with("http"))
        {
            return target;
        }
        if matches!(parsed.scheme(), "http" | "https")
            && parsed
                .host_str()
                .is_some_and(|host| !host.ends_with("google.com"))
        {
            return parsed.to_string();
        }
        return String::new();
    }
    if href.starts_with("/url?") {
        if let Ok(parsed) = url::Url::parse(&format!("https://www.google.com{href}")) {
            return parsed
                .query_pairs()
                .find(|(key, _)| key == "q" || key == "url")
                .map(|(_, value)| value.into_owned())
                .filter(|value| value.starts_with("http"))
                .unwrap_or_default();
        }
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prefs_for(engine: &str) -> WebResearchPrefs {
        WebResearchPrefs {
            engine: engine.to_string(),
            ..WebResearchPrefs::default()
        }
    }

    #[test]
    fn the_default_engine_is_baidu() {
        let url = build_search_url(&WebResearchPrefs::default(), "rust async").expect("url");
        assert!(url.contains("www.baidu.com"));
        assert!(url.contains("wd=rust"));
    }

    #[test]
    fn builds_encoded_google_url() {
        let url = build_search_url(&prefs_for(ENGINE_GOOGLE_HTML), "rust async").expect("url");
        assert!(url.contains("www.google.com"));
        assert!(url.contains("q=rust"));
    }

    #[test]
    fn parses_baidu_markup_and_keeps_redirect_url() {
        let html = r#"
        <div class="result c-container">
          <h3><a href="https://www.baidu.com/link?url=opaque">Rust 官网</a></h3>
          <div class="c-abstract">一门可靠且高效的编程语言。</div>
        </div>"#;
        let results = parse_baidu_html(html, 5).expect("parse");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Rust 官网");
        assert_eq!(results[0].url, "https://www.baidu.com/link?url=opaque");
        assert!(results[0].snippet.contains("编程语言"));
    }

    #[test]
    fn parses_google_markup_and_unwraps_result_url() {
        let html = r#"
        <div class="MjjYud">
          <a href="/url?q=https%3A%2F%2Fwww.rust-lang.org%2F&sa=U">
            <h3>Rust Programming Language</h3>
          </a>
          <div class="VwiC3b">A language empowering everyone.</div>
        </div>"#;
        let results = parse_google_html(html, 5).expect("parse");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].url, "https://www.rust-lang.org/");
        assert!(results[0].snippet.contains("empowering"));
    }

    #[test]
    fn a_bot_challenge_page_is_reported_as_blocking_not_as_a_parse_bug() {
        let html = r#"<html><body>
          <form id="challenge-form" action="//duckduckgo.com/anomaly.js?cc=botnet"></form>
        </body></html>"#;
        let err = parse_serp_html(&WebResearchPrefs::default(), html, 5).expect_err("blocked");
        let message = format!("{err:?}");
        assert!(message.contains("验证页"), "unexpected error: {message}");
    }

    #[test]
    fn google_enablejs_page_is_reported_as_network_limitation() {
        let html = r#"<html><body>
          <a href="/httpservice/retry/enablejs">Please click here</a>
        </body></html>"#;
        let err = parse_serp_html(&prefs_for(ENGINE_GOOGLE_HTML), html, 5).expect_err("enablejs");
        let message = format!("{err:?}");
        assert!(
            message.contains("JavaScript"),
            "unexpected error: {message}"
        );
    }
}
