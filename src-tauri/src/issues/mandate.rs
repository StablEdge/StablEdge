//! 不可变授权记录。
//!
//! 一条授权只有三种变更：创建、本人停止时撤回、重校失败时吊销。后两种不改原记录，
//! 而是往 `issue_mandate_revocation` 追加一行；两张表都由触发器挡住 UPDATE / DELETE。
//!
//! 授权只能由本人经宿主命令创建：Agent 工具、peer 消息与外部文本都没有创建或扩大授权的入口
//! （`/secure/issue` 的动作里没有授权相关的一项）。

use super::codes::{IssueError, IssueResult, ISSUE_TIER_NOT_GRANTABLE};
use super::constants::POLICY_RULE_VERSION;
use super::store::{new_id, parse_enum};
use super::tier::{self, Tier};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ACTOR_SELF: &str = "self";
const ACTOR_SOURCE_PREFIX: &str = "source:";
const ACTOR_CLI_PREFIX: &str = "cli:";
pub const STRENGTH_EXPLICIT: &str = "explicit";
pub const STRENGTH_INFERRED: &str = "inferred";
pub const REVOKE_STOPPED: &str = "stopped";
pub const REVOKE_REVALIDATION: &str = "revalidation_failed";
/// 旧版本给外部交接任务补签的长期越档授权，改为一次性放行后撤回（Q196，见 `one_shot_legacy`）。
pub const REVOKE_ONE_SHOT_MIGRATION: &str = "one_shot_migration";

/// 发起人。没有 peer 一项：别的对话发来的消息不能成为授权来源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    SelfUser,
    /// 外部来源里的某个人（41-3 接入）。
    SourcePerson(String),
    /// 本机 CLI 客户端。
    Cli(String),
}

/// 来源默认表的键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    SelfUser,
    SourcePerson,
    Cli,
}

impl Actor {
    pub fn kind(&self) -> ActorKind {
        match self {
            Actor::SelfUser => ActorKind::SelfUser,
            Actor::SourcePerson(_) => ActorKind::SourcePerson,
            Actor::Cli(_) => ActorKind::Cli,
        }
    }

    pub fn encode(&self) -> String {
        match self {
            Actor::SelfUser => ACTOR_SELF.to_owned(),
            Actor::SourcePerson(who) => format!("{ACTOR_SOURCE_PREFIX}{who}"),
            Actor::Cli(client) => format!("{ACTOR_CLI_PREFIX}{client}"),
        }
    }

    pub fn decode(raw: &str) -> Option<Self> {
        if raw == ACTOR_SELF {
            return Some(Actor::SelfUser);
        }
        if let Some(who) = raw.strip_prefix(ACTOR_SOURCE_PREFIX) {
            return Some(Actor::SourcePerson(who.to_owned()));
        }
        raw.strip_prefix(ACTOR_CLI_PREFIX)
            .map(|client| Actor::Cli(client.to_owned()))
    }
}

/// 授权策略：规则版本 + 可授予档位表 + 各来源默认上限。当前策略取常量默认值，
/// 测试注入不同策略来模拟策略变化。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Policy {
    pub rule_version: u32,
    pub grantable: Vec<Tier>,
    pub source_caps: Vec<(ActorKind, Tier)>,
}

impl Policy {
    pub fn current() -> Self {
        Self {
            rule_version: POLICY_RULE_VERSION,
            grantable: Tier::ALL.into_iter().filter(|t| t.grantable()).collect(),
            source_caps: vec![
                (ActorKind::SelfUser, Tier::ExternalMessage),
                (ActorKind::SourcePerson, Tier::Commit),
                (ActorKind::Cli, Tier::LocalEdit),
            ],
        }
    }

    /// sha256(规则版本 + 档位表 + 来源默认表)，十六进制。
    pub fn version(&self) -> String {
        let encoded = serde_json::to_vec(self).unwrap_or_default();
        format!("{:x}", Sha256::digest(encoded))
    }

    /// 这个来源最多能拿到的档位；表里没有的来源只能只读。
    pub fn cap_for(&self, kind: ActorKind) -> Tier {
        self.source_caps
            .iter()
            .find(|(k, _)| *k == kind)
            .map_or(Tier::ReadOnly, |(_, cap)| *cap)
    }

    pub fn allows(&self, tier: Tier) -> bool {
        tier.grantable() && self.grantable.contains(&tier)
    }
}

/// 准入依据：走的哪条准入路径、匹配的规则、谁发起的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Basis {
    pub path: String,
    pub rule: String,
    pub initiator: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub actor: Actor,
    pub explicit: bool,
    pub max_tier: Tier,
    pub basis: Basis,
    pub scope_note: String,
}

