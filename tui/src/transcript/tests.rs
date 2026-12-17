use serde_json::json;

use super::*;

fn frame(v: Value) -> Value {
    v
}

#[test]
fn tokens_stream_into_one_block_and_close_thinking() {
    let mut t = Transcript::default();
    t.begin_turn("你好");
    t.apply(&frame(
        json!({"type": "thinking", "content": "想", "model_iteration_id": "i1"}),
    ));
    t.apply(&frame(
        json!({"type": "token", "content": "好", "model_iteration_id": "i1"}),
    ));
    t.apply(&frame(
        json!({"type": "token", "content": "的", "model_iteration_id": "i1"}),
    ));
    assert!(matches!(
        &t.blocks[1],
        Block::Thinking { secs: Some(_), .. }
    ));
    assert!(matches!(&t.blocks[2], Block::Assistant { text, .. } if text == "好的"));
}

#[test]
fn tools_update_in_place_and_collapse_at_turn_end() {
    let mut t = Transcript::default();
    t.begin_turn("改");
    for id in ["a", "b"] {
        let start = json!({"type": "tool_start", "tool": "text_file", "call_id": id,
            "input": "{\"action\":\"create\",\"path\":\"x.txt\"}"});
        assert_eq!(t.apply(&start), 1);
        t.apply(&json!({"type": "tool_result", "call_id": id, "output": "ok\nmore"}));
    }
    t.apply(
        &json!({"type": "tool_result", "call_id": "c", "tool": "terminal",
        "output": "拒绝", "executed": false}),
    );
    assert!(matches!(&t.blocks[1], Block::Tool(tool)
        if tool.summary == crate::t!("tui:chat.tool.fileCreate", path = "x.txt")
            && tool.result.as_deref() == Some("ok")));
    assert_eq!(t.end_turn(), 3);
    assert!(matches!(&t.blocks[1], Block::ToolGroup { tools, .. } if tools.len() == 2));
    assert!(matches!(&t.blocks[2], Block::Tool(tool) if tool.state == ToolState::Failed));
    assert!(t.toggle_last_group());
}

#[test]
fn unknown_frames_and_fields_are_ignored() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    assert_eq!(
        t.apply(&json!({"type": "future_frame", "anything": [1, 2]})),
        0
    );
    assert_eq!(t.apply(&json!({"no_type": true})), 0);
    assert_eq!(t.blocks.len(), 1);
    t.apply(
        &json!({"type": "token", "content": "好", "model_iteration_id": "i1",
        "future_field": {"x": 1}}),
    );
    assert!(matches!(&t.blocks[1], Block::Assistant { text, .. } if text == "好"));
}

#[test]
fn todos_refresh_in_place() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    let todo = |s: &str| json!({"type": "todo_update", "todos": [{"content": "a", "status": s}]});
    t.apply(&todo("pending"));
    t.apply(&todo("completed"));
    assert_eq!(t.blocks.len(), 2);
    assert!(matches!(&t.blocks[1], Block::Todo(items) if items[0].state == TodoState::Done));
}

#[test]
fn retract_removes_iteration_text() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    t.apply(&json!({"type": "token", "content": "错的", "model_iteration_id": "i1"}));
    t.apply(&json!({"type": "token_retract", "model_iteration_id": "i1"}));
    t.apply(&json!({"type": "token", "content": "对的", "model_iteration_id": "i2"}));
    assert!(matches!(&t.blocks[1], Block::Retracted));
    assert!(matches!(&t.blocks[2], Block::Assistant { text, .. } if text == "对的"));
}

#[test]
fn permission_marks_tool_waiting_then_resumes() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    t.apply(
        &json!({"type": "tool_permission_request", "tool_name": "terminal",
        "tool_input": {"command": "ls"}, "approval_id": "p"}),
    );
    assert!(matches!(&t.blocks[1], Block::Tool(tool) if tool.state == ToolState::Waiting));
    t.resume_waiting();
    assert!(t.has_running());
}

#[test]
fn approved_call_claims_the_permission_row() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    t.apply(
        &json!({"type": "tool_permission_request", "tool_name": "text_file",
        "tool_input": {"action": "create", "path": "a.txt"}, "approval_id": "p"}),
    );
    t.resume_waiting();
    let start = json!({"type": "tool_start", "tool": "text_file", "call_id": "c1",
        "input": {"action": "create", "path": "a.txt"}});
    assert_eq!(t.apply(&start), 1);
    t.apply(&json!({"type": "tool_result", "call_id": "c1", "output": "ok"}));
    let tools: Vec<_> = t
        .blocks
        .iter()
        .filter(|b| matches!(b, Block::Tool(_)))
        .collect();
    assert_eq!(tools.len(), 1);
    assert!(matches!(tools[0], Block::Tool(tool) if tool.state == ToolState::Ok));
    assert!(!t.has_running());
}

