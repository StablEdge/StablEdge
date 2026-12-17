//! 发给执行会话 / 验收会话的正文。结构化前缀由 `delivery::prefix` 在认领时加上，这里只拼正文。

use super::model::IssueRecord;
use super::tier::Tier;
use super::untrusted::{wrap_untrusted, UNTRUSTED_NOTE};

const LABEL_TITLE: &str = "标题：";
const LABEL_DESCRIPTION: &str = "描述：";
const LABEL_ACCEPTANCE: &str = "验收标准：";
const LABEL_TIER: &str = "授权上限：";
const LABEL_REASON: &str = "原因：";
const LABEL_ANSWER: &str = "本人的回答：";
const LABEL_SUMMARY: &str = "交付说明：";
const TOOL_HINT: &str =
    "进展、提问与交付请用 issue 工具上报；推送、开 PR、合并等越档动作会先经宿主校验授权。\
     授权上限是 commit 时只做到本地提交：要推送或开 PR，先用 issue 工具交付或提问，等本人确认。\
     派可写子代理做这个任务时给 subagent 传 issue_id，分支和提交会自动关联到任务。";
const REJECTED_HEAD: &str = "验收没有通过，请按下面的意见修改后重新交付。";

fn push_field(out: &mut Vec<String>, label: &str, value: &str) {
    if !value.is_empty() {
        out.push(format!("{label}{value}"));
    }
}

/// 外部来源先加一句说明（Q315）。
fn untrusted_head(out: &mut Vec<String>, external: bool) {
    if external {
        out.push(UNTRUSTED_NOTE.to_owned());
    }
}

/// 首次派发。`external`：任务来自外部（[`super::untrusted::source_external`]），正文包进不可信边界。
pub fn initial(issue: &IssueRecord, max_tier: Tier, external: bool) -> String {
    let mut out = Vec::new();
    untrusted_head(&mut out, external);
    push_field(
        &mut out,
        LABEL_TITLE,
        &wrap_untrusted(&issue.title, external),
    );
    push_field(
        &mut out,
        LABEL_DESCRIPTION,
        &wrap_untrusted(&issue.description, external),
    );
    push_field(
        &mut out,
        LABEL_ACCEPTANCE,
        &wrap_untrusted(&issue.acceptance, external),
    );
    push_field(&mut out, LABEL_TIER, max_tier.as_str());
    out.push(TOOL_HINT.to_owned());
    out.join("\n")
}

pub fn answer(text: &str) -> String {
    format!("{LABEL_ANSWER}{text}")
}

pub fn rejected(reason: &str) -> String {
    let mut out = vec![REJECTED_HEAD.to_owned()];
    push_field(&mut out, LABEL_REASON, reason);
    out.join("\n")
}

/// 请 Agent 验收者验收。`external` 同 [`initial`]；交付说明是执行 Agent 写的，不包。
pub fn review_request(issue: &IssueRecord, summary: &str, external: bool) -> String {
    let mut out = vec![super::constants::REVIEW_REQUEST_NOTE.to_owned()];
    untrusted_head(&mut out, external);
    push_field(
        &mut out,
        LABEL_TITLE,
        &wrap_untrusted(&issue.title, external),
    );
    push_field(
        &mut out,
        LABEL_ACCEPTANCE,
        &wrap_untrusted(&issue.acceptance, external),
    );
    push_field(&mut out, LABEL_SUMMARY, summary);
    out.join("\n")
}
