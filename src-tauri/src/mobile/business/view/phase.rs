//! 对话运行阶段（bridgePhase.ts）：只发状态不发内容，同一对话 1 秒最多变一次。
//! 以及卡片限时：approvalOverdue.ts 的类别与判过期、approvalDeadline.ts 的截止时间、
//! bridgeTimeout.ts 的 `isPastDeadline` / `nextDeadline`。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};

use super::approval_payload::{is_rule_proposal, is_skill_script};
use super::budget::{js_trim, str_of, JS_SPACE_CLASS};
use super::needs::NeedRecord;
use super::types::{
    seg, CardTimeouts, CARD_TIMEOUT_CATEGORIES, EXPIRY_GRACE_MS, INSTALL_SESSION_KEYS,
    MS_PER_SECOND, PHASE_MIN_INTERVAL_MS,
};
use super::Segment;

pub const STATUS_PENDING: &str = "pending";
const DEFAULT_QUESTION_CATEGORY: &str = "ask_user";
/// approvalOverdue.ts `approvalCategory` 用到的 kind / 工具名 / 类别。
const SKILL_INSTALL_KIND: &str = "skill_install";
const ABILITY_INSTALL_KIND: &str = "ability_install";
const FILE_EDIT_KIND: &str = "file_edit";
const SHELL_TOOL: &str = "shell_execute";
const TERMINAL_TOOL: &str = "terminal";
const EXECUTE_ACTION: &str = "execute";
const CATEGORY_INSTALL: &str = "install";
const CATEGORY_SHELL: &str = "shell";
const CATEGORY_OTHER: &str = "other";
const RULE_PROPOSAL_TOOL: &str = "rule_proposal";
const RULE_PROPOSAL_KIND: &str = "rule_proposal_approval";
const SKILL_TOOL: &str = "skill";
const CATEGORY_RULE_PROPOSAL: &str = "rule_proposal";
const CATEGORY_SKILL_SCRIPT: &str = "skill_script";

pub const PHASE_THINKING: &str = "thinking";
pub const PHASE_TOOL: &str = "tool";
pub const PHASE_WRITING: &str = "writing";
pub const PHASE_WAITING: &str = "waiting";
/// 延迟调用的外层工具名（bridgePhase.ts `DEFERRED_WRAPPER`）。
pub const DEFERRED_WRAPPER: &str = "call_deferred_tool";
const NAME_KEY: &str = "name";
const TOOL_NAME_KEY: &str = "toolName";

/// `Conversation.phase`（bridgePhase.ts `MobilePhase`）；`tail` 只发给打开着这条对话的手机。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Phase {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail: Option<String>,
}

impl Phase {
    fn of(kind: &'static str) -> Self {
        Self {
            kind,
            tool: None,
            tail: None,
        }
    }
}

/// 参数 JSON 不完整时兜底的 `"name": "…"`（bridgePhase.ts `realToolName` 的正则）。
fn deferred_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let pattern = format!(r#""name"{s}*:{s}*"([^"]+)""#, s = JS_SPACE_CLASS);
        Regex::new(&pattern).expect("deferred tool name pattern is valid")
    })
}

/// bridgePhase.ts `realToolName`：`call_deferred_tool` 的参数里 `name` 才是真实工具。
pub fn real_tool_name(name: &str, args: &str) -> String {
    if name != DEFERRED_WRAPPER {
        return name.to_owned();
    }
    match serde_json::from_str::<Value>(args) {
        Ok(parsed) => match parsed.get(NAME_KEY).and_then(Value::as_str) {
            Some(real) if !real.is_empty() => real.to_owned(),
            _ => name.to_owned(),
        },
        Err(_) => deferred_name_re()
            .captures(args)
            .and_then(|caps| caps.get(1))
            .map_or_else(|| name.to_owned(), |found| found.as_str().to_owned()),
    }
}

