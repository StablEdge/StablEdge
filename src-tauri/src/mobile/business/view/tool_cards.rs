//! 工具卡的解包与修正：deferredTool.ts `resolveToolIdentity`、renderTurnsToolCards.ts
//! `suppressDelegationToolCards` / `linkFailedToolCalls`。

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::phase::DEFERRED_WRAPPER;
use super::render_turns::{Body, Call, Part};
use super::types::seg;

/// resolveToolIdentity 不解包的内层名（deferredTool.ts `TOOL_SEARCH_TOOL_NAME`）。
const TOOL_SEARCH: &str = "tool_search";
/// renderTurnsToolCards.ts `SUBAGENT_TOOL_NAMES`。
const SUBAGENT_TOOLS: &[&str] = &["subagent_tool", "subagent"];
/// 让工具卡判失败的审批状态（`linkFailedToolCalls`）。
const FAILED_APPROVAL_STATUSES: &[&str] = &["denied", "expired"];
const EMPTY_ARGUMENTS: &str = "{}";

fn parse_object(text: &str) -> Option<Map<String, Value>> {
    match serde_json::from_str::<Value>(text.trim()) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    }
}

/// deferredTool.ts `resolveToolIdentity`：参数完整的延迟调用解包成真实工具与它的参数；
/// 流式参数未收全或不合法时原样返回。
pub fn resolve_identity(name: &str, input: &str) -> (String, String) {
    let unchanged = || (name.to_owned(), input.to_owned());
    if name != DEFERRED_WRAPPER {
        return unchanged();
    }
    let Some(outer) = parse_object(input) else {
        return unchanged();
    };
    let real = outer
        .get("name")
        .and_then(Value::as_str)
        .map_or("", str::trim);
    if real.is_empty() || real == DEFERRED_WRAPPER || real == TOOL_SEARCH {
        return unchanged();
    }
    let args = match outer.get("arguments") {
        Some(Value::String(raw)) => {
            let raw = if raw.trim().is_empty() {
                EMPTY_ARGUMENTS
            } else {
                raw.as_str()
            };
            parse_object(raw).map(Value::Object)
        }
        Some(Value::Null) | None => Some(Value::Object(Map::new())),
        Some(other) => Some(other.clone()),
    };
    match args {
        Some(args @ Value::Object(_)) => (real.to_owned(), args.to_string()),
        _ => unchanged(),
    }
}

/// JS `!call.output` 的反面：有非空输出。
pub fn has_output(call: &Call) -> bool {
    call.output
        .as_deref()
        .is_some_and(|output| !output.is_empty())
}

/// renderTurnsToolCards.ts `suppressDelegationToolCards`：本轮有 worker_group 时隐藏委派工具卡。
pub fn suppress_delegation(parts: &mut Vec<Part>) {
    let grouped = parts
        .iter()
        .any(|part| matches!(part.body, Body::Unique(seg::WORKER_GROUP)));
    if !grouped {
        return;
    }
    parts.retain_mut(|part| match &mut part.body {
        Body::Tools(calls) => {
            calls.retain(|call| !SUBAGENT_TOOLS.contains(&call.name.as_str()));
            !calls.is_empty()
        }
        _ => true,
    });
}

fn call_at(parts: &[Part], (part, index): (usize, usize)) -> Option<&Call> {
    match &parts.get(part)?.body {
        Body::Tools(calls) => calls.get(index),
        _ => None,
    }
}

/// renderTurnsToolCards.ts `linkFailedToolCalls`：被拒 / 失效的审批把对应调用标失败。按审批 id
/// （`{thread}:{tool}:{call_id}`）末段找调用，找不到回退到同名、尚无产物的最早一次调用。
pub fn link_failed(parts: &mut [Part]) {
    let mut by_id: HashMap<String, (usize, usize)> = HashMap::new();
    let mut by_name: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
    let mut denied: Vec<(String, String)> = Vec::new();
    for (p, part) in parts.iter().enumerate() {
        match &part.body {
            Body::Tools(calls) => {
                for (c, call) in calls.iter().enumerate() {
                    by_id.insert(call.id.clone(), (p, c));
                    by_name.entry(call.name.clone()).or_default().push((p, c));
                }
            }
            Body::Permission {
                approval_id,
                tool_name,
                status,
            } if FAILED_APPROVAL_STATUSES.contains(&status.as_str()) => {
                denied.push((approval_id.clone(), tool_name.clone()));
            }
            _ => {}
        }
    }
    for (approval_id, tool_name) in denied {
        let call_id = approval_id.rsplit_once(':').map_or("", |(_, id)| id);
        let by_call = if call_id.is_empty() {
            None
        } else {
            by_id.get(call_id).copied()
        };
        let target = by_call.or_else(|| {
            let mut candidates = by_name.get(&tool_name).into_iter().flatten().copied();
            candidates.find(|&at| {
                call_at(parts, at).is_some_and(|call| !has_output(call) && !call.failed)
            })
        });
        let Some((p, c)) = target else {
            continue;
        };
        if let Some(Body::Tools(calls)) = parts.get_mut(p).map(|part| &mut part.body) {
            if let Some(call) = calls.get_mut(c).filter(|call| !has_output(call)) {
                call.failed = true;
            }
        }
    }
}
