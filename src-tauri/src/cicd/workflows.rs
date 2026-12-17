//! 本地 CI 配置：发现、解析（手动触发参数、机器类型）与静态检查。
//!
//! 读的是**本地工作区**的文件（与编辑器里看到的一致、离线可用）；云端实际执行的是
//! 远端分支版本，两者不同时由 `localgit.rs` 标记 `locally_modified`。

use std::path::Path;

use serde_yaml::{Mapping, Value};

use super::constants as c;
use super::lint;
use super::types::{CicdInput, CicdInputKind, CicdLintIssue, CicdLintLevel, CicdWorkflow};
use crate::forge::types::ForgePlatform;

const KEY_ON: &str = "on";
const KEY_NAME: &str = "name";
const KEY_JOBS: &str = "jobs";
const KEY_INPUTS: &str = "inputs";
const KEY_RUNS_ON: &str = "runs-on";
const KEY_MATRIX: &str = "matrix";
const KEY_TAGS: &str = "tags";
const KEY_SPEC: &str = "spec";
const KEY_VARIABLES: &str = "variables";
const KEY_DESCRIPTION: &str = "description";
const KEY_DEFAULT: &str = "default";
const KEY_VALUE: &str = "value";
const KEY_OPTIONS: &str = "options";
const KEY_REQUIRED: &str = "required";
const KEY_TYPE: &str = "type";
const EVENT_DISPATCH: &str = "workflow_dispatch";
/// GitLab 顶层保留关键字（不是任务）。
const GITLAB_RESERVED: &[&str] = &[
    "default",
    "include",
    "stages",
    "variables",
    "workflow",
    "image",
    "services",
    "cache",
    "before_script",
    "after_script",
    "spec",
    "pages",
];
const GITLAB_HIDDEN_PREFIX: char = '.';

/// 列出本地 CI 配置文件（仓库相对路径，`/` 分隔）。
pub fn discover(repo_root: &Path, platform: ForgePlatform) -> Vec<String> {
    match platform {
        ForgePlatform::Github => {
            let dir = repo_root.join(c::GITHUB_WORKFLOWS_DIR);
            let Ok(entries) = std::fs::read_dir(dir) else {
                return Vec::new();
            };
            let mut out: Vec<String> = entries
                .flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|name| {
                    Path::new(name)
                        .extension()
                        .and_then(|x| x.to_str())
                        .is_some_and(|x| c::YAML_EXTENSIONS.contains(&x))
                })
                .map(|name| format!("{}/{name}", c::GITHUB_WORKFLOWS_DIR))
                .collect();
            out.sort();
            out
        }
        ForgePlatform::Gitlab => {
            if repo_root.join(c::GITLAB_CI_FILE).is_file() {
                vec![c::GITLAB_CI_FILE.to_string()]
            } else {
                Vec::new()
            }
        }
        ForgePlatform::Gitee => Vec::new(),
    }
}

/// 读取并解析一个配置；读不到或过大时返回带错误的条目，不中断列表。
pub fn load(repo_root: &Path, rel: &str, platform: ForgePlatform) -> CicdWorkflow {
    let path = repo_root.join(rel);
    let too_big = std::fs::metadata(&path).map(|m| m.len() > c::CONFIG_MAX_BYTES);
    let content = match too_big {
        Ok(false) => std::fs::read_to_string(&path).ok(),
        _ => None,
    };
    match (content, platform) {
        (Some(text), ForgePlatform::Github) => parse_github(rel, &text),
        (Some(text), _) => parse_gitlab(rel, &text),
        (None, _) => broken(rel, None, None),
    }
}

fn file_name(rel: &str) -> String {
    rel.rsplit('/').next().unwrap_or(rel).to_string()
}

fn broken(rel: &str, line: Option<u32>, detail: Option<String>) -> CicdWorkflow {
    CicdWorkflow {
        id: file_name(rel),
        name: file_name(rel),
        path: rel.to_string(),
        dispatchable: false,
        inputs: Vec::new(),
        spec_inputs: false,
        costly: false,
        pinned: false,
        alias: None,
        locally_modified: false,
        lint: vec![CicdLintIssue {
            path: rel.to_string(),
            line,
            level: CicdLintLevel::Error,
            kind: lint::KIND_YAML_SYNTAX.into(),
            detail,
        }],
    }
}

fn yaml_error(rel: &str, error: &serde_yaml::Error) -> CicdWorkflow {
    let line = error.location().and_then(|l| u32::try_from(l.line()).ok());
    broken(rel, line, Some(error.to_string()))
}

fn get<'a>(map: &'a Mapping, key: &str) -> Option<&'a Value> {
    map.get(Value::String(key.into()))
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// `on:` 的三种写法（字符串 / 列表 / 映射）里是否有某事件，及其配置。
pub fn trigger<'a>(on: Option<&'a Value>, event: &str) -> Option<Option<&'a Value>> {
    match on? {
        Value::String(s) if s == event => Some(None),
        Value::Sequence(items) => items
            .iter()
            .any(|v| v.as_str() == Some(event))
            .then_some(None),
        Value::Mapping(map) => get(map, event).map(Some),
        _ => None,
    }
}