/// bridgePhase.ts `phaseOf`：从本轮尾部推断；不在运行时为 `None`。
pub fn phase_of(segments: &[Segment], streaming: bool, waiting: bool) -> Option<Phase> {
    if !streaming {
        return None;
    }
    if waiting {
        return Some(Phase::of(PHASE_WAITING));
    }
    let mut done: HashSet<&str> = HashSet::new();
    for segment in segments.iter().rev() {
        match segment.seg_type.as_str() {
            seg::USER => break,
            seg::TOOL_RESULT => {
                if let Some(id) = segment.tool_call_id.as_deref().filter(|id| !id.is_empty()) {
                    done.insert(id);
                }
            }
            seg::TOOL_CALL => {
                let call_id = segment.tool_call_id.as_deref().unwrap_or("");
                if !call_id.is_empty() && done.contains(call_id) {
                    return Some(Phase::of(PHASE_THINKING));
                }
                let name = match segment.tool_name.as_deref() {
                    Some(name) if !name.is_empty() => name,
                    _ => str_of(segment.meta(TOOL_NAME_KEY)),
                };
                if name.is_empty() {
                    return Some(Phase::of(PHASE_THINKING));
                }
                return Some(Phase {
                    tool: Some(real_tool_name(name, &segment.content)),
                    ..Phase::of(PHASE_TOOL)
                });
            }
            seg::ASSISTANT_FINAL if !js_trim(&segment.content).is_empty() => {
                return Some(Phase::of(PHASE_WRITING));
            }
            seg::THINKING | seg::THINKING_BLOCKS => return Some(Phase::of(PHASE_THINKING)),
            _ => {}
        }
    }
    Some(Phase::of(PHASE_THINKING))
}

#[derive(Debug)]
struct Shown {
    key: String,
    phase: Option<Phase>,
    at: i64,
}

/// bridgePhase.ts `gatePhase` 的进程内状态（`shown` / `held`）。
#[derive(Debug, Default)]
pub struct PhaseGate {
    shown: HashMap<String, Shown>,
    held: bool,
}

impl PhaseGate {
    /// 这次该显示的 phase；变化太快先沿用上次的值并记下「稍后再刷」。运行结束（`None`）不压。
    pub fn gate(&mut self, thread_id: &str, next: Option<Phase>, now: i64) -> Option<Phase> {
        let key = serde_json::to_string(&next).unwrap_or_default();
        match self.shown.get(thread_id) {
            None => {}
            Some(last) if last.key == key => return next,
            Some(last) if next.is_some() && now - last.at < PHASE_MIN_INTERVAL_MS => {
                self.held = true;
                return last.phase.clone();
            }
            Some(_) => {}
        }
        let shown = Shown {
            key,
            phase: next.clone(),
            at: now,
        };
        self.shown.insert(thread_id.to_owned(), shown);
        next
    }

    /// bridgePhase.ts `takePhaseHeld`：读取后清零。
    pub fn take_held(&mut self) -> bool {
        std::mem::take(&mut self.held)
    }
}

// ── 卡片限时 ──

/// entities/chat/cardTimeouts.ts `isCardTimeoutCategory`。
pub fn is_category(category: &str) -> bool {
    CARD_TIMEOUT_CATEGORIES.contains(&category)
}

pub fn has(list: &[String], item: &str) -> bool {
    list.iter().any(|value| value == item)
}

