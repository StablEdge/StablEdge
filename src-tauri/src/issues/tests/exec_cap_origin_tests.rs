//! 审批卡发起方标注（只展示）：Free 不标；Capped 标并带宿主给出的标题与链接；查询失败 / 查不清
//! 标但不带标题；链接只留 http / https。

use super::exec_cap_tests::external_issue;
use super::fixtures::{db, parents, AGENT, NOW};
use crate::issues::exec_cap::ExecCap;
use crate::issues::exec_cap_derive::{derive_on, Derived};
use crate::issues::exec_cap_origin::{
    clean_title, issue_display_on, origin_from, safe_link, SessionOrigin, ORIGIN_TITLE_MAX_CHARS,
};
use crate::issues::rows;

const GITHUB_LINK: &str = "https://github.com/acme/app/issues/7#issuecomment-1";

#[test]
fn free_session_is_not_tagged() {
    let found = origin_from(&Derived::Free, |_| panic!("Free 不该查任务"));
    assert_eq!(found, SessionOrigin::default());
    assert!(!found.external);
    let json = serde_json::to_value(&found).unwrap();
    assert_eq!(json, serde_json::json!({ "external": false }));
}

#[test]
fn capped_session_is_tagged_with_host_title_and_link() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = external_issue(&mut conn);
    let found = derive_on(&conn, Some(AGENT), &parents(&[]), NOW);
    assert_eq!(found.cap(), Some(ExecCap::NoExec));
    let origin = origin_from(&found, |id| issue_display_on(&conn, id, NOW));
    let title = rows::get(&conn, &issue_id, NOW).unwrap().record.title;
    assert!(origin.external);
    assert_eq!(origin.issue_title.as_deref(), Some(title.as_str()));
    assert_eq!(origin.issue_link.as_deref(), Some(GITHUB_LINK));
    let json = serde_json::to_value(&origin).unwrap();
    assert_eq!(json["external"], true);
    assert_eq!(json["issue_link"], GITHUB_LINK);
}

#[test]
fn lookup_failure_is_tagged_without_title() {
    let (_dir, conn) = db();
    // 推导出封顶但任务查不到（查询失败 / 已不存在）。
    let found = Derived::Capped {
        cap: ExecCap::NoExec,
        issue_id: Some("missing".into()),
        why: "会话在外部任务 missing 的归属链上".into(),
    };
    let origin = origin_from(&found, |id| issue_display_on(&conn, id, NOW));
    assert_eq!(origin, SessionOrigin::external_unknown());
    // 查不清（没有任务 id）同样标外部、不带标题。
    let unclear = Derived::Capped {
        cap: ExecCap::NoExec,
        issue_id: None,
        why: "任务库读写失败".into(),
    };
    let origin = origin_from(&unclear, |_| panic!("没有任务 id 不该查"));
    assert!(origin.external);
    assert_eq!(origin.issue_title, None);
    assert_eq!(origin.issue_link, None);
    let json = serde_json::to_value(&origin).unwrap();
    assert_eq!(json, serde_json::json!({ "external": true }));
}

#[test]
fn released_session_is_still_tagged() {
    let found = Derived::Capped {
        cap: ExecCap::LocalEdit,
        issue_id: Some("i1".into()),
        why: "本人已放开".into(),
    };
    let origin = origin_from(&found, |_| Some(("修登录页".into(), None)));
    assert!(origin.external);
    assert_eq!(origin.issue_title.as_deref(), Some("修登录页"));
    assert_eq!(origin.issue_link, None);
}

#[test]
fn only_http_links_survive() {
    assert_eq!(safe_link(GITHUB_LINK).as_deref(), Some(GITHUB_LINK));
    assert!(safe_link("http://example.com/a").is_some());
    for bad in [
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "data:text/html,<b>x</b>",
        "file:///etc/passwd",
        "/relative/path",
        "",
        "   ",
    ] {
        assert_eq!(safe_link(bad), None, "{bad}");
    }
    let found = Derived::Capped {
        cap: ExecCap::NoExec,
        issue_id: Some("i1".into()),
        why: String::new(),
    };
    let origin = origin_from(&found, |_| {
        Some(("<b>x</b>".into(), Some("javascript:alert(1)".into())))
    });
    assert!(origin.external);
    // 标题原样交给前端（前端按纯文本渲染）；不安全链接丢掉。
    assert_eq!(origin.issue_title.as_deref(), Some("<b>x</b>"));
    assert_eq!(origin.issue_link, None);
}

#[test]
fn titles_are_trimmed_and_bounded() {
    assert_eq!(clean_title("  a\u{0007}b\n "), Some("ab".to_owned()));
    assert_eq!(clean_title("   "), None);
    let long = "长".repeat(ORIGIN_TITLE_MAX_CHARS + 10);
    assert_eq!(
        clean_title(&long).unwrap().chars().count(),
        ORIGIN_TITLE_MAX_CHARS
    );
}
