//! Worker KV：按 Worker 隔离、与界面 KV 互不可见、按键名翻页、前缀不按 `LIKE` 通配。

use super::*;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry_preview_anchor::anchor_preview_at;
use crate::plugin::workspace::MAX_KV_ITEM_BYTES;

/// 借预览锚点的注册表行满足 `plugin_kv` 的外键；这里只测存取，不涉及授权。
const PLUGIN: &str = STUDIO_PREVIEW_PLUGIN_ID;
const WORKER: &str = "main";
const OTHER_WORKER: &str = "ocr";
const UI_WORKSPACE: &str = "main";

struct Fixture {
    _root: tempfile::TempDir,
    service: PluginWorkspaceService,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let service = PluginWorkspaceService::new(
        user_root.join("plugin"),
        user_root.join("plugindata"),
        user_root.clone(),
    );
    anchor_preview_at(&user_root).expect("anchor");
    Fixture {
        _root: root,
        service,
    }
}

impl Fixture {
    fn set(&self, worker: &str, key: &str, value: &str) {
        self.service
            .worker_kv_set(PLUGIN, worker, key, value)
            .expect("set");
    }

    fn get(&self, worker: &str, key: &str) -> Option<String> {
        self.service
            .worker_kv_get(PLUGIN, worker, key)
            .expect("get")
    }

    fn keys(
        &self,
        prefix: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> (Vec<String>, Option<String>) {
        let page = self
            .service
            .worker_kv_list(PLUGIN, WORKER, prefix, cursor, limit)
            .expect("list");
        let keys = page.items.into_iter().map(|item| item.key).collect();
        (keys, page.next_cursor)
    }
}

#[test]
fn set_get_delete_round_trip() {
    let fx = fixture();
    assert_eq!(fx.get(WORKER, "draft"), None);
    fx.set(WORKER, "draft", r#"{"n":1}"#);
    assert_eq!(fx.get(WORKER, "draft").as_deref(), Some(r#"{"n":1}"#));
    fx.set(WORKER, "draft", "2");
    assert_eq!(fx.get(WORKER, "draft").as_deref(), Some("2"));
    assert!(fx
        .service
        .worker_kv_delete(PLUGIN, WORKER, "draft")
        .expect("delete"));
    assert!(!fx
        .service
        .worker_kv_delete(PLUGIN, WORKER, "draft")
        .expect("delete again"));
    assert_eq!(fx.get(WORKER, "draft"), None);
}

#[test]
fn workers_and_ui_do_not_see_each_other() {
    let fx = fixture();
    fx.set(WORKER, "token", r#""worker-main""#);
    assert_eq!(fx.get(OTHER_WORKER, "token"), None);
    fx.service
        .put_kv(PLUGIN, UI_WORKSPACE, "token", r#""ui""#)
        .expect("ui put");
    assert_eq!(fx.get(WORKER, "token").as_deref(), Some(r#""worker-main""#));
    assert!(!fx
        .service
        .worker_kv_delete(PLUGIN, OTHER_WORKER, "token")
        .expect("delete"));
    assert_eq!(
        fx.keys("", None, WORKER_KV_LIST_DEFAULT_LIMIT).0,
        vec!["token"]
    );
}

#[test]
fn list_pages_by_key_and_prefix_is_literal() {
    let fx = fixture();
    for key in ["a.2", "b.1", "a.1", "a_3", "aX1"] {
        fx.set(WORKER, key, "0");
    }
    let (first, cursor) = fx.keys("a.", None, 1);
    assert_eq!(first, vec!["a.1"]);
    assert_eq!(cursor.as_deref(), Some("a.1"));
    let (second, cursor) = fx.keys("a.", cursor.as_deref(), 1);
    assert_eq!(second, vec!["a.2"]);
    assert_eq!(cursor, None);
    // `_` 在 LIKE 里会匹配任意字符，这里必须只按字面量取到 `a_3`。
    assert_eq!(fx.keys("a_", None, 10).0, vec!["a_3"]);
    let (all, cursor) = fx.keys("", None, 10);
    assert_eq!(all, vec!["a.1", "a.2", "aX1", "a_3", "b.1"]);
    assert_eq!(cursor, None);
}

#[test]
fn list_reports_size_and_time_but_not_value() {
    let fx = fixture();
    fx.set(WORKER, "doc", r#"{"text":"hello"}"#);
    let page = fx
        .service
        .worker_kv_list(PLUGIN, WORKER, "", None, 1)
        .expect("list");
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].size_bytes, r#"{"text":"hello"}"#.len() as u64);
    assert!(page.items[0].updated_at > 0);
    let json = serde_json::to_value(&page).expect("json");
    assert!(json["items"][0].get("value").is_none());
}

#[test]
fn invalid_key_prefix_or_cursor_is_rejected() {
    let fx = fixture();
    let unsafe_path = |result: Result<_, PluginWorkspaceError>| {
        matches!(result, Err(PluginWorkspaceError::UnsafePath))
    };
    assert!(unsafe_path(
        fx.service.worker_kv_get(PLUGIN, WORKER, "../x").map(|_| ())
    ));
    assert!(unsafe_path(
        fx.service.worker_kv_set(PLUGIN, WORKER, "", "1")
    ));
    assert!(unsafe_path(
        fx.service
            .worker_kv_list(PLUGIN, WORKER, "a/b", None, 1)
            .map(|_| ())
    ));
    assert!(unsafe_path(
        fx.service
            .worker_kv_list(PLUGIN, WORKER, "", Some("a b"), 1)
            .map(|_| ())
    ));
}

#[test]
fn oversized_item_is_rejected_before_writing() {
    let fx = fixture();
    let huge = format!("\"{}\"", "x".repeat(MAX_KV_ITEM_BYTES));
    let result = fx.service.worker_kv_set(PLUGIN, WORKER, "big", &huge);
    assert!(matches!(
        result,
        Err(PluginWorkspaceError::KvItemTooLarge { .. })
    ));
    assert_eq!(fx.get(WORKER, "big"), None);
}
