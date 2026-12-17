//! 手机审批卡详情的分类拼装（src/features/mobile-companion/bridgeApprovalParts.ts）：每类一个函数，
//! 认不出返回 `None` 交给下一个，判定顺序见 L236 `approvalPart`（与桌面 ToolPermissionCard 一致）。
//! 能力类卡片在 approval_ability.rs；卡片里的固定词句按宿主语言取 chat 文案（phone_text.rs）。

use serde_json::{Map, Value};

use super::approval_ability::{ability_install_part, mcp_part, skill_install_part};
use super::approval_kit::{
    compact_input, file_diff, js_string, js_stringify, quote_arg, strings, unified_diff, Card,
    Part, KEY_CROSS_PROJECT, KEY_GLOBAL, KEY_LOGIN_SHARING_OFF, KEY_LOGIN_SHARING_ON, LIMIT_DETAIL,
    LIMIT_TARGET,
};
use super::approval_knowledge::{flag, knowledge_part, memory_part};
use super::approval_payload::{is_rule_proposal, skill_script};
use super::budget::{js_number_text, js_trim, str_of};
use super::phone_text::{bracketed, colon, labeled, phone_text};
use super::Texts;

/// 与 FILE_EDIT_APPROVAL_KIND 同值。
const FILE_EDIT_KIND: &str = "file_edit";
const RULE_PROPOSAL_KIND: &str = "rule_proposal_approval";
const CONVERSATION_CREATE_KIND: &str = "conversation_create";
const LOGIN_SHARING_ACTION: &str = "set_login_sharing";
const LINE: &str = "\n";
const HOST_JOINER: &str = ", ";

/// L47 `field`：「标签：值」一行；值为空也保留标签和冒号。
fn field(texts: Texts, key: &str, value: &str) -> String {
    format!("{}{}{value}", phone_text(texts, key, &[]), colon(texts))
}

/// L49 `rulePart`（载荷见 approval_payload.rs `is_rule_proposal`）。
fn rule_part(
    metadata: &Map<String, Value>,
    tool: &str,
    input: &Map<String, Value>,
    card: &mut Card,
) -> Option<Part> {
    if tool != "rule_proposal" && str_of(metadata.get("kind")) != RULE_PROPOSAL_KIND {
        return None;
    }
    if !is_rule_proposal(input) {
        return None;
    }
    let mut part = Part::new("rule");
    if flag(input, "override_impact") {
        part.codes.push("override_impact".to_owned());
    }
    if input
        .get("replaces_legacy")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty())
    {
        part.codes.push("replaces_legacy".to_owned());
    }
    part.target = card.line(str_of(input.get("target_path")), LIMIT_TARGET);
    part.diff = unified_diff(str_of(input.get("unified_diff")), card);
    part.single_call = true;
    Some(part)
}

