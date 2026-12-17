//! 旧版随启动迁移的纯判定（从 `resident_tests.rs` 拆出）。

use super::*;
use serde_json::{json, Value};

const WORKSPACE: &str = "main";

fn window(id: &str, extra: Value) -> PluginWindowContribution {
    let mut value = json!({
        "id": id,
        "title": "t",
        "workspace": WORKSPACE,
        "size": { "width": 200, "height": 200 }
    });
    if let (Some(base), Some(extra)) = (value.as_object_mut(), extra.as_object()) {
        for (key, item) in extra {
            base.insert(key.clone(), item.clone());
        }
    }
    serde_json::from_value(value).expect("window fixture")
}

fn ids(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

#[test]
fn legacy_autostart_migrates_only_granted_main_windows_of_enabled_plugins() {
    let startup_main = [window("float", json!({ "open_on_startup": true }))];
    assert!(migrates_legacy_autostart(true, &startup_main, |_| true));
    assert!(
        !migrates_legacy_autostart(true, &startup_main, |_| false),
        "没授予 ui.window.autostart 不迁"
    );
    assert!(
        !migrates_legacy_autostart(false, &startup_main, |_| true),
        "已停用不迁"
    );

    let startup_secondary = [
        window("float", json!({})),
        window("extra", json!({ "open_on_startup": true })),
    ];
    assert!(
        !migrates_legacy_autostart(true, &startup_secondary, |_| true),
        "随启动写在非主窗口上不迁"
    );

    let no_startup = [window("float", json!({}))];
    assert!(!migrates_legacy_autostart(true, &no_startup, |_| true));

    let granted_elsewhere = [window("float", json!({ "open_on_startup": true }))];
    assert!(
        !migrates_legacy_autostart(true, &granted_elsewhere, |workspace_id| workspace_id
            != WORKSPACE),
        "授权按主窗口锚定的 workspace 判断"
    );
}

#[test]
fn merge_keeps_existing_order_without_duplicates() {
    let mut list = ids(&["a", "b"]);
    merge_ids(&mut list, &ids(&["b", "c", "c"]));
    assert_eq!(list, ids(&["a", "b", "c"]));
}
