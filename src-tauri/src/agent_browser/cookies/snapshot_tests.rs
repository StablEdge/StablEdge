//! 注入快照与回写比对（`cookies::snapshot`）单测：只写 agent 本轮真正改过的 Cookie。

use super::*;
use std::path::PathBuf;

/// 域 Cookie 与 host-only Cookie 的 domain 写法。
const D: &str = ".a.example";
const H: &str = "a.example";

fn cookie(name: &str, value: &str, domain: &str) -> CookieRecord {
    CookieRecord {
        name: name.into(),
        value: value.into(),
        domain: domain.into(),
        path: "/".into(),
        expires: Some(1_900_000_000.0),
        http_only: true,
        secure: true,
        same_site: Some("Lax".into()),
        partition_key: None,
    }
}

fn snap(records: &[CookieRecord]) -> HashMap<CookieKey, CookieRecord> {
    index(records)
}

fn names(plan: &WriteBackPlan) -> Vec<String> {
    let mut out: Vec<String> = plan
        .write
        .iter()
        .map(|c| format!("{}@{}={}", c.name, c.domain, c.value))
        .collect();
    out.sort();
    out
}

fn profile(id: &str) -> CookieSource {
    let root = PathBuf::from("root").join("browser_identities");
    CookieSource::Profile {
        data_dir: root.join(id),
    }
}

#[test]
fn nothing_changed_writes_nothing() {
    let user = vec![cookie("sid", "u1", D), cookie("t", "x", H)];
    let plan = plan_write_back(&snap(&user), user.clone(), &user);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.unchanged, 2);
    assert_eq!(plan.stats.added + plan.stats.changed, 0);
}

#[test]
fn new_cookie_is_written() {
    let user = vec![cookie("sid", "u1", D)];
    let mut exported = user.clone();
    exported.push(cookie("ticket", "t1", "login.a.example"));
    let plan = plan_write_back(&snap(&user), exported, &user);
    assert_eq!(names(&plan), vec!["ticket@login.a.example=t1"]);
    assert_eq!(plan.stats.added, 1);
    assert_eq!(plan.stats.unchanged, 1);
    assert_eq!(plan.stats.host_only, 1);
}

#[test]
fn changed_value_or_attribute_is_written() {
    let user = vec![cookie("sid", "u1", D), cookie("pref", "p", D)];
    let mut longer = cookie("pref", "p", D);
    longer.expires = Some(1_950_000_000.0);
    let exported = vec![cookie("sid", "agent", D), longer];
    let plan = plan_write_back(&snap(&user), exported, &user);
    assert_eq!(
        names(&plan),
        vec!["pref@.a.example=p", "sid@.a.example=agent"]
    );
    assert_eq!(plan.stats.changed, 2);
    assert_eq!(plan.stats.domain, 2);
}

#[test]
fn small_expiry_drift_and_default_same_site_are_not_changes() {
    let user = vec![cookie("sid", "u1", D)];
    let mut drift = cookie("sid", "u1", D);
    drift.expires = Some(1_900_000_000.4);
    drift.same_site = None;
    let plan = plan_write_back(&snap(&user), vec![drift], &user);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.unchanged, 1);
}

#[test]
fn user_side_changed_since_snapshot_wins() {
    let at_import = vec![cookie("sid", "u1", D), cookie("k", "v", D)];
    // 用户在 agent 运行期间重新登录（sid 变了）、退出了另一个站点状态（k 被删）。
    let user_now = vec![cookie("sid", "u2", D)];
    let exported = vec![cookie("sid", "agent", D), cookie("k", "agent", D)];
    let plan = plan_write_back(&snap(&at_import), exported, &user_now);
    assert!(plan.write.is_empty(), "{:?}", names(&plan));
    assert_eq!(plan.stats.user_changed, 2);
}

#[test]
fn user_created_same_cookie_meanwhile_wins_over_new_agent_cookie() {
    let user_now = vec![cookie("ticket", "mine", D)];
    let exported = vec![cookie("ticket", "agent", D)];
    let plan = plan_write_back(&snap(&[]), exported, &user_now);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.user_changed, 1);
}

#[test]
fn user_already_has_agent_value_is_not_rewritten() {
    let at_import = vec![cookie("sid", "u1", D)];
    let user_now = vec![cookie("sid", "agent", D)];
    let exported = vec![cookie("sid", "agent", D)];
    let plan = plan_write_back(&snap(&at_import), exported, &user_now);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.unchanged, 1);
}

