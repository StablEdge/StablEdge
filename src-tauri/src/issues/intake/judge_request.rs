//! 发给 sidecar（`/api/v1/agent/issue-intake/judge`）的研判请求。字段与
//! `python/app/api/agent/issue_intake_contracts.py` 的 `IntakeJudgeRequest` 逐字一致。

use super::constants::RULES;
use super::constants::TEXT_SECTION_SEPARATOR;
use super::public_types::ActorTrust;
use super::store::IntakeRow;
use serde::Serialize;

/// 线上字段名（Python `IntakeJudgeRequest.model_key`）。
#[cfg(test)]
const MODEL_KEY_FIELD: &str = "model_key";

/// 发给 sidecar 的一条规则。
#[derive(Debug, Clone, Serialize)]
pub struct JudgeRule {
    pub id: String,
    pub question: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct JudgeRequest {
    pub rules: Vec<JudgeRule>,
    pub source: String,
    pub actor: String,
    pub title: String,
    pub text: String,
    /// 发起人可信度（Q308）：`member` / `external`。external 时 sidecar 在系统提示里加一句低可信度说明。
    pub actor_trust: ActorTrust,
    /// 本人选的研判模型；不带表示跟随 Agent。sidecar 解析不到时回落到后台模型。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
}

impl JudgeRequest {
    pub fn with_model(mut self, model_key: Option<String>) -> Self {
        self.model_key = model_key;
        self
    }
}

pub fn request_for(row: &IntakeRow) -> JudgeRequest {
    JudgeRequest {
        rules: RULES
            .iter()
            .map(|(id, question)| JudgeRule {
                id: (*id).to_owned(),
                question: (*question).to_owned(),
            })
            .collect(),
        source: row.item.source.as_str().to_owned(),
        actor: row.item.actor.clone(),
        title: row.item.title.clone(),
        text: judge_text(row),
        actor_trust: row.item.actor_trust,
        model_key: None,
    }
}

/// 附言常是「帮我看下这个」这类关键意图：界面分开显示，研判仍接在正文后面一起看。
/// 校验证据摘录时也用这份文本，否则摘自附言的证据会被当成编造。
pub fn judge_text(row: &IntakeRow) -> String {
    let text = row.item.text.trim();
    match row
        .item
        .note
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
    {
        Some(note) if text.is_empty() => note.to_owned(),
        Some(note) => format!("{text}{TEXT_SECTION_SEPARATOR}{note}"),
        None => row.item.text.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::{ActorTrust, JudgeRequest, MODEL_KEY_FIELD};

    fn bare() -> JudgeRequest {
        JudgeRequest {
            rules: Vec::new(),
            source: String::new(),
            actor: String::new(),
            title: String::new(),
            text: String::new(),
            actor_trust: ActorTrust::Member,
            model_key: None,
        }
    }

    #[test]
    fn actor_trust_is_on_the_wire() {
        let json = serde_json::to_value(bare()).unwrap();
        assert_eq!(json["actor_trust"], "member");
        let external = JudgeRequest {
            actor_trust: ActorTrust::External,
            ..bare()
        };
        assert_eq!(
            serde_json::to_value(external).unwrap()["actor_trust"],
            "external"
        );
    }

    #[test]
    fn follow_agent_omits_model_key_on_the_wire() {
        let json = serde_json::to_value(bare()).unwrap();
        assert!(json.get(MODEL_KEY_FIELD).is_none());
        let picked = serde_json::to_value(bare().with_model(Some("m1".to_owned()))).unwrap();
        assert_eq!(picked[MODEL_KEY_FIELD], "m1");
    }
}