#[test]
fn denied_call_lands_on_the_permission_row() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    t.apply(
        &json!({"type": "tool_permission_request", "tool_name": "terminal",
        "tool_input": {"command": "rm x"}, "approval_id": "p"}),
    );
    t.apply(
        &json!({"type": "tool_result", "call_id": "c2", "tool": "terminal",
        "executed": false, "output": "用户拒绝"}),
    );
    assert_eq!(t.blocks.len(), 2);
    assert!(matches!(&t.blocks[1], Block::Tool(tool) if tool.state == ToolState::Failed));
}

#[test]
fn workers_read_agent_name_and_members_explain_how_they_ended() {
    let mut t = Transcript::default();
    t.begin_turn("@写手 写首页");
    t.apply(
        &json!({"type": "worker_spawned", "worker_id": "w1", "agent_name": "写手",
        "instance_id": "team:r1", "task": "写首页"}),
    );
    t.apply(
        &json!({"type": "worker_spawned", "worker_id": "w2", "name": "旧子代理", "task": "查"}),
    );
    assert!(matches!(&t.blocks[1], Block::Subagent { name, .. } if name == "写手"));
    assert!(matches!(&t.blocks[2], Block::Subagent { name, .. } if name == "旧子代理"));
    t.apply(
        &json!({"type": "worker_done", "worker_id": "w1", "agent_name": "写手",
        "instance_id": "team:r1", "success": true, "asks_lead": true}),
    );
    assert!(matches!(
        &t.blocks[1],
        Block::Subagent {
            outcome: Some((true, _)),
            ..
        }
    ));
    // 办公室成员要负责人定夺时另起一行（只有团队版；Me 没有成员说明行）。
    let notes = usize::from(cfg!(not(feature = "me")));
    #[cfg(not(feature = "me"))]
    assert!(matches!(&t.blocks[3], Block::Notice(text) if text.contains("写手")));
    // 普通子代理结束不另起一行。
    t.apply(&json!({"type": "worker_done", "worker_id": "w2", "success": false}));
    assert_eq!(t.blocks.len(), 3 + notes);
}

/// 负责人的团队工具只有团队版有。
#[cfg(not(feature = "me"))]
#[test]
fn lead_team_tools_read_as_sentences() {
    let mut t = Transcript::default();
    t.begin_turn("x");
    t.apply(
        &json!({"type": "tool_start", "tool": "team_task", "call_id": "k",
        "input": {"action": "reject", "reason": "太长"}}),
    );
    t.apply(
        &json!({"type": "tool_result", "tool": "team_task", "call_id": "k",
        "output": "{\"ok\": true, \"title\": \"首页文案\"}"}),
    );
    assert!(matches!(&t.blocks[1], Block::Tool(tool)
        if tool.summary.contains("太长") && tool.result.as_deref() == Some("首页文案")));
}

/// 一轮里两个成功的工具调用，轮末合成一个组。
fn turn_with_group(t: &mut Transcript) {
    t.begin_turn("x");
    for id in ["a", "b"] {
        t.apply(&json!({"type": "tool_start", "tool": "terminal", "call_id": id, "input": {}}));
        t.apply(&json!({"type": "tool_result", "tool": "terminal", "call_id": id, "output": "ok"}));
    }
    t.end_turn();
}

fn group_states(t: &Transcript) -> Vec<bool> {
    t.blocks
        .iter()
        .filter_map(|b| match b {
            Block::ToolGroup { expanded, .. } => Some(*expanded),
            _ => None,
        })
        .collect()
}

#[test]
fn tool_groups_follow_the_expand_preference() {
    let mut t = Transcript::default();
    turn_with_group(&mut t);
    assert_eq!(group_states(&t), [false], "默认收起");
    // 打开偏好：已有的组（含历史轮）一起展开，之后新合成的组也默认展开。
    assert!(t.set_expand_default(true));
    turn_with_group(&mut t);
    assert_eq!(group_states(&t), [true, true]);
    // 清屏（换对话、重放历史）不丢偏好。
    t.clear();
    turn_with_group(&mut t);
    assert_eq!(group_states(&t), [true]);
}

#[test]
fn ctrl_o_stays_temporary_and_same_value_keeps_it() {
    let mut t = Transcript::default();
    assert!(t.set_expand_default(true));
    turn_with_group(&mut t);
    assert!(t.toggle_last_group());
    assert_eq!(group_states(&t), [false], "Ctrl+O 临时收起");
    assert!(t.expand_groups, "临时收起不改偏好");
    // 同样的值再来一次（重连、自己写完的回声）不动已有的组。
    assert!(!t.set_expand_default(true));
    assert_eq!(group_states(&t), [false]);
    // 偏好真的变了才统一改。
    assert!(t.set_expand_default(false));
    assert!(t.set_expand_default(true));
    assert_eq!(group_states(&t), [true]);
}
