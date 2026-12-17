//! token 覆盖项校验（方案 2.1、3.4）：白名单外的丢弃并入报告；白名单内取值不合法、
//! 引用非白名单变量、引用成环、单调组倒序都记为错误（整包拒）。登录页 token 只收
//! 白名单里 `login: true` 的。

use super::codes;
use super::color_syntax::{parse_color, ColorExpr};
use super::constants::ASSISTANT_PANEL_BG_TOKEN;
use super::generated_tokens::USER_THEME_MONOTONIC_GROUPS;
use super::manifest::{ModeTokens, TokenMap};
use super::report::{DroppedToken, ThemeIssue};
use super::token_spec::find_token;
use super::value_syntax::{parse_token_value, ParsedValue};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const MODE_LIGHT: &str = "light";
pub const MODE_DARK: &str = "dark";
const LOGIN_SCOPE_PREFIX: &str = "login.";
const REASON_NOT_WHITELISTED: &str = "不在白名单";
const REASON_NOT_LOGIN: &str = "不能用于登录页";

/// 一个模式（明 / 暗）校验通过的取值：原文与解析结果。
pub type ParsedMode = BTreeMap<String, ParsedValue>;

#[derive(Debug, Default)]
pub struct TokenOutcome {
    pub normalized: ModeTokens,
    pub parsed_light: ParsedMode,
    pub parsed_dark: ParsedMode,
    pub dropped: Vec<DroppedToken>,
    pub errors: Vec<ThemeIssue>,
}

/// 明暗两套都把 AI 回复底板设成了看得见的颜色。只认直写的十六进制 / rgb / hsl：`var()`、
/// `color-mix` 不展开，按没设处理，面纱下限不放宽（与前端 assistantPanelVeil.ts 同一规则）。
pub fn has_assistant_panel(tokens: &ModeTokens) -> bool {
    [&tokens.light, &tokens.dark].into_iter().all(|mode| {
        let raw = mode.get(ASSISTANT_PANEL_BG_TOKEN).and_then(Value::as_str);
        matches!(raw.map(parse_color), Some(Ok(ColorExpr::Rgba([_, _, _, alpha]))) if alpha > 0.0)
    })
}

/// 校验整组覆盖项。`login_only` 为真时只收能进登录页的 token。
pub fn validate_tokens(tokens: &ModeTokens, login_only: bool) -> TokenOutcome {
    let mut outcome = TokenOutcome::default();
    let (light, parsed_light) = validate_mode(&tokens.light, MODE_LIGHT, login_only, &mut outcome);
    let (dark, parsed_dark) = validate_mode(&tokens.dark, MODE_DARK, login_only, &mut outcome);
    outcome.normalized = ModeTokens { light, dark };
    outcome.parsed_light = parsed_light;
    outcome.parsed_dark = parsed_dark;
    outcome
}

fn scope_label(mode: &str, login_only: bool) -> String {
    if login_only {
        format!("{LOGIN_SCOPE_PREFIX}{mode}")
    } else {
        mode.to_string()
    }
}

fn validate_mode(
    map: &TokenMap,
    mode: &str,
    login_only: bool,
    outcome: &mut TokenOutcome,
) -> (TokenMap, ParsedMode) {
    let scope = scope_label(mode, login_only);
    let mut normalized = TokenMap::new();
    let mut parsed = ParsedMode::new();
    for (name, value) in map {
        let Some(spec) = find_token(name) else {
            outcome
                .dropped
                .push(dropped(&scope, name, REASON_NOT_WHITELISTED));
            continue;
        };
        if login_only && !spec.login {
            outcome
                .dropped
                .push(dropped(&scope, name, REASON_NOT_LOGIN));
            continue;
        }
        let field = format!("tokens.{scope}.{name}");
        let Value::String(raw) = value else {
            outcome.errors.push(ThemeIssue::new(
                codes::TOKEN_VALUE_INVALID,
                "token 取值必须是字符串",
                Some(field),
            ));
            continue;
        };
        match parse_token_value(spec, raw) {
            Ok(value) => {
                if let Some(issue) = reference_issue(&value, login_only, &field) {
                    outcome.errors.push(issue);
                    continue;
                }
                normalized.insert(name.clone(), Value::String(raw.trim().to_string()));
                parsed.insert(name.clone(), value);
            }
            Err(reason) => outcome.errors.push(ThemeIssue::new(
                codes::TOKEN_VALUE_INVALID,
                reason,
                Some(field),
            )),
        }
    }
    if let Some(issue) = cycle_issue(&parsed, &scope) {
        outcome.errors.push(issue);
    }
    outcome.errors.extend(monotonic_issues(&parsed, &scope));
    (normalized, parsed)
}

