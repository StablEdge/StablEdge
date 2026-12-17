use super::*;

#[test]
fn trigger_at_line_start_or_mid_sentence() {
    assert_eq!(trigger("/mo"), Some((true, "mo".into())));
    assert_eq!(trigger("帮我 /pp"), Some((false, "pp".into())));
    assert_eq!(trigger("a/b"), None);
    assert_eq!(trigger("/model x"), None);
}

#[test]
fn rows_group_commands_then_caps() {
    let caps = parse_capabilities(
        &json!({"groups": [
            {"kind": "skill", "items": [{"id": "pptx"}, {"id": "xlsx"}, {"id": "docx", "name": "Word"}]},
            {"kind": "mcp", "items": [
                {"id": "jira", "available": false, "reason": "已停用"},
                {"id": "github", "tools": [{"id": "a"}, {"id": "b"}]},
            ]},
        ]}),
        &HostInfo::default(),
    );
    assert_eq!(caps[2].name, "Word");
    assert_eq!(caps[4].note, crate::t!("tui:chat.slash.tools", count = 2));
    let menu = SlashMenu {
        tab: TAB_ALL,
        cursor: 0,
        line_start: true,
        filter: String::new(),
    };
    let rows = menu.rows(&caps);
    assert!(matches!(
        rows[0],
        Row::Header {
            label: "tui:chat.slash.tab.commands",
            ..
        }
    ));
    assert_eq!(menu.picks(&caps).len(), ALL_COMMANDS + ALL_PER_KIND * 2);
    assert_eq!(caps[3].note, "已停用");
    let mid = SlashMenu {
        line_start: false,
        ..menu
    };
    assert!(matches!(mid.rows(&caps)[0], Row::CapsRule));
}
