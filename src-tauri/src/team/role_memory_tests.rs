use super::codes::*;
use super::constants::ROLE_MEMORY_MAX_ENTRIES;
use super::conversations::bind_conversation;
use super::role_memory::*;
use super::roles::delete_role;
use super::runtime_tests::{add_role, add_team, conn};
use super::teams::delete_team;

#[test]
fn role_must_belong_to_the_thread_team() {
    let mut conn = conn();
    let (team, lead, members) = add_team(&mut conn);
    let outsider = add_role(&conn, "路人", &[]);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    assert!(check_role_in_thread(&conn, "thread-1", &lead).is_ok());
    assert!(check_role_in_thread(&conn, "thread-1", &members[0]).is_ok());
    let err = check_role_in_thread(&conn, "thread-1", &outsider).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_NOT_IN_TEAM);
    let err = check_role_in_thread(&conn, "thread-2", &lead).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
}

#[test]
fn memory_is_per_role_and_searchable() {
    let mut conn = conn();
    let (_, lead, members) = add_team(&mut conn);
    let first = append_role_memory(
        &conn,
        &members[0],
        "  客户偏好蓝色主色  ",
        vec!["品牌".into(), "品牌".into()],
        1,
    )
    .unwrap();
    append_role_memory(&conn, &members[0], "海报尺寸 A3", vec![], 2).unwrap();
    append_role_memory(&conn, &lead, "负责人自己的事", vec![], 3).unwrap();

    assert_eq!(first.text, "客户偏好蓝色主色");
    assert_eq!(first.tags, ["品牌"]);
    assert_eq!(list_role_memory(&conn, &members[0]).unwrap().len(), 2);
    assert_eq!(list_role_memory(&conn, &members[1]).unwrap().len(), 0);

    let hits = search_role_memory(&conn, &members[0], "品牌 蓝色", 10).unwrap();
    assert_eq!(hits, vec![first.clone()]);
    assert!(search_role_memory(&conn, &members[0], "负责人", 10)
        .unwrap()
        .is_empty());
    assert_eq!(
        search_role_memory(&conn, &members[0], "", 1).unwrap().len(),
        1
    );
}

#[test]
fn update_and_forget_check_revision() {
    let mut conn = conn();
    let (_, _, members) = add_team(&mut conn);
    let role = &members[0];
    let entry = append_role_memory(&conn, role, "旧内容", vec![], 1).unwrap();

    let updated = update_role_memory(&conn, role, &entry.id, "新内容", None, 1, 5).unwrap();
    assert_eq!((updated.text.as_str(), updated.revision), ("新内容", 2));
    let err = update_role_memory(&conn, role, &entry.id, "又改", None, 1, 6).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_MEMORY_CONFLICT);
    let err = update_role_memory(&conn, &members[1], &entry.id, "别人改", None, 2, 6).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_MEMORY_NOT_FOUND);

    let err = forget_role_memory(&conn, role, &entry.id, Some(1)).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_MEMORY_CONFLICT);
    forget_role_memory(&conn, role, &entry.id, Some(2)).unwrap();
    let err = forget_role_memory(&conn, role, &entry.id, None).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_MEMORY_NOT_FOUND);
}

#[test]
fn append_rejects_empty_and_caps_entries() {
    let conn = conn();
    let role = add_role(&conn, "记事员", &[]);
    let err = append_role_memory(&conn, &role, "   ", vec![], 1).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
    for index in 0..ROLE_MEMORY_MAX_ENTRIES {
        append_role_memory(&conn, &role, &format!("第 {index} 条"), vec![], index).unwrap();
    }
    let err = append_role_memory(&conn, &role, "再多一条", vec![], 999).unwrap_err();
    assert_eq!(err.code, TEAM_ROLE_MEMORY_FULL);
}

#[test]
fn deleting_role_drops_its_memory() {
    let mut conn = conn();
    let (team, _, members) = add_team(&mut conn);
    append_role_memory(&conn, &members[0], "要随角色删掉", vec![], 1).unwrap();
    delete_team(&conn, &team).unwrap();
    delete_role(&conn, &members[0]).unwrap();
    assert!(list_role_memory(&conn, &members[0]).unwrap().is_empty());
}