fn parse_input(name: &str, spec: &Value, from_variables: bool) -> CicdInput {
    let map = spec.as_mapping();
    let field = |key: &str| map.and_then(|m| get(m, key));
    let options: Vec<String> = field(KEY_OPTIONS)
        .and_then(Value::as_sequence)
        .map(|seq| seq.iter().filter_map(scalar).collect())
        .unwrap_or_default();
    let default_key = if from_variables {
        KEY_VALUE
    } else {
        KEY_DEFAULT
    };
    let default = match (map, from_variables) {
        (None, true) => scalar(spec),
        _ => field(default_key).and_then(scalar),
    };
    let kind = match field(KEY_TYPE).and_then(Value::as_str) {
        Some("boolean") => CicdInputKind::Boolean,
        Some("number") => CicdInputKind::Number,
        Some("environment") => CicdInputKind::Environment,
        Some("choice") => CicdInputKind::Choice,
        _ if !options.is_empty() => CicdInputKind::Choice,
        _ => CicdInputKind::String,
    };
    CicdInput {
        name: name.to_string(),
        description: field(KEY_DESCRIPTION).and_then(scalar),
        kind,
        required: field(KEY_REQUIRED)
            .and_then(Value::as_bool)
            .unwrap_or(false),
        default,
        options,
    }
}

fn inputs_of(map: Option<&Value>, from_variables: bool) -> Vec<CicdInput> {
    let Some(Value::Mapping(map)) = map else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(k, v)| Some(parse_input(k.as_str()?, v, from_variables)))
        .filter(|input| !from_variables || input.description.is_some())
        .collect()
}

/// 收集某些键下面的所有字符串（`runs-on`、`matrix`、`tags`），判断是否用到高成本机器。
fn collect_runner_text(value: &Value, keys: &[&str], inside: bool, out: &mut String) {
    match value {
        Value::String(s) if inside => {
            out.push_str(&s.to_ascii_lowercase());
            out.push(' ');
        }
        Value::Sequence(items) => items
            .iter()
            .for_each(|v| collect_runner_text(v, keys, inside, out)),
        Value::Mapping(map) => map.iter().for_each(|(k, v)| {
            let hit = inside || k.as_str().is_some_and(|k| keys.contains(&k));
            collect_runner_text(v, keys, hit, out);
        }),
        _ => {}
    }
}

pub fn is_costly(root: &Value, keys: &[&str]) -> bool {
    let mut text = String::new();
    collect_runner_text(root, keys, false, &mut text);
    c::COSTLY_RUNNER_MARKERS.iter().any(|m| text.contains(m))
}

pub fn parse_github(rel: &str, text: &str) -> CicdWorkflow {
    let root: Value = match serde_yaml::from_str(text) {
        Ok(v) => v,
        Err(e) => return yaml_error(rel, &e),
    };
    let Some(map) = root.as_mapping() else {
        return broken(rel, None, None);
    };
    let dispatch = trigger(get(map, KEY_ON), EVENT_DISPATCH);
    let inputs = dispatch
        .flatten()
        .and_then(Value::as_mapping)
        .map(|d| inputs_of(get(d, KEY_INPUTS), false))
        .unwrap_or_default();
    CicdWorkflow {
        id: file_name(rel),
        name: get(map, KEY_NAME)
            .and_then(scalar)
            .unwrap_or_else(|| file_name(rel)),
        path: rel.to_string(),
        dispatchable: dispatch.is_some(),
        inputs,
        spec_inputs: false,
        costly: get(map, KEY_JOBS).is_some_and(|j| is_costly(j, &[KEY_RUNS_ON, KEY_MATRIX])),
        pinned: false,
        alias: None,
        locally_modified: false,
        lint: lint::github(rel, map, text),
    }
}

/// GitLab：可能是多文档（`spec:` 头 + `---` + 正文）。
pub fn parse_gitlab(rel: &str, text: &str) -> CicdWorkflow {
    let mut docs: Vec<Value> = Vec::new();
    for doc in serde_yaml::Deserializer::from_str(text) {
        match serde::Deserialize::deserialize(doc) {
            Ok(v) => docs.push(v),
            Err(e) => return yaml_error(rel, &e),
        }
    }
    let header = docs
        .iter()
        .filter_map(Value::as_mapping)
        .find_map(|m| get(m, KEY_SPEC).and_then(Value::as_mapping).cloned());
    let body = docs
        .iter()
        .filter_map(Value::as_mapping)
        .find(|m| get(m, KEY_SPEC).is_none())
        .cloned()
        .unwrap_or_default();
    let spec_inputs = header.as_ref().and_then(|h| get(h, KEY_INPUTS)).is_some();
    let inputs = match &header {
        Some(h) if spec_inputs => inputs_of(get(h, KEY_INPUTS), false),
        _ => inputs_of(get(&body, KEY_VARIABLES), true),
    };
    let jobs: Mapping = body
        .iter()
        .filter(|(k, _)| {
            k.as_str().is_some_and(|k| {
                !GITLAB_RESERVED.contains(&k) && !k.starts_with(GITLAB_HIDDEN_PREFIX)
            })
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let costly = is_costly(&Value::Mapping(jobs.clone()), &[KEY_TAGS]);
    CicdWorkflow {
        id: rel.to_string(),
        name: file_name(rel),
        path: rel.to_string(),
        dispatchable: true,
        inputs,
        spec_inputs,
        costly,
        pinned: false,
        alias: None,
        locally_modified: false,
        lint: lint::gitlab(rel, &jobs),
    }
}

#[cfg(test)]
#[path = "workflows_tests.rs"]
mod tests;
