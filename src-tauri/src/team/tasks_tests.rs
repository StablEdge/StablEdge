use super::codes::*;
use super::constants::TASK_PROGRESS_MAX;
use super::conversations::{bind_conversation, unbind_conversation};
use super::runtime::{check_turn, resolve_turn};
use super::runtime_tests::{add_team, conn};
use super::tasks::*;
use rusqlite::Connection;

fn office(conn: &mut Connection) -> (String, Vec<String>) {
    let (team, lead, members) = add_team(conn);
    bind_conversation(conn, "thread-1", &team, 1).unwrap();
    (lead, members)
}

#[test]
fn ticked_delivery_goes_to_review_then_accepted() {
    let mut conn = conn();
    let (_, members) = office(&mut conn);
    let task = create_task(&conn, "thread-1", &members[0], "查三家竞品\n细节", "w1", 10).unwrap();
    assert_eq!(
        (task.status, task.attempt, task.title.as_str()),
        (TeamTaskStatus::Running, 1, "查三家竞品")
    );
    record_progress(
        &conn,
        "thread-1",
        &task.id,
        TaskProgressKind::Tool,
        "web_search",
        None,
        11,
    )
    .unwrap();
    let task = submit_task(
        &conn,
        "thread-1",
        &task.id,
        true,
        "做完了",
        vec!["a.md".into(), " ".into()],
        12,
    )
    .unwrap();
    assert_eq!((task.status, task.ticked), (TeamTaskStatus::Review, true));
    assert_eq!(task.files, ["a.md"]);
    let task = review_task(&conn, "thread-1", &task.id, true, "", 13).unwrap();
    assert_eq!(task.status, TeamTaskStatus::Accepted);
    let kinds: Vec<_> = task.progress.iter().map(|step| step.kind).collect();
    assert_eq!(
        kinds,
        [
            TaskProgressKind::Start,
            TaskProgressKind::Tool,
            TaskProgressKind::Submit,
            TaskProgressKind::Accept
        ]
    );
}

#[test]
fn unticked_delivery_and_rejection_need_a_new_attempt() {
    let mut conn = conn();
    let (_, members) = office(&mut conn);
    let task = create_task(&conn, "thread-1", &members[0], "整理表格", "w1", 10).unwrap();
    let task = submit_task(&conn, "thread-1", &task.id, false, "登录不了", vec![], 11).unwrap();
    assert_eq!(
        (task.status, task.ticked),
        (TeamTaskStatus::Rejected, false)
    );
    let err = review_task(&conn, "thread-1", &task.id, true, "", 12).unwrap_err();
    assert_eq!(err.code, TEAM_TASK_STATE);
    let task = redispatch_task(&conn, "thread-1", &task.id, "换个来源", "w2", 13).unwrap();
    assert_eq!(
        (task.status, task.attempt, task.worker_id.as_str()),
        (TeamTaskStatus::Running, 2, "w2")
    );
    let task = submit_task(&conn, "thread-1", &task.id, true, "好了", vec![], 14).unwrap();
    let err = review_task(&conn, "thread-1", &task.id, false, "  ", 15).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
    let task = review_task(&conn, "thread-1", &task.id, false, "缺 B 公司", 15).unwrap();
    assert_eq!(
        (task.status, task.reject_reason.as_str()),
        (TeamTaskStatus::Rejected, "缺 B 公司")
    );
}

#[test]
fn a_question_keeps_the_attempt() {
    let mut conn = conn();
    let (_, members) = office(&mut conn);
    let task = create_task(&conn, "thread-1", &members[0], "写报告", "w1", 10).unwrap();
    let task = ask_on_task(&conn, "thread-1", &task.id, "要中文还是英文？", 11).unwrap();
    assert_eq!(task.status, TeamTaskStatus::Todo);
    let task = redispatch_task(&conn, "thread-1", &task.id, "中文", "w2", 12).unwrap();
    assert_eq!(task.attempt, 1);
}

#[test]
fn one_running_card_per_member_and_only_team_members() {
    let mut conn = conn();
    let (lead, members) = office(&mut conn);
    let first = create_task(&conn, "thread-1", &members[0], "甲", "w1", 10).unwrap();
    let err = create_task(&conn, "thread-1", &members[0], "乙", "w2", 11).unwrap_err();
    assert_eq!(err.code, TEAM_TASK_MEMBER_BUSY);
    create_task(&conn, "thread-1", &members[1], "丙", "w3", 11).unwrap();
    let err = create_task(&conn, "thread-1", &lead, "丁", "w4", 11).unwrap_err();
    assert_eq!(err.code, TEAM_MEMBER_NOT_FOUND);
    let err = create_task(&conn, "thread-2", &members[0], "戊", "w5", 11).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
    let err = redispatch_task(&conn, "thread-1", &first.id, "再来", "w6", 12).unwrap_err();
    assert_eq!(err.code, TEAM_TASK_STATE);
    let err = submit_task(&conn, "thread-1", "nope", true, "", vec![], 12).unwrap_err();
    assert_eq!(err.code, TEAM_TASK_NOT_FOUND);
}

