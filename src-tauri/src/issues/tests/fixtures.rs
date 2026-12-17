use crate::issues::codes::IssueResult;
use crate::issues::gate::{self, GateOutcome};
use crate::issues::lifecycle;
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueCreateInput, IssueRecord, ReviewerKind};
use crate::issues::store;
use crate::issues::tier::Tier;
use rusqlite::Connection;

pub const NOW: i64 = 1_000_000_000;
pub const AGENT: &str = "thread-agent";
pub const REVIEWER: &str = "thread-reviewer";

pub fn db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = store::open(dir.path()).unwrap();
    (dir, conn)
}

pub fn input() -> IssueCreateInput {
    IssueCreateInput {
        title: "修登录".into(),
        description: "登录页报错".into(),
        acceptance: "能登录".into(),
        priority: 1,
        due_at: None,
        assignee_kind: AssigneeKind::Agent,
        assignee_thread_id: Some(AGENT.into()),
        workspace_uuid: None,
        reviewer_kind: None,
        reviewer_thread_id: None,
        max_tier: None,
        merge_on_accept: false,
        links: Vec::new(),
        source: None,
        issue_type: None,
        sync_routes: Vec::new(),
        model_key: None,
    }
}

pub fn create_with(conn: &mut Connection, edit: impl FnOnce(&mut IssueCreateInput)) -> IssueRecord {
    let mut value = input();
    edit(&mut value);
    lifecycle::create(conn, &value, &Policy::current(), NOW).unwrap()
}

pub fn create(conn: &mut Connection) -> IssueRecord {
    create_with(conn, |_| {})
}

pub fn agent_review(edit: &mut IssueCreateInput) {
    edit.reviewer_kind = Some(ReviewerKind::Agent);
    edit.reviewer_thread_id = Some(REVIEWER.into());
}

pub fn tier(edit: &mut IssueCreateInput, tier: Tier) {
    edit.max_tier = Some(tier);
}

pub fn mine() -> Vec<String> {
    vec![AGENT.to_owned()]
}

/// [`gate::check_with`] 不带已有放行、只取结果。
pub fn gate_check(
    conn: &Connection,
    chain: &[String],
    tier: Tier,
    detail: &str,
    policy: &Policy,
    now: i64,
) -> IssueResult<GateOutcome> {
    Ok(gate::check_with(conn, chain, tier, detail, policy, &[], now)?.0)
}

/// 测试用父对话查找：`0` 是 子 → 父；不在表里的会话按「已知、没有父对话」处理，
/// 除非列在 `unknown` 里；`fail` 为真时模拟 `user.db` 查询失败。
#[derive(Default)]
pub struct Parents(
    pub std::collections::HashMap<String, String>,
    pub Vec<String>,
    pub bool,
);

impl crate::issues::owner::ParentLookup for Parents {
    fn hop(
        &self,
        thread: &str,
    ) -> Result<crate::issues::owner::Hop, crate::issues::owner::LookupFailed> {
        use crate::issues::owner::{Hop, LookupFailed};
        if self.2 {
            return Err(LookupFailed);
        }
        if self.1.iter().any(|t| t == thread) {
            return Ok(Hop::Unknown);
        }
        Ok(match self.0.get(thread) {
            Some(parent) => Hop::Parent(parent.clone()),
            None => Hop::Root,
        })
    }
}

pub fn parents(pairs: &[(&str, &str)]) -> Parents {
    Parents(
        pairs
            .iter()
            .map(|(child, parent)| ((*child).to_owned(), (*parent).to_owned()))
            .collect(),
        Vec::new(),
        false,
    )
}