/// 读出来的授权；`revoked` 由撤回表推出。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mandate {
    pub id: String,
    pub issue_id: String,
    pub actor: Actor,
    pub explicit: bool,
    pub max_tier: Tier,
    pub policy_version: String,
    pub scope_note: String,
    pub revoked: bool,
    pub created_at: i64,
}

/// 创建授权。档位必须可授予，且不超过当前策略给这个来源的上限。
pub fn grant(
    conn: &Connection,
    issue_id: &str,
    grant: &Grant,
    policy: &Policy,
    now: i64,
) -> IssueResult<Mandate> {
    if !policy.allows(grant.max_tier) || grant.max_tier > policy.cap_for(grant.actor.kind()) {
        return Err(IssueError::new(
            ISSUE_TIER_NOT_GRANTABLE,
            format!("档位 {} 不能授予这个来源", grant.max_tier.as_str()),
        ));
    }
    let id = new_id();
    let basis = serde_json::to_string(&grant.basis).unwrap_or_default();
    let strength = if grant.explicit {
        STRENGTH_EXPLICIT
    } else {
        STRENGTH_INFERRED
    };
    conn.execute(
        "INSERT INTO issue_mandate (id, issue_id, actor, strength, max_tier, policy_version,
             basis_json, scope_note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            id,
            issue_id,
            grant.actor.encode(),
            strength,
            grant.max_tier.as_str(),
            policy.version(),
            basis,
            grant.scope_note,
            now
        ],
    )?;
    super::audit::record(
        conn,
        &super::audit::Entry {
            issue_id,
            kind: super::audit::KIND_MANDATE_CREATED,
            mandate_id: Some(&id),
            tier: Some(grant.max_tier),
            allowed: true,
            reason: strength,
            detail: &grant.scope_note,
        },
        now,
    )?;
    latest(conn, issue_id)?.ok_or_else(|| IssueError::from(rusqlite::Error::QueryReturnedNoRows))
}

const SELECT_MANDATE: &str = "SELECT m.id, m.issue_id, m.actor, m.strength, m.max_tier,
        m.policy_version, m.scope_note, m.created_at,
        EXISTS(SELECT 1 FROM issue_mandate_revocation r WHERE r.mandate_id = m.id)
     FROM issue_mandate m";

fn map_mandate(row: &rusqlite::Row<'_>) -> rusqlite::Result<Mandate> {
    let actor: String = row.get(2)?;
    Ok(Mandate {
        id: row.get(0)?,
        issue_id: row.get(1)?,
        actor: parse_enum(&actor, 2, Actor::decode)?,
        explicit: row.get::<_, String>(3)? == STRENGTH_EXPLICIT,
        max_tier: tier::parse_column(&row.get::<_, String>(4)?, 4)?,
        policy_version: row.get(5)?,
        scope_note: row.get(6)?,
        created_at: row.get(7)?,
        revoked: row.get(8)?,
    })
}

/// 任务最近一条授权（含是否已撤回）。
pub fn latest(conn: &Connection, issue_id: &str) -> IssueResult<Option<Mandate>> {
    let sql = format!(
        "{SELECT_MANDATE} WHERE m.issue_id = ?1 ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1"
    );
    Ok(conn.query_row(&sql, [issue_id], map_mandate).optional()?)
}

/// 按 id 读一条授权（含是否已撤回）。
pub fn by_id(conn: &Connection, id: &str) -> IssueResult<Option<Mandate>> {
    let sql = format!("{SELECT_MANDATE} WHERE m.id = ?1");
    Ok(conn.query_row(&sql, [id], map_mandate).optional()?)
}

/// 任务的原始发起人：第一条授权的 actor（授权只追加，这一条不会变）。越档批准追加的本人授权
/// 不改变它（Q175-D5）。没有授权时为 `None`。
pub fn initiator(conn: &Connection, issue_id: &str) -> IssueResult<Option<Actor>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT actor FROM issue_mandate WHERE issue_id = ?1
             ORDER BY created_at, rowid LIMIT 1",
            [issue_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.as_deref().and_then(Actor::decode))
}

/// 撤回（本人停止）或吊销（重校失败）。已撤回的不重复记。
pub fn revoke(
    conn: &Connection,
    mandate: &Mandate,
    kind: &str,
    reason: &str,
    now: i64,
) -> IssueResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO issue_mandate_revocation (mandate_id, kind, reason, at)
         VALUES (?1, ?2, ?3, ?4)",
        params![mandate.id, kind, reason, now],
    )?;
    super::audit::record(
        conn,
        &super::audit::Entry {
            issue_id: &mandate.issue_id,
            kind: super::audit::KIND_MANDATE_REVOKED,
            mandate_id: Some(&mandate.id),
            tier: Some(mandate.max_tier),
            allowed: true,
            reason: kind,
            detail: reason,
        },
        now,
    )
}
