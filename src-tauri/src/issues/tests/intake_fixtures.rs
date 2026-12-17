//! 外部准入测试的公共构造：触发、设置、研判结论、假研判后端、内存凭据。

use super::fixtures::NOW;
use crate::issues::intake::constants::RULES;
use crate::issues::intake::credentials::IntakeSecrets;
use crate::issues::intake::flow::{submit_trigger, IntakeContext};
use crate::issues::intake::judge::{JudgeRequest, RawJudgement, RawVerdict};
use crate::issues::intake::judge_client::{JudgeBackend, JudgeError};
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::types::IntakeOutcome;
use crate::issues::intake::types::{ExternalTrigger, IntakeMode, IntakeSource, IntakeStrength};
use crate::issues::mandate::Policy;
#[cfg(not(feature = "me"))]
use crate::issues::sync::credentials::MemorySyncSecrets;
use futures_util::future::BoxFuture;
use rusqlite::Connection;
#[cfg(not(feature = "me"))]
use std::sync::Arc;
use std::sync::Mutex;

pub const ALICE: &str = "alice";
pub const ME: &str = "me-login";
pub const BODY: &str = "@me-login 请帮忙修一下登录页的报错，复现步骤见下。";
pub const QUOTE: &str = "请帮忙修一下登录页的报错";
pub const USER_HASH: &str = "u_hash";

pub fn trigger(strength: IntakeStrength) -> ExternalTrigger {
    ExternalTrigger {
        source: IntakeSource::Github,
        link: "https://github.com/acme/app/issues/7#issuecomment-1".into(),
        external_thread_id: "github:acme/app#7".into(),
        comment_id: "1".into(),
        updated_at: NOW,
        actor: ALICE.into(),
        actor_is_bot: false,
        mentioned_or_dm: true,
        text: BODY.into(),
        strength_hint: strength,
        title: "登录页报错".into(),
        reply_to: Some("acme/app#7".into()),
        trigger_ref: None,
        actor_display: None,
        actor_id: None,
        note: None,
    }
}

pub fn settings_with(mode: IntakeMode) -> IntakeSettings {
    let mut s = IntakeSettings {
        mode,
        allowlist: vec![format!("github:{ALICE}")],
        ..IntakeSettings::default()
    };
    s.github.enabled = true;
    s.github.login = ME.into();
    s.github.repos = vec!["acme/app".into()];
    s
}

pub fn save(conn: &Connection, settings: &IntakeSettings) {
    settings::save(conn, settings, NOW).unwrap();
}

pub fn submit(conn: &mut Connection, team: bool, t: ExternalTrigger) -> IntakeOutcome {
    let policy = Policy::current();
    let mut ctx = IntakeContext {
        conn,
        team_edition: team,
        policy: &policy,
        now: NOW,
    };
    submit_trigger(&mut ctx, t).unwrap()
}

pub fn queued_id(outcome: IntakeOutcome) -> String {
    match outcome {
        IntakeOutcome::Queued { intake_id } => intake_id,
        other => panic!("期望入列，实际 {other:?}"),
    }
}

/// 每条规则都通过、都带原文证据的「建议接入」。
pub fn accept_all() -> RawJudgement {
    RawJudgement {
        verdicts: RULES
            .iter()
            .map(|(id, _)| RawVerdict {
                rule: (*id).to_owned(),
                pass: true,
                evidence: vec![QUOTE.to_owned()],
            })
            .collect(),
        suggestion: "accept".into(),
        suggested_title: Some("修登录页报错".into()),
        suggested_scope: Some("只改登录页".into()),
        suggested_type: Some("code".into()),
    }
}

/// 内存凭据（团队版带一个空的任务同步保险箱；Me 档没有保险箱）。
pub fn memory_secrets() -> IntakeSecrets {
    IntakeSecrets {
        user_hash: USER_HASH.into(),
        #[cfg(not(feature = "me"))]
        secrets: Arc::new(MemorySyncSecrets::default()),
    }
}

/// 假研判后端：总是回同一个结论，并记下收到的请求。
pub struct FakeJudge {
    pub reply: Result<RawJudgement, JudgeError>,
    pub seen: Mutex<Vec<JudgeRequest>>,
}

impl FakeJudge {
    pub fn new(reply: Result<RawJudgement, JudgeError>) -> Self {
        Self {
            reply,
            seen: Mutex::new(Vec::new()),
        }
    }
}

impl JudgeBackend for FakeJudge {
    fn judge(&self, request: JudgeRequest) -> BoxFuture<'_, Result<RawJudgement, JudgeError>> {
        self.seen.lock().unwrap().push(request);
        let reply = self.reply.clone();
        Box::pin(async move { reply })
    }
}