#[test]
fn agent_deleted_cookie_is_not_deleted_on_user_side() {
    let user = vec![cookie("sid", "u1", D), cookie("k", "v", D)];
    // agent 浏览器里 k 没了：计划里不会出现任何「删除」，k 也不会被写。
    let exported = vec![cookie("sid", "u1", D)];
    let plan = plan_write_back(&snap(&user), exported, &user);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.unchanged, 1);
    assert_eq!(plan.stats.user_changed, 0);
}

#[test]
fn partitioned_cookies_are_skipped() {
    let mut chips = cookie("p", "v", D);
    chips.partition_key = Some(serde_json::json!({"topLevelSite": "https://b.example"}));
    let plan = plan_write_back(&snap(&[]), vec![chips], &[]);
    assert!(plan.write.is_empty());
    assert_eq!(plan.stats.partitioned, 1);
}

#[test]
fn host_only_and_domain_cookies_are_distinct() {
    // 快照里只有 host-only 的 sid；agent 浏览器另外多出一条同名域 Cookie。
    let user = vec![cookie("sid", "u1", H)];
    let exported = vec![cookie("sid", "u1", H), cookie("sid", "d", D)];
    let plan = plan_write_back(&snap(&user), exported, &user);
    assert_eq!(names(&plan), vec!["sid@.a.example=d"]);
    assert_eq!(plan.stats.added, 1);
    assert_eq!(plan.stats.unchanged, 1);
    assert_eq!(plan.stats.domain, 1);
    assert_eq!(plan.stats.host_domain_twins, 1);

    // 反过来：快照只有域 Cookie，同名 host-only Cookie 是另一条（新增），不算改了域 Cookie。
    let user = vec![cookie("sid", "u1", D)];
    let exported = vec![cookie("sid", "u1", D), cookie("sid", "h", H)];
    let plan = plan_write_back(&snap(&user), exported, &user);
    assert_eq!(names(&plan), vec!["sid@a.example=h"]);
    assert_eq!(plan.stats.host_only, 1);
}

#[test]
fn key_normalizes_domain_case_and_path() {
    let mut a = cookie("sid", "v", ".A.Example");
    a.path = String::new();
    let expected = ("sid".to_string(), D.to_string(), "/".to_string());
    assert_eq!(key_of(&a), expected);
    assert!(is_host_only(&cookie("sid", "v", H)));
    assert!(!is_host_only(&a));
}

#[test]
fn no_snapshot_until_a_successful_read_is_recorded() {
    let thread = "snapshot-none-thread";
    assert!(get(thread).is_none());
    let unavailable = CookieSource::Unavailable {
        code: "X",
        note: "n",
    };
    record(thread, &unavailable, &[cookie("sid", "v", D)]);
    assert!(get(thread).is_none(), "来源不可用不建快照");
    record(thread, &profile("default"), &[]);
    assert!(get(thread).expect("读到 0 条也建空快照").cookies.is_empty());
}

#[test]
fn same_profile_merges_and_other_profile_replaces() {
    let thread = "snapshot-merge-thread";
    let work = PathBuf::from("root").join("browser_identities");
    let tab = CookieSource::Tab {
        label: "browser-tab-1".into(),
        profile: Some(work.join("work")),
    };
    record(thread, &tab, &[cookie("a", "1", D)]);
    // 同一身份经 Profile 目录读：合并，旧键保留、同键以这次为准。
    let second = [cookie("a", "2", D), cookie("b", "1", ".b.example")];
    record(thread, &profile("work"), &second);
    let merged = get(thread).unwrap();
    assert_eq!(merged.cookies.len(), 2);
    let a = &merged.cookies[&key_of(&cookie("a", "", D))];
    assert_eq!(a.value, "2");

    record(thread, &profile("other"), &[cookie("c", "1", ".c.example")]);
    let replaced = get(thread).unwrap();
    assert_eq!(replaced.cookies.len(), 1);
    assert_eq!(profile_name(&replaced.source), "other");
}

#[test]
fn written_cookies_become_the_new_baseline() {
    let thread = "snapshot-written-thread";
    record(thread, &profile("default"), &[cookie("sid", "u1", D)]);
    note_written(thread, &[cookie("sid", "agent", D)]);
    let snap = get(thread).unwrap();
    let user_now = vec![cookie("sid", "agent", D)];
    // agent 之后再改一次：用户侧等于上次写回的值，照常写。
    let exported = vec![cookie("sid", "again", D)];
    let plan = plan_write_back(&snap.cookies, exported, &user_now);
    assert_eq!(names(&plan), vec!["sid@.a.example=again"]);
}
