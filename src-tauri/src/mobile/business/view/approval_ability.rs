//! 手机审批卡里能力类卡片的拼装（src/features/mobile-companion/bridgeApprovalAbilityParts.ts）：
//! MCP 工具调用（L38 `mcpPart`）、MCP / CLI 安装（L61 `abilityInstallPart`）、Skill 安装
//! （L115 `skillInstallPart`）。载荷解析照抄 mcpApprovalPayload.ts、installApprovalPayload.ts、chatCards/sessionOrigin.ts，可见化见 [`super::visible_text`]。

use serde_json::{json, Map, Value};

use super::approval_kit::{
    compact_input, quote_arg, strings, Card, Part, KEY_EXTERNAL_UNKNOWN, KEY_FILE_COUNT,
    LIMIT_ITEMS, LIMIT_ITEM_CMD, LIMIT_ITEM_ENV, LIMIT_ITEM_ENV_CHARS, LIMIT_ITEM_NAME,
    LIMIT_TARGET, RISK_HIGH,
};
use super::budget::{js_number_text, js_trim, str_of};
use super::phone_text::{bracketed, clause_joiner, phone_text};
use super::visible_text::to_visible_text;
use super::Texts;

/// mcp/constants.ts L19 `APPROVAL_KIND_MCP_TOOL`。
const KIND_MCP_TOOL: &str = "mcp_tool";
/// install-approval/constants.ts L10 `APPROVAL_KIND_ABILITY_INSTALL`。
const KIND_ABILITY_INSTALL: &str = "ability_install";
/// 与 `AGENT_SSE_EVENT.SKILL_INSTALL_APPROVAL` 同值。
const KIND_SKILL_INSTALL: &str = "skill_install";
const INSTALL_SUBJECTS: &[&str] = &["mcp", "cli"];
const INSTALL_SOURCES: &[&str] = &["config", "winget", "npm", "pip"];
/// install-approval/constants.ts L39：只说明保留了旧条目，不算严重风险。
const RISK_EXISTING_ENTRY_KEPT: &str = "existing_entry_kept";
const SESSION_ORIGIN_FIELD: &str = "session_origin";
const SOURCE_UNTRUSTED: &str = "untrusted";
const ITEM_JOINER: &str = ", ";

/// sessionOrigin.ts L47 `parseSessionOrigin` 的标题部分：`None` 为不标；`Some(None)` 为外部会话但无标题。
fn session_origin(input: &Map<String, Value>) -> Option<Option<String>> {
    let origin = match input.get(SESSION_ORIGIN_FIELD)? {
        Value::Object(origin) => origin,
        _ => return Some(None),
    };
    match origin.get("external") {
        Some(Value::Bool(true)) => {}
        Some(Value::Bool(false)) => return None,
        _ => return Some(None),
    }
    let title = js_trim(str_of(origin.get("issue_title")));
    Some((!title.is_empty()).then(|| title.to_owned()))
}

/// bridgeApprovalAbilityParts.ts L32 `externalOf`。
fn external_of(input: &Map<String, Value>, texts: Texts) -> Option<String> {
    let title = session_origin(input)?;
    Some(title.unwrap_or_else(|| phone_text(texts, KEY_EXTERNAL_UNKNOWN, &[])))
}

/// mcpApprovalPayload.ts L94 `parseMcpApproval` → bridgeApprovalAbilityParts.ts L38 `mcpPart`。
pub fn mcp_part(
    metadata: &Map<String, Value>,
    input: &Map<String, Value>,
    card: &mut Card,
) -> Option<Part> {
    if str_of(metadata.get("kind")) != KIND_MCP_TOOL {
        return None;
    }
    let record = metadata.get("mcp").and_then(Value::as_object)?;
    let (server, tool) = (str_of(record.get("server")), str_of(record.get("tool")));
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    let annotations = record.get("annotations").and_then(Value::as_object);
    let flag = |key: &str| annotations.and_then(|map| map.get(key)) == Some(&Value::Bool(true));
    let self_reported = record.get("annotations_self_reported") != Some(&Value::Bool(false));
    let changed = record
        .get("changed_diff")
        .and_then(Value::as_object)
        .is_some_and(|diff| diff.get("current").is_some_and(Value::is_object));
    let mut codes: Vec<String> = ["destructive", "open_world", "read_only"]
        .into_iter()
        .filter(|key| flag(key))
        .map(str::to_owned)
        .collect();
    if !codes.is_empty() && self_reported {
        codes.push("self_reported".to_owned());
    }
    if changed {
        codes.push("definition_changed".to_owned());
    }
    if record.get("requires_user_interaction") == Some(&Value::Bool(true)) {
        codes.push("requires_user_interaction".to_owned());
    }
    let destination = str_of(record.get("destination"));
    let target = if destination.is_empty() {
        format!("{server}/{tool}")
    } else {
        format!("{server}/{tool} → {destination}")
    };
    let mut part = Part::new("mcp");
    part.title = str_of(record.get("title")).to_owned();
    part.target = card.line(&target, LIMIT_TARGET);
    part.detail = card.json(&compact_input(input));
    part.high = flag("destructive") || changed;
    part.codes = codes;
    Some(part)
}

