//! 结构化检索的 rg 参数构建（唯一来源——本地/远端 rg 执行都调这里，避免
//! 参数规则在两个分流分支里各写一份、逐渐漂移）。

use super::constants::{DEFAULT_EXCLUDES, MAX_CONTEXT, MAX_MATCHES_PER_FILE};
use super::types::WorkspaceSearchRequest;

const FLAG_JSON: &str = "--json";
const FLAG_CONTEXT: &str = "--context";
const FLAG_FIXED_STRINGS: &str = "--fixed-strings";
const FLAG_IGNORE_CASE: &str = "--ignore-case";
const FLAG_CASE_SENSITIVE: &str = "--case-sensitive";
const FLAG_WORD_REGEXP: &str = "--word-regexp";
const FLAG_GLOB: &str = "--glob";
const FLAG_MAX_COUNT: &str = "--max-count";
const FLAG_FILES: &str = "--files";
const FLAG_NO_MESSAGES: &str = "--no-messages";

fn negate_glob(pattern: &str) -> String {
    if let Some(stripped) = pattern.strip_prefix('!') {
        format!("!{stripped}")
    } else {
        format!("!{pattern}")
    }
}

fn push_glob_filters(args: &mut Vec<String>, include: &[String], exclude: &[String]) {
    for pattern in DEFAULT_EXCLUDES {
        args.push(FLAG_GLOB.to_string());
        args.push(negate_glob(pattern));
    }
    for pattern in exclude.iter().filter(|p| !p.trim().is_empty()) {
        args.push(FLAG_GLOB.to_string());
        args.push(negate_glob(pattern));
    }
    for pattern in include.iter().filter(|p| !p.trim().is_empty()) {
        args.push(FLAG_GLOB.to_string());
        args.push(pattern.clone());
    }
}

/// 内容检索参数：`rg --json ... <query> <root>`。
pub fn build_content_args(req: &WorkspaceSearchRequest, root: &str) -> Vec<String> {
    let mut args = vec![FLAG_NO_MESSAGES.to_string(), FLAG_JSON.to_string()];

    let context = req.context.min(MAX_CONTEXT);
    args.push(FLAG_CONTEXT.to_string());
    args.push(context.to_string());

    if !req.regex {
        args.push(FLAG_FIXED_STRINGS.to_string());
    }
    if req.case_sensitive {
        args.push(FLAG_CASE_SENSITIVE.to_string());
    } else {
        args.push(FLAG_IGNORE_CASE.to_string());
    }
    if req.whole_word {
        args.push(FLAG_WORD_REGEXP.to_string());
    }

    args.push(FLAG_MAX_COUNT.to_string());
    args.push(MAX_MATCHES_PER_FILE.to_string());

    push_glob_filters(&mut args, &req.include, &req.exclude);

    args.push(req.query.clone());
    args.push(root.to_string());
    args
}

/// 文件名检索参数：`rg --files ...  <root>`（rg 不支持对文件名做正则/大小写
/// 过滤，命中过滤在 Rust 侧用 [`super::name_match`] 完成）。
pub fn build_files_args(req: &WorkspaceSearchRequest, root: &str) -> Vec<String> {
    let mut args = vec![FLAG_NO_MESSAGES.to_string(), FLAG_FILES.to_string()];
    push_glob_filters(&mut args, &req.include, &req.exclude);
    args.push(root.to_string());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(overrides: impl FnOnce(&mut WorkspaceSearchRequest)) -> WorkspaceSearchRequest {
        let mut r = WorkspaceSearchRequest {
            search_id: "s1".into(),
            mode: "content".into(),
            query: "needle".into(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
            include: Vec::new(),
            exclude: Vec::new(),
            context: 0,
            limit: 0,
            workspace_uuid: None,
        };
        overrides(&mut r);
        r
    }

    #[test]
    fn content_args_include_json_and_default_excludes() {
        let r = req(|_| {});
        let args = build_content_args(&r, "/root");

        assert!(args.contains(&"--json".to_string()));
        assert!(args.contains(&"--fixed-strings".to_string()));
        assert!(args.contains(&"--ignore-case".to_string()));
        assert!(args
            .windows(2)
            .any(|w| w == ["--glob".to_string(), "!.git".to_string()]));
        assert!(args
            .windows(2)
            .any(|w| w == ["--glob".to_string(), "!node_modules".to_string()]));
        assert!(args.ends_with(&["needle".to_string(), "/root".to_string()]));
    }

    #[test]
    fn content_args_respect_regex_case_and_word_flags() {
        let r = req(|r| {
            r.regex = true;
            r.case_sensitive = true;
            r.whole_word = true;
        });
        let args = build_content_args(&r, "/root");

        assert!(!args.contains(&"--fixed-strings".to_string()));
        assert!(args.contains(&"--case-sensitive".to_string()));
        assert!(!args.contains(&"--ignore-case".to_string()));
        assert!(args.contains(&"--word-regexp".to_string()));
    }

    #[test]
    fn content_args_add_user_include_and_exclude_globs() {
        let r = req(|r| {
            r.include = vec!["*.rs".to_string()];
            r.exclude = vec!["*.min.js".to_string()];
        });
        let args = build_content_args(&r, "/root");

        assert!(args
            .windows(2)
            .any(|w| w == ["--glob".to_string(), "*.rs".to_string()]));
        assert!(args
            .windows(2)
            .any(|w| w == ["--glob".to_string(), "!*.min.js".to_string()]));
    }

    /// 转出的检索条件逐字段对应，不带请求标识、工作区定位和上下文行数。
    #[test]
    fn request_converts_to_criteria_field_by_field() {
        use crate::workspace_search::types::WorkspaceSearchCriteria;

        let r = req(|r| {
            r.mode = "files".into();
            r.case_sensitive = true;
            r.whole_word = true;
            r.regex = true;
            r.include = vec!["*.rs".to_string()];
            r.exclude = vec!["target".to_string()];
            r.context = 3;
            r.limit = 7;
            r.workspace_uuid = Some("ws-1".into());
        });
        assert_eq!(
            r.criteria(),
            WorkspaceSearchCriteria {
                mode: "files".into(),
                query: "needle".into(),
                case_sensitive: true,
                whole_word: true,
                regex: true,
                include: vec!["*.rs".to_string()],
                exclude: vec!["target".to_string()],
                limit: 7,
            }
        );
    }

    #[test]
    fn files_args_use_files_flag_without_query() {
        let r = req(|_| {});
        let args = build_files_args(&r, "/root");

        assert!(args.contains(&"--files".to_string()));
        assert!(!args.contains(&"needle".to_string()));
        assert!(args.ends_with(&["/root".to_string()]));
    }
}
