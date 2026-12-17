use serde_json::json;

use super::*;

fn five(active: Option<usize>, done: usize) -> Value {
    let todos: Vec<Value> = (0..5)
        .map(|i| {
            let status = if i < done {
                "completed"
            } else if Some(i) == active {
                "in_progress"
            } else {
                "pending"
            };
            json!({"id": format!("todo-{}", i + 1), "content": format!("第 {} 项", i + 1),
                "activeForm": format!("正在做第 {} 项", i + 1), "status": status})
        })
        .collect();
    json!({"type": "todo_update", "todos": todos})
}

fn items_of(frame: &Value) -> Vec<TodoItem> {
    frame["todos"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(TodoItem::parse)
        .collect()
}

#[test]
fn parse_keeps_id_and_active_form() {
    let item = TodoItem::parse(&json!({"id": "todo-2", "content": "写测试",
        "active_form": "正在写测试", "status": "in_progress"}))
    .unwrap();
    assert_eq!(item.id, "todo-2");
    assert_eq!(item.doing(), "正在写测试");
    assert_eq!(item.state, TodoState::Active);
    let bare = TodoItem::parse(&json!({"content": "跑一下", "status": "weird"})).unwrap();
    assert_eq!(bare.doing(), "跑一下");
    assert_eq!(bare.state, TodoState::Pending);
    assert!(TodoItem::parse(&json!({"content": "  ", "status": "pending"})).is_none());
}

#[test]
fn counts_and_current_item() {
    let items = items_of(&five(Some(1), 1));
    assert_eq!(done_count(&items), 1);
    assert_eq!(current(&items).unwrap().id, "todo-2");
    assert_eq!(headline(&items), "正在做第 2 项");
    crate::i18n::set_locale("zh-CN");
    assert_eq!(dock_parts(&items, 80).0, "待办 1/5");
}

#[test]
fn headline_without_active_item() {
    assert_eq!(headline(&items_of(&five(None, 2))), t(KEY_WAITING_NEXT));
    assert_eq!(headline(&items_of(&five(None, 5))), t(KEY_ALL_DONE));
}

#[test]
fn long_current_item_is_clipped() {
    let long = "长".repeat(ACTIVE_MAX_CELLS);
    let items = vec![TodoItem {
        id: String::new(),
        content: long.clone(),
        active_form: String::new(),
        state: TodoState::Active,
    }];
    let head = headline(&items);
    assert!(width(&head) <= ACTIVE_MAX_CELLS);
    assert!(head.ends_with('…'));
    // 放不下时只截当前项，计数原样。
    let (count, now) = dock_parts(&items, 20);
    assert_eq!(count, count_label(&items));
    assert!(width(&now) <= 20 - width(&count));
}

#[test]
fn docks_only_while_running_and_unfinished() {
    let mut t = Transcript::default();
    t.begin_turn("做五件事");
    t.apply(&five(Some(1), 1));
    let at = t.docked_todo(true).expect("运行中停靠");
    assert!(matches!(t.blocks[at], Block::Todo(_)));
    assert_eq!(t.docked_items(true).unwrap().len(), 5);
    // 轮末收回：不再停靠，块仍在对话流里。
    t.end_turn();
    assert!(t.docked_todo(false).is_none());
    assert!(t.blocks.iter().any(|b| matches!(b, Block::Todo(_))));
    // 全部完成不停靠。
    t.begin_turn("再来");
    t.apply(&five(None, 5));
    assert!(t.docked_todo(true).is_none());
}

#[test]
fn previous_turn_todos_do_not_dock() {
    let mut t = Transcript::default();
    t.begin_turn("一");
    t.apply(&five(Some(0), 0));
    t.end_turn();
    t.begin_turn("二");
    assert!(t.docked_todo(true).is_none());
}

#[test]
fn ctrl_o_priority_chain() {
    assert_eq!(expand_target(true, true), ExpandTarget::Card);
    assert_eq!(expand_target(false, true), ExpandTarget::Todo);
    assert_eq!(expand_target(false, false), ExpandTarget::ToolGroup);
}