/// installApprovalPayload.ts L70 `parseItem` 的安装条目：(name, command, args, env_names, risk)。
type InstallItem = (String, String, Vec<String>, Vec<String>, Vec<String>);
fn install_item(value: &Value) -> Option<InstallItem> {
    let record = value.as_object()?;
    let (name, command) = (str_of(record.get("name")), str_of(record.get("command")));
    let source = record.get("source").and_then(Value::as_str);
    if name.is_empty()
        || command.is_empty()
        || !source.is_some_and(|s| INSTALL_SOURCES.contains(&s))
    {
        return None;
    }
    let list = |key: &str| strings(record.get(key));
    Some((
        name.to_owned(),
        command.to_owned(),
        list("args"),
        list("env_names"),
        list("risk"),
    ))
}

/// 不重复地追加（`new Set` 的插入顺序）。
fn push_unique(list: &mut Vec<String>, code: &str) {
    if !list.iter().any(|item| item == code) {
        list.push(code.to_owned());
    }
}

/// bridgeApprovalAbilityParts.ts L61 `abilityInstallPart`（载荷见 installApprovalPayload.ts L87）。
pub fn ability_install_part(
    metadata: &Map<String, Value>,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Option<Part> {
    if str_of(metadata.get("kind")) != KIND_ABILITY_INSTALL {
        return None;
    }
    let external = external_of(input, texts);
    let mut part = Part::new("ability_install");
    let subject = input
        .get("subject")
        .and_then(Value::as_str)
        .filter(|s| INSTALL_SUBJECTS.contains(s));
    let raw_items = input.get("items").and_then(Value::as_array);
    let parsed: Option<Vec<_>> = raw_items.and_then(|raw| raw.iter().map(install_item).collect());
    let valid = subject.is_some() && !str_of(input.get("preview_token")).is_empty();
    let Some(items) = parsed.filter(|items| valid && !items.is_empty()) else {
        part.detail = card.json(&compact_input(input));
        part.deny_only = true;
        part.external = external;
        return Some(part);
    };
    let mut codes = Vec::new();
    for (_, _, _, _, risk) in &items {
        risk.iter().for_each(|code| push_unique(&mut codes, code));
    }
    let shown = card.list(&items, LIMIT_ITEMS);
    let mut cards = Vec::new();
    for (name, command, args, env_names, risk) in &shown {
        let env: Vec<String> = card.list(env_names, LIMIT_ITEM_ENV);
        let env: Vec<String> = env
            .iter()
            .map(|name| card.line(&to_visible_text(name), LIMIT_ITEM_ENV_CHARS))
            .collect();
        let cmd = std::iter::once(command.clone()).chain(args.iter().map(|arg| quote_arg(arg)));
        let cmd = cmd.collect::<Vec<_>>().join(" ");
        let mut item = Map::new();
        item.insert(
            "name".into(),
            json!(card.line(&to_visible_text(name), LIMIT_ITEM_NAME)),
        );
        item.insert(
            "cmd".into(),
            json!(card.text(&to_visible_text(&cmd), LIMIT_ITEM_CMD)),
        );
        if !env.is_empty() {
            item.insert("env".into(), json!(env));
        }
        if !risk.is_empty() {
            item.insert("risk".into(), json!(risk));
        }
        cards.push(Value::Object(item));
    }
    let names: Vec<String> = items.iter().map(|item| to_visible_text(&item.0)).collect();
    let target = format!(
        "{}: {}",
        subject.unwrap_or_default(),
        names.join(ITEM_JOINER)
    );
    let serious = codes.iter().any(|code| code != RISK_EXISTING_ENTRY_KEPT);
    part.target = card.line(&target, LIMIT_TARGET);
    part.items = Some(cards);
    part.codes = codes;
    part.high = serious || external.is_some();
    part.external = external;
    part.single_call = true;
    Some(part)
}

/// bridgeApprovalAbilityParts.ts L105 `skillRisks`：(code, level, message)；兼容只给字符串的旧载荷。
fn skill_risks(value: Option<&Value>) -> Vec<(String, String, String)> {
    let items = value.and_then(Value::as_array).into_iter().flatten();
    items
        .filter_map(|item| match item {
            Value::String(code) => Some((code.clone(), String::new(), String::new())),
            Value::Object(record) => Some((
                str_of(record.get("code")).to_owned(),
                str_of(record.get("level")).to_owned(),
                str_of(record.get("message")).to_owned(),
            )),
            _ => None,
        })
        .filter(|(code, _, _)| !code.is_empty())
        .collect()
}

/// bridgeApprovalAbilityParts.ts L115 `skillInstallPart`。
pub fn skill_install_part(
    metadata: &Map<String, Value>,
    tool_name: &str,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Option<Part> {
    if tool_name != KIND_SKILL_INSTALL && str_of(metadata.get("kind")) != KIND_SKILL_INSTALL {
        return None;
    }
    let external = external_of(input, texts);
    let empty = Map::new();
    let as_record = |value: &Value| value.as_object().cloned().unwrap_or_else(|| empty.clone());
    let candidates: Vec<Map<String, Value>> =
        match (input.get("candidates"), input.get("candidate")) {
            (Some(Value::Array(items)), _) => items.iter().map(as_record).collect(),
            (_, Some(Value::Object(single))) if !single.is_empty() => vec![single.clone()],
            _ => Vec::new(),
        };
    let source = str_of(input.get("source"));
    let mut part = Part::new("skill_install");
    part.external = external;
    if candidates.is_empty() || source.is_empty() {
        part.detail = card.json(&compact_input(input));
        part.deny_only = true;
        return Some(part);
    }
    let mut all = skill_risks(input.get("risks"));
    candidates
        .iter()
        .for_each(|c| all.extend(skill_risks(c.get("risks"))));
    let name_of = |c: &Map<String, Value>| {
        let name = Some(str_of(c.get("name"))).filter(|name| !name.is_empty());
        name.unwrap_or_else(|| str_of(c.get("id"))).to_owned()
    };
    let mut items = Vec::new();
    for candidate in card.list(&candidates, LIMIT_ITEMS) {
        let mut risks = Vec::new();
        skill_risks(candidate.get("risks"))
            .iter()
            .for_each(|(code, _, _)| push_unique(&mut risks, code));
        let count = match candidate.get("file_count").and_then(Value::as_f64) {
            Some(files) => {
                let files = js_number_text(files);
                bracketed(
                    texts,
                    &phone_text(texts, KEY_FILE_COUNT, &[("count", &files)]),
                )
            }
            None => String::new(),
        };
        let mut item = Map::new();
        item.insert(
            "name".into(),
            json!(card.line(&to_visible_text(&name_of(&candidate)), LIMIT_ITEM_NAME)),
        );
        item.insert(
            "cmd".into(),
            json!(card.text(
                &to_visible_text(&format!("{source}{count}")),
                LIMIT_ITEM_CMD
            )),
        );
        if !risks.is_empty() {
            item.insert("risk".into(), json!(risks));
        }
        items.push(Value::Object(item));
    }
    let trust = str_of(input.get("source_trust"));
    let mut codes = Vec::new();
    if !trust.is_empty() {
        codes.push(format!("source_trust:{trust}"));
    }
    let mut unique = Vec::new();
    all.iter()
        .for_each(|(code, _, _)| push_unique(&mut unique, code));
    codes.extend(unique);
    let high: Vec<&(String, String, String)> = all
        .iter()
        .filter(|(_, level, _)| level == RISK_HIGH)
        .collect();
    let mut messages = Vec::new();
    high.iter()
        .filter(|(_, _, m)| !m.is_empty())
        .for_each(|(_, _, m)| push_unique(&mut messages, m));
    let names: Vec<String> = candidates.iter().map(name_of).collect();
    part.target = card.line(
        &format!("skill: {}", to_visible_text(&names.join(ITEM_JOINER))),
        LIMIT_TARGET,
    );
    part.items = Some(items);
    part.codes = codes;
    part.high = !high.is_empty() || trust == SOURCE_UNTRUSTED || part.external.is_some();
    part.reason = messages.join(clause_joiner(texts));
    Some(part)
}