#[test]
fn new_turn_interrupts_leftover_running_cards() {
    let mut conn = conn();
    let (_, members) = office(&mut conn);
    let running = create_task(&conn, "thread-1", &members[0], "甲", "w1", 10).unwrap();
    let done = create_task(&conn, "thread-1", &members[1], "乙", "w2", 10).unwrap();
    submit_task(&conn, "thread-1", &done.id, true, "好了", vec![], 11).unwrap();
    resolve_turn(&conn, "thread-1", &[]).unwrap();
    let statuses: Vec<_> = list_tasks(&conn, "thread-1")
        .unwrap()
        .into_iter()
        .map(|task| (task.id, task.status))
        .collect();
    assert_eq!(
        statuses,
        [
            (running.id.clone(), TeamTaskStatus::Interrupted),
            (done.id, TeamTaskStatus::Review)
        ]
    );
    let task = redispatch_task(&conn, "thread-1", &running.id, "接着做", "w3", 12).unwrap();
    assert_eq!(task.attempt, 2);
    let task = end_task(
        &conn,
        "thread-1",
        &task.id,
        TaskProgressKind::Fail,
        "出错了",
        13,
    )
    .unwrap();
    assert_eq!(task.status, TeamTaskStatus::Interrupted);
}

/// 终端发送前的预校验只查人，不碰卡片：执行中的卡片还是执行中。
#[test]
fn pre_send_check_leaves_running_cards_alone() {
    let mut conn = conn();
    let (lead, members) = office(&mut conn);
    let running = create_task(&conn, "thread-1", &members[0], "甲", "w1", 10).unwrap();
    check_turn(&conn, "thread-1", std::slice::from_ref(&members[1])).unwrap();
    let err = check_turn(&conn, "thread-1", &[lead]).unwrap_err();
    assert_eq!(err.code, TEAM_MEMBER_NOT_FOUND);
    let err = check_turn(&conn, "thread-2", &[]).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
    let tasks = list_tasks(&conn, "thread-1").unwrap();
    assert_eq!(
        tasks
            .iter()
            .map(|task| (&task.id, task.status))
            .collect::<Vec<_>>(),
        [(&running.id, TeamTaskStatus::Running)]
    );
}

#[test]
fn progress_drops_oldest_tool_steps_first_and_cards_go_with_the_office() {
    let mut conn = conn();
    let (_, members) = office(&mut conn);
    let task = create_task(&conn, "thread-1", &members[0], "甲", "w1", 10).unwrap();
    record_progress(
        &conn,
        "thread-1",
        &task.id,
        TaskProgressKind::Steer,
        "补充",
        None,
        11,
    )
    .unwrap();
    for index in 0..TASK_PROGRESS_MAX {
        record_progress(
            &conn,
            "thread-1",
            &task.id,
            TaskProgressKind::Tool,
            &format!("步骤 {index}"),
            None,
            12,
        )
        .unwrap();
    }
    let task = get_task(&conn, "thread-1", &task.id).unwrap().unwrap();
    assert_eq!(task.progress.len(), TASK_PROGRESS_MAX);
    assert_eq!(task.progress[0].kind, TaskProgressKind::Start);
    assert_eq!(task.progress[1].kind, TaskProgressKind::Steer);
    assert_eq!(task.progress[2].text, "步骤 2");
    assert!(unbind_conversation(&conn, "thread-1").unwrap());
    assert!(list_tasks(&conn, "thread-1").unwrap().is_empty());
}

#[test]
fn consult_steps_name_a_colleague_in_the_team() {
    let mut conn = conn();
    let (lead, members) = office(&mut conn);
    let task = create_task(&conn, "thread-1", &members[0], "甲", "w1", 10).unwrap();
    let ask = TaskProgressKind::Consult;
    record_progress(
        &conn,
        "thread-1",
        &task.id,
        ask,
        "配色？",
        Some(&members[1]),
        11,
    )
    .unwrap();
    let task = record_progress(
        &conn,
        "thread-1",
        &task.id,
        TaskProgressKind::ConsultReply,
        "蓝色",
        Some(&members[1]),
        12,
    )
    .unwrap();
    let last = task.progress.last().unwrap();
    assert_eq!(
        (last.kind, last.peer.as_deref()),
        (TaskProgressKind::ConsultReply, Some(members[1].as_str()))
    );
    let err = record_progress(&conn, "thread-1", &task.id, ask, "配色？", None, 13).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
    let err = record_progress(
        &conn,
        "thread-1",
        &task.id,
        TaskProgressKind::Tool,
        "x",
        Some(&members[1]),
        13,
    )
    .unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
    let err =
        record_progress(&conn, "thread-1", &task.id, ask, "配色？", Some(&lead), 13).unwrap_err();
    assert_eq!(err.code, TEAM_MEMBER_NOT_FOUND);
    let json = serde_json::to_value(&task.progress[0]).unwrap();
    assert!(json.get("peer").is_none());
}
