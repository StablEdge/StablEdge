//! 夹具驱动的帧回执测试：一个 JSON 文件一个场景（帧、登录态、Storage 预设响应、期望回执）。
//! 场景从前端 `bridgeKb.test.ts` 逐条转写，另补 §76 的错误映射。

use super::mock::{MockStorage, Route};
use super::{client, tokens};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct FrameSpec {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    body: Value,
}

#[derive(Deserialize)]
struct Fixture {
    name: String,
    #[serde(default = "signed_in_default")]
    signed_in: bool,
    #[serde(default)]
    tokens: Vec<String>,
    frame: FrameSpec,
    #[serde(default)]
    storage: Vec<Route>,
    ack: Value,
    /// 期望的请求总数（不给就不查）。
    #[serde(default)]
    hit_count: Option<usize>,
    /// 必须出现过的原始查询串。
    #[serde(default)]
    query_seen: Vec<String>,
}

fn signed_in_default() -> bool {
    true
}

const DEFAULT_TOKEN: &str = "t1";

async fn run(raw: &str) {
    let fixture: Fixture = serde_json::from_str(raw).expect("fixture json");
    let name = fixture.name.as_str();
    let mock = MockStorage::start(fixture.storage.clone()).await;
    let held = if fixture.tokens.is_empty() {
        tokens(&[DEFAULT_TOKEN])
    } else {
        fixture.tokens.clone()
    };
    let kb = client(&mock.base, fixture.signed_in, &held);
    let actual = match kb.kb_read(&fixture.frame.kind, &fixture.frame.body).await {
        Ok(body) => json!({"ok": true, "body": body}),
        Err(error) => json!({"ok": false, "code": error.code, "message": error.message}),
    };
    assert_eq!(actual, fixture.ack, "fixture {name}");
    let hits = mock.hits();
    if let Some(count) = fixture.hit_count {
        assert_eq!(hits.len(), count, "fixture {name}: hit count");
    }
    for query in &fixture.query_seen {
        assert!(
            hits.iter().any(|hit| &hit.query == query),
            "fixture {name}: query {query} not seen in {:?}",
            hits.iter()
                .map(|hit| hit.query.as_str())
                .collect::<Vec<_>>()
        );
    }
}

macro_rules! fixture {
    ($test:ident, $file:literal) => {
        #[tokio::test]
        async fn $test() {
            run(include_str!(concat!("fixtures/", $file, ".json"))).await;
        }
    };
}

fixture!(signed_out_before_validation, "signed_out");
fixture!(unknown_kind_before_login, "unknown_kind");
fixture!(list_fields_and_paging, "list_fields");
fixture!(list_bad_page_size, "list_bad_page_size");
fixture!(list_not_found, "list_not_found");
fixture!(list_forbidden, "list_forbidden");
fixture!(entries_counts_and_order, "entries_counts");
fixture!(textkb_tree_order_and_counts, "textkb_order");
fixture!(textkb_without_container, "textkb_no_container");
fixture!(docs_slice_and_index_status, "docs_slice");
fixture!(doc_whole_page, "doc_page");
fixture!(doc_not_text, "doc_not_text");
fixture!(doc_bad_uuid, "doc_bad_uuid");
fixture!(doc_offset_out_of_range, "doc_offset_range");
fixture!(search_merges_doc_and_block_hits, "search_merge");
fixture!(search_all_entries_and_scope, "search_all_entries");
fixture!(search_snippet_clip_surrogate, "search_clip");
fixture!(find_query_string, "find_query");
fixture!(non_json_5xx_is_internal, "non_json_5xx");
fixture!(json_5xx_is_unreachable, "json_5xx");
fixture!(renew_once_after_401, "renew_401");
fixture!(enterprise_unauthorized_is_signed_out, "code_5501");
fixture!(real_name_is_forbidden, "code_4501");
fixture!(conflict_409, "conflict_409");
fixture!(validation_422, "validation_422");
