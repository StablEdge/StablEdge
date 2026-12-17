//! AI 起草的辅助：敏感文件判断、截断、仓库提交规范摘录、最近提交主题（风格参考）。

use std::io::Read;
use std::path::Path;

use serde::Serialize;

use crate::git_status::exec::DEFAULT_TIMEOUT;

use super::auth_env::RepoCtx;
use super::codes;
use super::suggest_constants as gc;

/// 一段仓库提交规范摘录。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(super) struct ConventionExcerpt {
    pub source: String,
    pub text: String,
}

/// 命中敏感规则的文件只发文件名，不发内容（`.env`、`*.pem`、`*.key` 等）。
pub(super) fn is_sensitive(rel_path: &str) -> bool {
    let name = rel_path
        .rsplit('/')
        .next()
        .unwrap_or(rel_path)
        .to_ascii_lowercase();
    gc::SENSITIVE_NAMES.contains(&name.as_str())
        || gc::SENSITIVE_PREFIXES.iter().any(|p| name.starts_with(p))
        || gc::SENSITIVE_SUFFIXES.iter().any(|s| name.ends_with(s))
        || gc::SENSITIVE_KEYWORDS.iter().any(|k| name.contains(k))
}

/// 按字符截断，截断时追加标记；返回是否发生了截断。
pub(super) fn truncate_chars(text: &str, max: usize) -> (String, bool) {
    match text.char_indices().nth(max) {
        Some((cut, _)) => (format!("{}{}", &text[..cut], gc::TRUNCATED_MARKER), true),
        None => (text.to_string(), false),
    }
}

/// 读取文件开头至多 `max` 字节；读不到时返回 `None`。
pub(super) fn read_head(path: &Path, max: u64) -> Option<Vec<u8>> {
    let file = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(max).read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// 摘取文档里与提交相关的行（命中关键词的行及上下文）。
fn excerpt_lines(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut keep = vec![false; lines.len()];
    for (i, line) in lines.iter().enumerate() {
        let lower = line.to_lowercase();
        if gc::CONVENTION_KEYWORDS.iter().any(|k| lower.contains(k)) {
            let start = i.saturating_sub(gc::CONVENTION_CONTEXT_LINES);
            let end = (i + gc::CONVENTION_CONTEXT_LINES + 1).min(lines.len());
            keep[start..end].iter_mut().for_each(|k| *k = true);
        }
    }
    lines
        .iter()
        .zip(keep)
        .filter_map(|(line, k)| k.then_some(*line))
        .collect::<Vec<_>>()
        .join("\n")
}

fn read_text(path: &Path) -> Option<String> {
    let bytes = read_head(path, gc::CONVENTION_READ_MAX_BYTES)?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// 仓库里的提交规范：commitlint 配置全文、贡献 / Agent 文档里的相关段落。
pub(super) fn conventions(root: &Path) -> Vec<ConventionExcerpt> {
    let mut out = Vec::new();
    let mut push = |source: &str, text: String| {
        let text = text.trim();
        if !text.is_empty() {
            out.push(ConventionExcerpt {
                source: source.to_string(),
                text: truncate_chars(text, gc::CONVENTION_MAX_CHARS).0,
            });
        }
    };
    if let Some((name, text)) = gc::COMMITLINT_FILES
        .iter()
        .find_map(|name| read_text(&root.join(name)).map(|t| (*name, t)))
    {
        push(name, text);
    }
    for name in gc::CONVENTION_DOCS {
        if let Some(text) = read_text(&root.join(name)) {
            push(name, excerpt_lines(&text));
        }
    }
    out
}

/// `git log` 的提交主题（每行一条）；失败时返回空列表。
pub(super) async fn log_subjects(ctx: &RepoCtx, count: &str, range: Option<&str>) -> Vec<String> {
    let mut args = vec![
        gc::ARG_LOG,
        gc::ARG_NO_MERGES,
        gc::ARG_SUBJECT_FORMAT,
        gc::ARG_MAX_COUNT,
        count,
    ];
    if let Some(range) = range {
        args.push(range);
    }
    match ctx
        .run(&args, DEFAULT_TIMEOUT, codes::SUGGEST_FAILED, gc::ARG_LOG)
        .await
    {
        Ok(out) if out.exit_code == Some(0) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_files_are_recognized() {
        for path in [
            ".env",
            "config/.env.local",
            "certs/server.PEM",
            "deploy/id_ed25519",
            "app/secrets.json",
            "aws/credentials",
        ] {
            assert!(is_sensitive(path), "{path}");
        }
        for path in ["src/env.ts", "README.md", "src/keyboard.rs"] {
            assert!(!is_sensitive(path), "{path}");
        }
    }

    #[test]
    fn truncates_on_char_boundary() {
        let (text, cut) = truncate_chars("中文内容很长", 2);
        assert!(cut);
        assert!(text.starts_with("中文"));
        assert!(text.ends_with(gc::TRUNCATED_MARKER));
        assert_eq!(truncate_chars("short", 10), ("short".to_string(), false));
    }

    #[test]
    fn conventions_pick_commitlint_and_commit_sections() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("commitlint.config.js"),
            "module.exports = { extends: ['@commitlint/config-conventional'] };",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("AGENTS.md"),
            "# Title\nunrelated\nmore\nother\nfiller\n提交信息格式：feat(scope): 中文\nend\n",
        )
        .unwrap();
        let found = conventions(dir.path());
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].source, "commitlint.config.js");
        assert!(found[1].text.contains("feat(scope)"));
        assert!(!found[1].text.contains("# Title"));
    }
}
