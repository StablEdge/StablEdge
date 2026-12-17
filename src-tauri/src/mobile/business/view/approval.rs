//! 手机审批卡的详情（`MobileNeed.approval`，src/features/mobile-companion/bridgeApproval.ts L80
//! `approvalDetail`）：把 tool_permission 段的 metadata 按类别压成手机能直接显示的紧凑字段。
//! 分类拼装在 approval_parts.rs / approval_knowledge.rs / approval_ability.rs，裁剪与差异在
//! approval_kit.rs；固定词句按宿主语言取文案（chat 走 [`Texts::chat`]，工具显示名走 common）。

use serde_json::{json, Map, Value};

use super::approval_kit::{
    Card, Part, LIMIT_ACTION, LIMIT_EXTERNAL_ISSUE, LIMIT_RISK_CODES, LIMIT_RISK_CODE_CHARS,
    LIMIT_RISK_REASON, LIMIT_SUBAGENT, RISK_HIGH,
};
use super::approval_parts::approval_part;
use super::budget::{js_trim, str_of};
use super::tool_label::TOOL_LABEL_KEY_PREFIX;
use super::tool_title::tool_label_id;
use super::Texts;

const SCOPE_SINGLE_CALL: &str = "single_call";
const SCOPE_STANDARD: &str = "standard";
const LEVEL_HIGH: &str = "high";
const LEVEL_NORMAL: &str = "normal";

/// bridgeApproval.ts L42 `toolLabelText`：工具显示名（common 的 `toolName.<id>`），查不到为空串。
fn tool_label_text(name: &str, action: &str, texts: Texts) -> String {
    let Some(id) = tool_label_id(name, action) else {
        return String::new();
    };
    let key = format!("{TOOL_LABEL_KEY_PREFIX}{id}");
    let label = texts.common(&key).filter(|label| !label.contains(&key));
    label.unwrap_or_default()
}

/// bridgeApproval.ts L59 `actionOf`：`action_name` ‖ 专用卡标题 ‖ 工具显示名（含 action）‖ 工具名。
fn action_of(tool: &str, input: &Map<String, Value>, own: &str, texts: Texts) -> String {
    let named = js_trim(str_of(input.get("action_name")));
    if !named.is_empty() {
        return named.to_owned();
    }
    if !own.is_empty() {
        return own.to_owned();
    }
    let label = tool_label_text(tool, str_of(input.get("action")), texts);
    if label.is_empty() {
        tool.to_owned()
    } else {
        label
    }
}

/// bridgeApproval.ts L65 `riskOf`：载荷自带的风险码，加 streamTool 存下的 `riskLevel` / `riskReason`。
fn risk_of(part: &Part, metadata: &Map<String, Value>, card: &mut Card) -> Option<Value> {
    let mut unique: Vec<String> = Vec::new();
    for code in &part.codes {
        if !unique.contains(code) {
            unique.push(code.clone());
        }
    }
    let codes: Vec<String> = card
        .list(&unique, LIMIT_RISK_CODES)
        .iter()
        .map(|code| card.line(code, LIMIT_RISK_CODE_CHARS))
        .collect();
    let high = part.high || str_of(metadata.get("riskLevel")) == RISK_HIGH;
    let given = js_trim(str_of(metadata.get("riskReason")));
    let reason = if given.is_empty() {
        part.reason.as_str()
    } else {
        given
    };
    if codes.is_empty() && !high && reason.is_empty() {
        return None;
    }
    let level = if high { LEVEL_HIGH } else { LEVEL_NORMAL };
    let mut risk = json!({ "level": level, "codes": codes });
    if !reason.is_empty() {
        risk["reason"] = json!(card.text(reason, LIMIT_RISK_REASON));
    }
    Some(risk)
}

/// bridgeApproval.ts L80 `approvalDetail`：tool_permission 段的 metadata → 手机审批卡详情。
/// 键序：kind、action、target、items、detail、diff、risk、origin、scope、allow、truncated；
/// 有 items 时不带 detail / diff（安装类），控制单卡体积。
pub fn approval_detail(metadata: &Map<String, Value>, texts: Texts) -> Value {
    let mut card = Card::default();
    let tool = str_of(metadata.get("toolName"));
    let empty = Map::new();
    let input = metadata
        .get("toolInput")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let part = approval_part(metadata, tool, input, &mut card, texts);
    let subagent = js_trim(str_of(metadata.get("subagentLabel")));
    let mut origin = Map::new();
    if !subagent.is_empty() {
        origin.insert(
            "subagent".into(),
            json!(card.line(subagent, LIMIT_SUBAGENT)),
        );
    }
    if let Some(external) = &part.external {
        let issue = card.line(external, LIMIT_EXTERNAL_ISSUE);
        origin.insert("external_issue".into(), json!(issue));
    }
    let risk = risk_of(&part, metadata, &mut card);
    let single_call =
        part.single_call || str_of(metadata.get("approvalScope")) == SCOPE_SINGLE_CALL;
    let mut detail = Map::new();
    detail.insert("kind".into(), json!(part.kind));
    let action = action_of(tool, input, &part.title, texts);
    detail.insert("action".into(), json!(card.line(&action, LIMIT_ACTION)));
    if !part.target.is_empty() {
        detail.insert("target".into(), json!(part.target));
    }
    match part.items {
        Some(items) => {
            detail.insert("items".into(), Value::Array(items));
        }
        None => {
            if !part.detail.is_empty() {
                detail.insert("detail".into(), json!(part.detail));
            }
            if let Some(diff) = part.diff {
                detail.insert("diff".into(), diff);
            }
        }
    }
    if let Some(risk) = risk {
        detail.insert("risk".into(), risk);
    }
    if !origin.is_empty() {
        detail.insert("origin".into(), Value::Object(origin));
    }
    let scope = if single_call {
        SCOPE_SINGLE_CALL
    } else {
        SCOPE_STANDARD
    };
    detail.insert("scope".into(), json!(scope));
    detail.insert("allow".into(), json!(!part.deny_only));
    if card.truncated {
        detail.insert("truncated".into(), json!(true));
    }
    Value::Object(detail)
}
