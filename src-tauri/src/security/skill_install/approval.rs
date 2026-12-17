//! 审批核验用的预览查询：只读预览会话，不消费令牌（令牌仍由 `commit` / `commit_many` 消费）。

use super::*;
use crate::security::approval_ticket::TicketBinding;

impl SkillInstallService {
    /// 预览存在、未过期且 `binding` 里的候选（及哈希）都在预览里时，返回宿主冻结的风险码。
    pub async fn preview_risk_codes_for(
        &self,
        preview_token: &str,
        binding: &TicketBinding,
    ) -> Option<Vec<String>> {
        let previews = self.previews.lock().await;
        let entry = previews.get(preview_token)?;
        if entry.expires_at < unix_now() {
            return None;
        }
        let has = |id: &str, hash: Option<&str>| {
            entry.candidates.iter().any(|candidate| {
                candidate.prepared.id == id
                    && hash.is_none_or(|value| value == candidate.prepared.candidate_hash)
            })
        };
        let matched = match binding {
            TicketBinding::Candidate { id, hash } => has(id, Some(hash)),
            TicketBinding::Batch { ids } => !ids.is_empty() && ids.iter().all(|id| has(id, None)),
        };
        matched.then(|| entry.host_risk_codes.clone())
    }

    /// 提交前取风险码；预览不存在时为空（随后 `commit` 自己报 `PreviewTokenInvalid`）。
    pub async fn preview_risk_codes(&self, preview_token: &str) -> Vec<String> {
        self.previews
            .lock()
            .await
            .get(preview_token)
            .map(|entry| entry.host_risk_codes.clone())
            .unwrap_or_default()
    }
}

/// 预览时由宿主冻结的风险码：各候选 staging 风险码的去重并集。
pub(super) fn frozen_risk_codes(candidates: &[ValidatedCandidate]) -> Vec<String> {
    let mut codes: Vec<String> = candidates
        .iter()
        .flat_map(|candidate| {
            candidate
                .prepared
                .risks
                .iter()
                .map(|risk| risk.code.clone())
        })
        .collect();
    codes.sort();
    codes.dedup();
    codes
}
