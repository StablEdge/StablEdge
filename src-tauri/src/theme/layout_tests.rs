use super::*;

fn leaf(kind: &str) -> Value {
    json!({ "type": "leaf", "kind": kind })
}

fn split(first: Value, second: Value) -> Value {
    json!({ "type": "split", "direction": "row", "ratio": 0.5, "children": [first, second] })
}

fn with_workspace(root: Value) -> ThemeLayout {
    ThemeLayout {
        workspace: Some(json!({ "root": root, "tabKindPane": {}, "hidden": {} })),
        ..ThemeLayout::default()
    }
}

fn check(layout: &ThemeLayout) -> (ThemeLayout, Vec<ThemeIssue>) {
    let mut errors = Vec::new();
    let out = validate_layout(layout, &mut errors);
    (out, errors)
}

#[test]
fn builtin_panes_and_one_plugin_slot_are_normalized() {
    let root = split(
        split(
            leaf("conversation"),
            json!({ "type": "leaf", "leafId": "editor:pane-1" }),
        ),
        split(leaf("file"), leaf("pluginSlot")),
    );
    let (out, errors) = check(&with_workspace(root));
    assert!(errors.is_empty(), "{errors:?}");
    let text = out.workspace.unwrap().to_string();
    assert!(text.contains("\"leafId\":\"editor:pane-theme-"));
    assert!(!text.contains("pane-1"));
    assert!(text.contains("\"leafId\":\"pluginSlot\""));
}

#[test]
fn plugin_leaves_duplicates_and_bad_ratios_are_rejected() {
    let cases = [
        split(leaf("conversation"), leaf("plugin:com.example.x")),
        split(leaf("file"), leaf("file")),
        split(leaf("pluginSlot"), leaf("pluginSlot")),
        json!({ "type": "split", "direction": "row", "ratio": 0.95, "children": [leaf("file"), leaf("terminal")] }),
        json!({ "type": "split", "direction": "diagonal", "ratio": 0.5, "children": [leaf("file"), leaf("terminal")] }),
        json!({ "type": "split", "direction": "row", "ratio": 0.5, "children": [leaf("file")] }),
        json!({ "type": "tabs" }),
    ];
    for root in cases {
        let (_, errors) = check(&with_workspace(root.clone()));
        assert_eq!(errors.len(), 1, "{root}");
        assert_eq!(errors[0].code, codes::LAYOUT_INVALID);
    }
}

#[test]
fn depth_and_leaf_count_are_bounded() {
    let mut deep = leaf("editor");
    for _ in 0..WORKSPACE_MAX_DEPTH {
        deep = split(deep, leaf("editor"));
    }
    assert_eq!(check(&with_workspace(deep)).1.len(), 1);

    // 4 层满二叉树：深度 5（不超限），16 个叶子（超过 12）。
    fn balanced(levels: u32) -> Value {
        if levels == 0 {
            return leaf("editor");
        }
        split(balanced(levels - 1), balanced(levels - 1))
    }
    let (_, errors) = check(&with_workspace(balanced(4)));
    assert_eq!(errors.len(), 1);
    assert!(errors[0]
        .message
        .contains(&WORKSPACE_MAX_LEAVES.to_string()));
}

#[test]
fn unknown_workspace_keys_and_size_params_are_rejected() {
    let layout = ThemeLayout {
        workspace: Some(json!({ "root": leaf("editor"), "extra": 1 })),
        sidebar_width: Some(500.0),
        composer_min_height: Some(10.0),
        bubble_max_width: Some(120.0),
        chat_column: Some("<wide>".into()),
    };
    assert_eq!(check(&layout).1.len(), 5);
}

#[cfg(feature = "gui")]
#[test]
fn layout_backup_must_be_a_small_object() {
    assert!(validate_layout_backup(&json!({ "root": {} })).is_ok());
    assert!(validate_layout_backup(&json!([1, 2])).is_err());
    let big = json!({ "blob": "x".repeat(MAX_LAYOUT_BACKUP_BYTES) });
    assert_eq!(
        validate_layout_backup(&big).unwrap_err().code,
        codes::LAYOUT_BACKUP_INVALID
    );
}
