//! CI 配置静态检查（只提示、不阻止）：语法、空配置、密钥暴露风险。

use serde_yaml::{Mapping, Value};

use super::types::{CicdLintIssue, CicdLintLevel};
use super::workflows::trigger;

pub const KIND_YAML_SYNTAX: &str = "yaml_syntax";
pub const KIND_NO_JOBS: &str = "no_jobs";
pub const KIND_PULL_REQUEST_TARGET: &str = "pull_request_target";
pub const KIND_SECRETS_ANY_BRANCH: &str = "secrets_any_branch";

const KEY_ON: &str = "on";
const KEY_JOBS: &str = "jobs";
const KEY_ENVIRONMENT: &str = "environment";
const KEY_BRANCHES: &str = "branches";
const KEY_TAGS: &str = "tags";
const EVENT_PUSH: &str = "push";
const EVENT_PR_TARGET: &str = "pull_request_target";
/// 引用机密的写法；`GITHUB_TOKEN` 是平台自动注入的临时令牌，不算。
const SECRETS_REF: &str = "secrets.";
const AUTO_TOKEN_REF: &str = "secrets.GITHUB_TOKEN";

fn issue(rel: &str, line: Option<u32>, level: CicdLintLevel, kind: &str) -> CicdLintIssue {
    CicdLintIssue {
        path: rel.to_string(),
        line,
        level,
        kind: kind.to_string(),
        detail: None,
    }
}

/// 文本里第一次出现 `needle` 的行号（1 起）。
pub fn line_of(text: &str, needle: &str) -> Option<u32> {
    text.lines()
        .position(|l| l.contains(needle))
        .and_then(|i| u32::try_from(i + 1).ok())
}

fn get<'a>(map: &'a Mapping, key: &str) -> Option<&'a Value> {
    map.get(Value::String(key.into()))
}

/// 去掉 `GITHUB_TOKEN` 之后是否还引用了机密。
fn uses_real_secrets(text: &str) -> bool {
    text.replace(AUTO_TOKEN_REF, "").contains(SECRETS_REF)
}

/// push 触发且没有限定分支 / 标签。
fn push_on_any_branch(on: Option<&Value>) -> bool {
    match trigger(on, EVENT_PUSH) {
        None => false,
        Some(None) => true,
        Some(Some(cfg)) => cfg
            .as_mapping()
            .is_none_or(|m| get(m, KEY_BRANCHES).is_none() && get(m, KEY_TAGS).is_none()),
    }
}

fn any_job_uses_environment(jobs: Option<&Value>) -> bool {
    jobs.and_then(Value::as_mapping).is_some_and(|jobs| {
        jobs.values().any(|job| {
            job.as_mapping()
                .is_some_and(|j| get(j, KEY_ENVIRONMENT).is_some())
        })
    })
}

pub fn github(rel: &str, map: &Mapping, text: &str) -> Vec<CicdLintIssue> {
    let mut out = Vec::new();
    let jobs = get(map, KEY_JOBS);
    if jobs
        .and_then(Value::as_mapping)
        .is_none_or(|m| m.is_empty())
    {
        out.push(issue(rel, None, CicdLintLevel::Error, KIND_NO_JOBS));
    }
    let on = get(map, KEY_ON);
    if trigger(on, EVENT_PR_TARGET).is_some() && uses_real_secrets(text) {
        out.push(issue(
            rel,
            line_of(text, EVENT_PR_TARGET),
            CicdLintLevel::Warning,
            KIND_PULL_REQUEST_TARGET,
        ));
    }
    if uses_real_secrets(text) && push_on_any_branch(on) && !any_job_uses_environment(jobs) {
        out.push(issue(
            rel,
            line_of(text, SECRETS_REF),
            CicdLintLevel::Warning,
            KIND_SECRETS_ANY_BRANCH,
        ));
    }
    out
}

pub fn gitlab(rel: &str, jobs: &Mapping) -> Vec<CicdLintIssue> {
    if jobs.is_empty() {
        return vec![issue(rel, None, CicdLintLevel::Error, KIND_NO_JOBS)];
    }
    Vec::new()
}