/// approvalOverdue.ts `approvalCategory`：显式 `timeoutCategory` → 规则提案 → Skill 脚本 → 安装 →
/// 文件编辑 → 命令 → other。`toolInput` 不是对象时按空对象（TS 的数组也取不到字段，结论相同）。
pub fn approval_category(metadata: &Map<String, Value>) -> String {
    let explicit = str_of(metadata.get("timeoutCategory"));
    if !explicit.is_empty() {
        return explicit.to_owned();
    }
    let tool = str_of(metadata.get("toolName"));
    let kind = str_of(metadata.get("kind"));
    let empty = Map::new();
    let input = metadata
        .get("toolInput")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let rule_proposal = tool == RULE_PROPOSAL_TOOL || kind == RULE_PROPOSAL_KIND;
    if rule_proposal && is_rule_proposal(input) {
        return CATEGORY_RULE_PROPOSAL.to_owned();
    }
    if tool == SKILL_TOOL && is_skill_script(input) {
        return CATEGORY_SKILL_SCRIPT.to_owned();
    }
    let action = input.get("action").and_then(Value::as_str);
    let install = tool == SKILL_INSTALL_KIND
        || kind == SKILL_INSTALL_KIND
        || kind == ABILITY_INSTALL_KIND
        || INSTALL_SESSION_KEYS.contains(&str_of(metadata.get("sessionKey")));
    let shell = tool == SHELL_TOOL || (tool == TERMINAL_TOOL && action == Some(EXECUTE_ACTION));
    let category = if install {
        CATEGORY_INSTALL
    } else if kind == FILE_EDIT_KIND {
        FILE_EDIT_KIND
    } else if shell {
        CATEGORY_SHELL
    } else {
        CATEGORY_OTHER
    };
    category.to_owned()
}

/// bridgeTimeout.ts `categoryOf`。
pub fn category_of(segment: &Segment) -> String {
    if segment.seg_type == seg::TOOL_PERMISSION {
        return approval_category(&segment.metadata);
    }
    let explicit = str_of(segment.meta("timeoutCategory"));
    let category = if explicit.is_empty() {
        DEFAULT_QUESTION_CATEGORY
    } else {
        explicit
    };
    category.to_owned()
}

/// approvalDeadline.ts `approvalDeadlineAt`：`createdAt + timeoutSeconds * 1000`；缺值或 ≤ 0 为不限时。
pub fn deadline_of(segment: &Segment) -> Option<f64> {
    let seconds = segment.meta("timeoutSeconds").and_then(Value::as_f64)?;
    if segment.created_at <= 0 || seconds <= 0.0 {
        return None;
    }
    Some(segment.created_at as f64 + seconds * MS_PER_SECOND)
}

/// approvalOverdue.ts `isPendingApprovalOverdue`：还标着待处理（缺 status 也算）却已过截止时间的确认卡。
pub fn is_pending_approval_overdue(segment: &Segment, settings: &CardTimeouts, now: i64) -> bool {
    if segment.seg_type != seg::TOOL_PERMISSION {
        return false;
    }
    let status = segment.meta("status").filter(|value| !value.is_null());
    if status.is_some_and(|value| value.as_str() != Some(STATUS_PENDING)) {
        return false;
    }
    let Some(deadline) = deadline_of(segment) else {
        return false;
    };
    let category = approval_category(&segment.metadata);
    let created = segment.created_at as f64;
    let alive = |times: &Vec<i64>| {
        times
            .iter()
            .any(|&at| at as f64 >= created && (at as f64) < deadline)
    };
    // isDeadlineSuspended：设置没读到、已确认不限时、卡活着时被改成过不限时（releasedWhileAlive）。
    let suspended = !settings.loaded
        || (is_category(&category)
            && (has(&settings.confirmed_untimed, &category)
                || settings.released_at.get(&category).is_some_and(alive)));
    !suspended && now as f64 >= deadline
}

/// bridgeTimeout.ts `isPastDeadline`：过了截止时间（加余量）。
pub fn is_past_deadline(expires_at: Option<f64>, untimed: bool, now: i64) -> bool {
    !untimed && expires_at.is_some_and(|at| now as f64 >= at + EXPIRY_GRACE_MS)
}

/// bridgeTimeout.ts `nextDeadline`：还没过期的卡里最早的失效时刻；待确定项不限时。
pub fn next_deadline(needs: &[NeedRecord], now: i64) -> Option<f64> {
    needs
        .iter()
        .filter(|need| !need.untimed)
        .filter_map(|need| need.expires_at.map(|at| at + EXPIRY_GRACE_MS))
        .filter(|at| *at > now as f64)
        .reduce(f64::min)
}
