use super::codes::*;
use super::constants::{
    EXPERIENCE_KEYWORDS_MAX, EXPERIENCE_MAX_ENTRIES, EXPERIENCE_TITLE_MAX_CHARS,
};
use super::role_experience::*;
use super::roles::delete_role;
use super::runtime_tests::{add_role, add_team, conn};
use super::teams::delete_team;

fn words(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

#[test]
fn add_cleans_input_and_starts_verified_once() {
    let conn = conn();
    let role = add_role(&conn, "程序员", &[]);
    let long_title = "长".repeat(EXPERIENCE_TITLE_MAX_CHARS + 10);
    let many: Vec<String> = (0..EXPERIENCE_KEYWORDS_MAX + 3)
        .map(|index| format!("k{index}"))
        .collect();
    let entry = add_experience(&conn, &role, &long_title, "  正文  ", many, 5).unwrap();
    assert_eq!(entry.title.chars().count(), EXPERIENCE_TITLE_MAX_CHARS);
    assert_eq!(entry.body, "正文");
    assert_eq!(entry.keywords.len(), EXPERIENCE_KEYWORDS_MAX);
    assert_eq!(
        (entry.hits, entry.verified, entry.last_used_at),
        (0, 1, None)
    );

    let entry = add_experience(
        &conn,
        &role,
        "t",
        "",
        words(&["登录", "登录", " ", "Auth", "auth"]),
        6,
    )
    .unwrap();
    assert_eq!(entry.keywords, ["登录", "Auth"]);
    let err = add_experience(&conn, &role, "  ", "正文", vec![], 7).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
}

#[test]
fn related_ranks_by_matches_then_verified() {
    let conn = conn();
    let role = add_role(&conn, "程序员", &[]);
    let login = add_experience(
        &conn,
        &role,
        "登录要跑集成测试",
        "",
        words(&["登录", "测试"]),
        1,
    )
    .unwrap();
    let export = add_experience(&conn, &role, "导出保留列顺序", "", words(&["导出"]), 2).unwrap();
    let path = add_experience(&conn, &role, "路径用 path.join", "", words(&["路径"]), 3).unwrap();
    merge_experience(&conn, &role, &path.id, &path.title, "", vec![], 4).unwrap();

    let hits = related_experience(&conn, &role, "修登录页的测试，顺便看下路径", 3).unwrap();
    let ids: Vec<&str> = hits.iter().map(|entry| entry.id.as_str()).collect();
    assert_eq!(ids, [login.id.as_str(), path.id.as_str()]);
    assert!(related_experience(&conn, &role, "完全无关", 3)
        .unwrap()
        .is_empty());
    let other = add_role(&conn, "设计师", &[]);
    assert!(related_experience(&conn, &other, "导出", 3)
        .unwrap()
        .is_empty());

    mark_used(&conn, &role, std::slice::from_ref(&export.id), 9).unwrap();
    let used = get_experience(&conn, &role, &export.id).unwrap().unwrap();
    assert_eq!((used.hits, used.last_used_at), (1, Some(9)));
}

#[test]
fn merge_rewrites_and_unions_keywords() {
    let conn = conn();
    let role = add_role(&conn, "程序员", &[]);
    let entry = add_experience(&conn, &role, "旧标题", "旧", words(&["登录"]), 1).unwrap();
    let merged = merge_experience(
        &conn,
        &role,
        &entry.id,
        "新标题",
        "新",
        words(&["测试", "登录"]),
        5,
    )
    .unwrap();
    assert_eq!(
        (merged.title.as_str(), merged.body.as_str()),
        ("新标题", "新")
    );
    assert_eq!(merged.keywords, ["登录", "测试"]);
    assert_eq!((merged.verified, merged.updated_at), (2, 5));
    let err = merge_experience(&conn, &role, "missing", "t", "", vec![], 6).unwrap_err();
    assert_eq!(err.code, TEAM_EXPERIENCE_NOT_FOUND);
}

#[test]
fn full_role_evicts_least_verified_then_stalest() {
    let conn = conn();
    let role = add_role(&conn, "程序员", &[]);
    let mut ids = Vec::new();
    for index in 0..EXPERIENCE_MAX_ENTRIES {
        let entry =
            add_experience(&conn, &role, &format!("第 {index} 条"), "", vec![], index).unwrap();
        ids.push(entry.id);
    }
    // 第 0 条验证过两次，第 1 条最近用过；该淘汰的是第 2 条。
    merge_experience(&conn, &role, &ids[0], "第 0 条", "", vec![], 100).unwrap();
    mark_used(&conn, &role, &[ids[1].clone()], 200).unwrap();
    add_experience(&conn, &role, "新的一条", "", vec![], 300).unwrap();
    let left = list_experience(&conn, &role).unwrap();
    assert_eq!(left.len() as i64, EXPERIENCE_MAX_ENTRIES);
    assert!(left.iter().all(|entry| entry.id != ids[2]));
    assert!(left.iter().any(|entry| entry.id == ids[0]));
    assert!(left.iter().any(|entry| entry.id == ids[1]));
}

#[test]
fn delete_and_role_removal() {
    let mut conn = conn();
    let (team, _, members) = add_team(&mut conn);
    let entry = add_experience(&conn, &members[0], "t", "", vec![], 1).unwrap();
    let err = delete_experience(&conn, &members[1], &entry.id).unwrap_err();
    assert_eq!(err.code, TEAM_EXPERIENCE_NOT_FOUND);
    add_experience(&conn, &members[0], "随角色删", "", vec![], 2).unwrap();
    delete_experience(&conn, &members[0], &entry.id).unwrap();
    assert_eq!(list_experience(&conn, &members[0]).unwrap().len(), 1);
    delete_team(&conn, &team).unwrap();
    delete_role(&conn, &members[0]).unwrap();
    assert!(list_experience(&conn, &members[0]).unwrap().is_empty());
}
