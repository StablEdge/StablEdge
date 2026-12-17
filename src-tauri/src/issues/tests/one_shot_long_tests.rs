//! Q196：动作原文超长（gate 截断过、带截断标记）时不发放、不认一次性放行；正好到上限的照常放行。
//! 另含 `Pass` / `ExecPass` 的单元测试与「两个连接同时消费同一次放行」的并发测试。

use super::fixtures::{db, gate_check, mine, parents, NOW};
use super::one_shot_tests::{approve, handoff_with};
use crate::issues::audit;
use crate::issues::external_gate::{detail, ExternalChannel};
use crate::issues::gate::{self, DETAIL_MAX_CHARS};
use crate::issues::mandate::{self, Policy};
use crate::issues::model::IssueStatus;
use crate::issues::one_shot::{fingerprint, is_truncated, ExecPass, Pass};
use crate::issues::one_shot_shell::guard_command_with;
use crate::issues::tier::Tier;
use crate::issues::{rows, store};
use rusqlite::Connection;
use std::path::Path;

const PUSH: &str = "git push origin main";
const PUSH_HEAD: &str = "git push origin ";
const AGENT: &str = super::fixtures::AGENT;

/// 正好 `len` 个字符的推送命令。
fn push_of_len(len: usize, fill: char) -> String {
    let tail: String = std::iter::repeat_n(fill, len - PUSH_HEAD.len()).collect();
    format!("{PUSH_HEAD}{tail}")
}

fn run(root: &Path, command: &str) -> Result<ExecPass, String> {
    guard_command_with(root, AGENT, command, &Policy::current(), &parents(&[]))
}

fn blocked(conn: &Connection, tier: Tier, detail: &str) -> bool {
    gate_check(conn, &mine(), tier, detail, &Policy::current(), NOW)
        .unwrap()
        .is_err()
}

fn count(conn: &Connection, issue_id: &str, kind: &str) -> i64 {
    audit::count(conn, issue_id, kind).unwrap()
}

fn pass(tier: Tier, command: &str) -> Pass {
    Pass {
        issue_id: "i".into(),
        pass_id: "p".into(),
        tier,
        fingerprint: fingerprint(command),
    }
}

#[test]
fn pass_covers_needs_same_issue_fingerprint_and_not_higher_tier() {
    let p = pass(Tier::PushPr, PUSH);
    let fp = p.fingerprint.clone();
    assert!(p.covers("i", Tier::Commit, &fp));
    assert!(p.covers("i", Tier::PushPr, &fp));
    assert!(!p.covers("i", Tier::Merge, &fp));
    assert!(!p.covers("j", Tier::Commit, &fp));
    assert!(!p.covers("i", Tier::Commit, "other"));
}

#[test]
fn exec_pass_only_covers_push_for_same_command() {
    assert!(ExecPass::new("git  push origin main", vec![pass(Tier::PushPr, PUSH)]).covers_push());
    assert!(ExecPass::new(PUSH, vec![pass(Tier::Merge, PUSH)]).covers_push());
    assert!(!ExecPass::new("git push origin dev", vec![pass(Tier::PushPr, PUSH)]).covers_push());
    assert!(!ExecPass::new(PUSH, vec![pass(Tier::Commit, PUSH)]).covers_push());
    assert!(!ExecPass::default().covers_push());
}

/// 两条命令前 400 个字符相同、后面不同：即使手里有一条按某个指纹造的放行，超长命令也拿不到放行。
#[test]
fn exec_pass_refuses_long_commands_sharing_a_prefix() {
    let first = push_of_len(DETAIL_MAX_CHARS + 1, 'a');
    let second = format!("{}b", &first[..first.len() - 1]);
    assert_eq!(&first[..DETAIL_MAX_CHARS], &second[..DETAIL_MAX_CHARS]);
    for command in [&first, &second] {
        let held = vec![pass(Tier::PushPr, command)];
        assert!(!ExecPass::new(command, held).covers_push(), "{command}");
    }
}