/// L70 `skillScriptPart`：与桌面 Skill 脚本确认卡同一组文案；脚本总能联网，声明的域名只作附注。
fn skill_script_part(
    tool: &str,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Option<Part> {
    if tool != "skill" {
        return None;
    }
    let payload = skill_script(input)?;
    let from = if payload.declared {
        "permission.skillScript.networkDeclared"
    } else {
        "permission.skillScript.networkExplicit"
    };
    let declared = if payload.network_hosts.is_empty() {
        String::new()
    } else {
        let hosts = payload.network_hosts.join(HOST_JOINER);
        bracketed(
            texts,
            &format!("{}{}{hosts}", phone_text(texts, from, &[]), colon(texts)),
        )
    };
    let network = format!(
        "{}{declared}",
        phone_text(texts, "permission.skillScript.networkAny", &[])
    );
    let seconds = js_number_text(payload.timeout_seconds);
    let mut lines = vec![
        field(texts, "permission.skillScript.skill", &payload.skill_name),
        field(texts, "permission.skillScript.path", &payload.path),
        field(texts, "permission.skillScript.runtime", payload.runtime),
        phone_text(
            texts,
            "permission.skillScript.timeout",
            &[("seconds", &seconds)],
        ),
        field(texts, "permission.skillScript.network", &network),
        phone_text(texts, "permission.skillScript.localServicesRisk", &[]),
    ];
    if !payload.argv.is_empty() {
        let argv: Vec<String> = payload.argv.iter().map(|arg| js_string(arg)).collect();
        lines.push(field(
            texts,
            "permission.skillScript.argv",
            &format!("[{}]", argv.join(",")),
        ));
    }
    let mut part = Part::new("skill_script");
    part.target = card.line(&payload.skill_name, LIMIT_TARGET);
    part.detail = card.text(&lines.join(LINE), LIMIT_DETAIL);
    part.codes = vec!["network".to_owned()];
    Some(part)
}

/// L174 `conversationPart`（载荷见 conversationCreateApproval.ts L73）。
fn conversation_part(
    metadata: &Map<String, Value>,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Option<Part> {
    if str_of(metadata.get("kind")) != CONVERSATION_CREATE_KIND {
        return None;
    }
    let mut part = Part::new("conversation");
    if let Some(Value::Bool(global)) = input.get("target_is_global") {
        let name = if *global {
            phone_text(texts, KEY_GLOBAL, &[])
        } else {
            str_of(input.get("target_workspace_name")).to_owned()
        };
        let cross = flag(input, "cross_project");
        let label = if cross {
            labeled(texts, &phone_text(texts, KEY_CROSS_PROJECT, &[]), &name)
        } else {
            name
        };
        part.target = card.line(&label, LIMIT_TARGET);
        if cross {
            part.codes.push("cross_project".to_owned());
        }
    }
    let (title, message) = (
        js_trim(str_of(input.get("title"))),
        str_of(input.get("message")),
    );
    let body = if title.is_empty() {
        message.to_owned()
    } else {
        format!("{title}\n\n{message}")
    };
    part.detail = card.text(&body, LIMIT_DETAIL);
    Some(part)
}

/// L192 `filePart`：写文件给差异，算不出差异退回紧凑 JSON。
fn file_part(
    metadata: &Map<String, Value>,
    input: &Map<String, Value>,
    card: &mut Card,
) -> Option<Part> {
    if str_of(metadata.get("kind")) != FILE_EDIT_KIND {
        return None;
    }
    let path = Some(str_of(input.get("path"))).filter(|path| !path.is_empty());
    let path = path.unwrap_or_else(|| str_of(input.get("file_path")));
    let mut part = Part::new("file");
    part.diff = file_diff(input, card);
    if !path.is_empty() {
        part.target = card.line(path, LIMIT_TARGET);
    }
    if part.diff.is_none() {
        part.detail = card.json(&compact_input(input));
    }
    Some(part)
}

/// L204 `shellPart`：命令原文；没有命令时给脚本与参数，再不行给紧凑 JSON。
fn shell_part(tool: &str, input: &Map<String, Value>, card: &mut Card) -> Option<Part> {
    let execute = input.get("action").and_then(Value::as_str) == Some("execute");
    if tool != "shell_execute" && !(tool == "terminal" && execute) {
        return None;
    }
    let (command, script) = (
        str_of(input.get("command")),
        str_of(input.get("script_path")),
    );
    let argv = input.get("argv").filter(|argv| !argv.is_null());
    let detail = if !js_trim(command).is_empty() {
        command.to_owned()
    } else if !script.is_empty() {
        let args = strings(argv.or_else(|| input.get("args")));
        let args = args.iter().map(|arg| quote_arg(arg));
        std::iter::once(script.to_owned())
            .chain(args)
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        js_stringify(&compact_input(input))
    };
    let cwd = js_trim(str_of(input.get("working_directory")));
    let mut part = Part::new("shell");
    if !cwd.is_empty() {
        part.target = card.line(cwd, LIMIT_TARGET);
    }
    part.detail = card.text(&detail, LIMIT_DETAIL);
    part.codes = strings(input.get("secret_env"))
        .iter()
        .map(|name| format!("secret_env:{name}"))
        .collect();
    Some(part)
}

/// L225 `browserPart`：登录共享开关。
fn browser_part(
    tool: &str,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Option<Part> {
    if tool != "browser" || str_of(input.get("action")) != LOGIN_SHARING_ACTION {
        return None;
    }
    let key = if flag(input, "enabled") {
        KEY_LOGIN_SHARING_ON
    } else {
        KEY_LOGIN_SHARING_OFF
    };
    let state = phone_text(texts, key, &[]);
    let reason = js_trim(str_of(input.get("reason")));
    let text = if reason.is_empty() {
        state
    } else {
        format!("{state}\n{reason}")
    };
    let mut part = Part::new("browser");
    part.detail = card.text(&text, LIMIT_DETAIL);
    Some(part)
}

/// L236 `approvalPart`：能力专用卡（MCP / 安装）优先，其余按卡片正文的判定顺序，都认不出给紧凑 JSON。
pub fn approval_part(
    metadata: &Map<String, Value>,
    tool: &str,
    input: &Map<String, Value>,
    card: &mut Card,
    texts: Texts,
) -> Part {
    mcp_part(metadata, input, card)
        .or_else(|| ability_install_part(metadata, input, card, texts))
        .or_else(|| rule_part(metadata, tool, input, card))
        .or_else(|| skill_script_part(tool, input, card, texts))
        .or_else(|| memory_part(tool, input, card))
        .or_else(|| knowledge_part(tool, input, card))
        .or_else(|| conversation_part(metadata, input, card, texts))
        .or_else(|| skill_install_part(metadata, tool, input, card, texts))
        .or_else(|| file_part(metadata, input, card))
        .or_else(|| shell_part(tool, input, card))
        .or_else(|| browser_part(tool, input, card, texts))
        .unwrap_or_else(|| {
            let mut part = Part::new("other");
            part.detail = card.json(&compact_input(input));
            part
        })
}