fn dropped(scope: &str, name: &str, reason: &str) -> DroppedToken {
    DroppedToken {
        scope: scope.to_string(),
        name: name.to_string(),
        reason: reason.to_string(),
    }
}

/// 引用的目标必须也在白名单里（登录页还要求目标能进登录页）。
fn reference_issue(value: &ParsedValue, login_only: bool, field: &str) -> Option<ThemeIssue> {
    for target in value.references() {
        let allowed = find_token(&target).is_some_and(|spec| !login_only || spec.login);
        if !allowed {
            return Some(ThemeIssue::new(
                codes::TOKEN_REFERENCE_INVALID,
                format!("引用了白名单外的变量 {target}"),
                Some(field.to_string()),
            ));
        }
    }
    None
}

/// 同一模式内的引用图不能有环（含自己引用自己）。
fn cycle_issue(parsed: &ParsedMode, scope: &str) -> Option<ThemeIssue> {
    let edges: BTreeMap<&str, Vec<String>> = parsed
        .iter()
        .map(|(name, value)| (name.as_str(), value.references()))
        .collect();
    let mut done: BTreeSet<&str> = BTreeSet::new();
    for start in edges.keys().copied() {
        let mut on_path: Vec<&str> = Vec::new();
        if visit(start, &edges, &mut on_path, &mut done) {
            return Some(ThemeIssue::new(
                codes::TOKEN_CYCLE,
                format!("变量引用成环：{}", on_path.join(" → ")),
                Some(format!("tokens.{scope}")),
            ));
        }
    }
    None
}

/// 深度优先；发现回到路径上的节点即成环。图最多是白名单大小，递归深度有界。
fn visit<'a>(
    node: &'a str,
    edges: &'a BTreeMap<&'a str, Vec<String>>,
    on_path: &mut Vec<&'a str>,
    done: &mut BTreeSet<&'a str>,
) -> bool {
    if on_path.contains(&node) {
        on_path.push(node);
        return true;
    }
    if done.contains(node) {
        return false;
    }
    on_path.push(node);
    if let Some(targets) = edges.get(node) {
        for target in targets {
            if let Some((key, _)) = edges.get_key_value(target.as_str()) {
                if visit(key, edges, on_path, done) {
                    return true;
                }
            }
        }
    }
    on_path.pop();
    done.insert(node);
    false
}

/// 单调组（如圆角各档）：主题给了的那些按组内顺序必须不减。
fn monotonic_issues(parsed: &ParsedMode, scope: &str) -> Vec<ThemeIssue> {
    let mut issues = Vec::new();
    for group in USER_THEME_MONOTONIC_GROUPS {
        let mut previous: Option<(&str, f64)> = None;
        for name in group.iter() {
            let Some(ParsedValue::Scalar(value)) = parsed.get(*name) else {
                continue;
            };
            if let Some((prev_name, prev_value)) = previous {
                if *value < prev_value {
                    issues.push(ThemeIssue::new(
                        codes::TOKEN_MONOTONIC,
                        format!("{name} 不能小于 {prev_name}"),
                        Some(format!("tokens.{scope}.{name}")),
                    ));
                }
            }
            previous = Some((*name, *value));
        }
    }
    issues
}

#[cfg(test)]
#[path = "tokens_tests.rs"]
mod tests;