/// 外部交接任务：前 400 字相同的两条超长推送，批准第一条后两条都仍被拦，批准只记一条审计。
#[test]
fn long_commands_with_same_prefix_are_never_passed() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    let first = push_of_len(DETAIL_MAX_CHARS + 20, 'a');
    let second = format!("{}{}", &first[..DETAIL_MAX_CHARS], "z".repeat(20));
    assert!(run(dir.path(), &first).is_err());
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    let stored = record.escalation_detail.unwrap();
    assert!(is_truncated(&stored), "截断时打标记");
    assert_eq!(stored.chars().count(), DETAIL_MAX_CHARS);
    let before = mandate::latest(&conn, &issue_id).unwrap();

    approve(&mut conn, &issue_id);
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_REFUSED), 1);
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED), 0);
    assert_eq!(
        mandate::latest(&conn, &issue_id).unwrap(),
        before,
        "不补签授权"
    );

    assert!(run(dir.path(), &second).is_err(), "后半段不同的命令不放行");
    approve(&mut conn, &issue_id);
    assert!(run(dir.path(), &first).is_err(), "批准后下一次执行仍被拦");
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.status, IssueStatus::AwaitingReview);
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED), 0);
}

/// 边界：原文正好 400 字，批准后放行一次，执行层拿到的放行覆盖推送。
#[test]
fn command_of_exactly_the_limit_is_passed_once() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    let command = push_of_len(DETAIL_MAX_CHARS, 'a');
    assert!(run(dir.path(), &command).is_err());
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert!(!is_truncated(&record.escalation_detail.unwrap()));
    approve(&mut conn, &issue_id);
    let pass = run(dir.path(), &command).expect("正好到上限的照常放行一次");
    assert!(pass.covers_push());
    assert!(run(dir.path(), &command).is_err(), "第二次重新拦下");
}

/// 边界：原文 401 字（截成 400 字并打标记），批准后不放行，下一次仍被拦。
#[test]
fn command_one_over_the_limit_is_not_passed() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    let command = push_of_len(DETAIL_MAX_CHARS + 1, 'a');
    assert!(run(dir.path(), &command).is_err());
    approve(&mut conn, &issue_id);
    assert!(run(dir.path(), &command).is_err(), "批准后仍被拦");
    assert!(!ExecPass::new(&command, vec![pass(Tier::PushPr, &command)]).covers_push());
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED), 0);
}

/// 渠道 `<渠道>: <目标>` 与 `sandbox merge: <目标>` 的超长 detail 走同一个标记，同样不放行；
/// 短的照常放行一次（对照）。
#[test]
fn long_channel_and_merge_details_are_not_passed() {
    let (_dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    let long_target = "t".repeat(DETAIL_MAX_CHARS);
    let cases = [
        (
            Tier::ExternalMessage,
            detail(ExternalChannel::McpCall, &long_target),
        ),
        (Tier::Merge, format!("sandbox merge: {long_target}")),
    ];
    for (tier, raw) in cases {
        assert!(blocked(&conn, tier, &raw), "{tier:?}");
        let stored = rows::get(&conn, &issue_id, NOW)
            .unwrap()
            .record
            .escalation_detail;
        assert!(is_truncated(&stored.unwrap()), "{tier:?}");
        approve(&mut conn, &issue_id);
        assert!(blocked(&conn, tier, &raw), "批准后仍被拦：{tier:?}");
    }
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED), 0);

    let short = detail(ExternalChannel::McpCall, "tool");
    assert!(blocked(&conn, Tier::ExternalMessage, &short));
    approve(&mut conn, &issue_id);
    assert!(
        !blocked(&conn, Tier::ExternalMessage, &short),
        "短的照常放行"
    );
}

/// 两个连接同时消费同一次放行：gate 事务是 IMMEDIATE，只能成功一次。
#[test]
fn concurrent_consumers_get_the_pass_only_once() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    assert!(run(dir.path(), PUSH).is_err());
    approve(&mut conn, &issue_id);
    drop(conn);

    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers: Vec<_> = (0..2)
        .map(|_| {
            let root = dir.path().to_path_buf();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                let lookup = parents(&[]);
                let policy = Policy::current();
                gate::guard_with(&root, AGENT, Tier::PushPr, PUSH, &policy, &lookup).is_ok()
            })
        })
        .collect();
    let passed = workers
        .into_iter()
        .map(|w| w.join().unwrap())
        .filter(|ok| *ok)
        .count();
    assert_eq!(passed, 1, "只有一个连接拿到放行");
    let conn = store::open(dir.path()).unwrap();
    assert_eq!(count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED), 1);
}
