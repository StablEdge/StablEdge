//! 常驻名单分流与权限变更重开的纯判定（旧版随启动迁移见 `resident_migration_tests.rs`）。

use super::*;
use crate::plugin::registry::STATUS_ENABLED;
use serde_json::{json, Value};

const WORKSPACE: &str = "main";
const PLUGIN: &str = "example.float";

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
fn plugins_with_a_main_window_use_the_window_list() {
    assert_eq!(
        resident_list_for(&[window("float", json!({}))]),
        ResidentList::Window
    );
    assert_eq!(
        resident_list_for(&[window("float", json!({ "launch": "panel" }))]),
        ResidentList::Agent,
        "只保留面板的插件不是外置窗口插件"
    );
    assert_eq!(resident_list_for(&[]), ResidentList::Agent);
    assert_eq!(
        resident_list_of(None),
        ResidentList::Agent,
        "已卸载的插件只可能改回手动"
    );
}

#[test]
fn installed_plugins_may_become_window_resident_even_when_not_enabled() {
    for status in [
        STATUS_ENABLED,
        "disabled",
        "enabling",
        "disabling",
        "failed",
    ] {
        assert!(
            window_resident_admissible(Some(status)),
            "{status} 的包还在本机"
        );
    }
    assert!(!window_resident_admissible(Some(STATUS_UNINSTALLED)));
    assert!(!window_resident_admissible(Some(STATUS_UNINSTALLING)));
    assert!(!window_resident_admissible(None));
}

#[cfg(feature = "gui")]
#[test]
fn only_enabled_plugins_open_when_set_resident() {
    assert!(opens_when_set_resident(STATUS_ENABLED));
    for status in ["disabled", "enabling", "disabling", "failed"] {
        assert!(!opens_when_set_resident(status), "{status} 不当场开窗");
    }
}

#[cfg(feature = "gui")]
#[test]
fn enabling_opens_only_window_resident_plugins() {
    let residents = ids(&["a", PLUGIN]);
    assert!(opens_after_enable(&residents, PLUGIN));
    assert!(!opens_after_enable(&residents, "b"));
    assert!(!opens_after_enable(&[], PLUGIN));
}

#[test]
fn resident_true_writes_only_the_routed_list() {
    let mut agent = ids(&["a"]);
    let mut window = ids(&[PLUGIN, "b"]);
    apply_resident_change(&mut agent, &mut window, "c", ResidentList::Agent, true);
    assert_eq!(agent, ids(&["a", "c"]));
    assert_eq!(window, ids(&[PLUGIN, "b"]));

    apply_resident_change(&mut agent, &mut window, PLUGIN, ResidentList::Window, true);
    assert_eq!(window, ids(&["b", PLUGIN]), "重复设为常驻排到末尾、不重复");
    assert_eq!(agent, ids(&["a", "c"]));
}

#[test]
fn resident_false_removes_from_both_lists() {
    let mut agent = ids(&["a", PLUGIN]);
    let mut window = ids(&[PLUGIN, "b"]);
    apply_resident_change(&mut agent, &mut window, PLUGIN, ResidentList::Agent, false);
    assert_eq!(agent, ids(&["a"]));
    assert_eq!(window, ids(&["b"]));
}

#[test]
fn remove_plugin_id_reports_a_change_only_when_present() {
    let mut list = ids(&["a", PLUGIN, "b"]);
    assert!(remove_plugin_id(&mut list, PLUGIN));
    assert_eq!(list, ids(&["a", "b"]));

    assert!(!remove_plugin_id(&mut list, PLUGIN), "再移除一次没有变化");
    assert_eq!(list, ids(&["a", "b"]));
}

#[test]
fn remove_plugin_id_matches_whole_ids_only() {
    let extended = format!("{PLUGIN}.extra");
    let mut list = ids(&[extended.as_str(), "example"]);
    assert!(!remove_plugin_id(&mut list, PLUGIN));
    assert_eq!(list, ids(&[extended.as_str(), "example"]));
}

#[test]
fn union_is_deduplicated_and_keeps_order() {
    let union = resident_union(&ids(&["a", "b"]), &ids(&["c", "a", "d"]));
    assert_eq!(union, ids(&["a", "b", "c", "d"]));
    assert!(resident_union(&[], &[]).is_empty());
}

#[cfg(feature = "gui")]
#[test]
fn only_a_grant_reopens_and_only_windows_that_were_open() {
    let main_ids = ids(&["float", "side"]);
    assert!(windows_to_reopen(false, main_ids.clone(), |_| true).is_empty());
    assert_eq!(
        windows_to_reopen(true, main_ids, |window_id| window_id == "side"),
        ids(&["side"])
    );
    assert!(windows_to_reopen(true, Vec::new(), |_| true).is_empty());
}

#[cfg(feature = "gui")]
#[test]
fn opening_focus_policy_is_fixed() {
    const { assert!(RESIDENT_SET_TAKES_FOCUS) };
    const { assert!(!REOPEN_AFTER_GRANT_TAKES_FOCUS) };
    const { assert!(!ENABLE_OPEN_TAKES_FOCUS) };
}
