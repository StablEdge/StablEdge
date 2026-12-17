//! 带本人身份（identity_bearing）的 CLI / 远程 MCP：规则表与命令判定（0.4.7 P3，方案 §3 / §A8）。
//!
//! 规则是数据：`identity_rules.json` 编进宿主（程序名、包名、禁用 / 写子命令前缀、参数级 HTTP 规则、
//! 写动词、换身份用的环境变量、远程 MCP 的 URL 前缀与写 / 禁用工具）。这里只有通用判定，不写供应商分支。
//! sidecar 镜像在 `python/app/cli/identity_rules.py` + `identity_classify.py`，两边共用
//! `identity_rules_vectors.json` 这组向量。推荐目录（`cli/catalog/data`）只给 `identity_bearing`，
//! 写 / 禁用规则唯一来源是本表；两边条目按 id 一一对应（`catalog_tests` 守着）。
//!
//! 判定口径（宁可误拦）：
//! - 命令按 `; | & 换行` 切段、按引号切词（引号不配对就去掉引号按空白切）；**任何一个词**的程序名
//!   （去路径、小写、去 `.exe/.cmd/.bat/.ps1/.com/.js`）或包名（`pkg` / `pkg@版本`）命中条目即算命中，
//!   带空白的词（`pwsh -c "…"`、`cmd /c "…"`）当一条命令再判一次；结构化没认出、但按标点硬切能认出
//!   程序名的，按写处理。
//! - 命中后：子命令前缀在开头且旗标齐全 → `Denied`；同样的前缀出现在别处（前面有带值的全局参数等）
//!   → `Write`（弹卡）；命中写前缀 / HTTP 写参数 / 写动词 / 换身份变量 → `Write`；其余 → `Read`。

use serde::Deserialize;
use std::sync::LazyLock;

const RULES_JSON: &str = include_str!("identity_rules.json");
pub const KIND_CLI: &str = "cli";
pub const KIND_REMOTE_MCP: &str = "remote_mcp";
const PROGRAM_SUFFIXES: &[&str] = &[".exe", ".cmd", ".bat", ".ps1", ".com", ".js"];
const SEGMENT_SEPARATORS: &[char] = &[';', '|', '&', '\n', '\r'];
pub(super) const TOKEN_TRIM: &[char] = &[
    '(', ')', '[', ']', '{', '}', '$', '`', ';', ',', '<', '>', '"', '\'',
];
const RAW_SPLIT: &[char] = &[
    ';', '&', '|', '(', ')', '<', '>', '{', '}', '`', ',', '=', '$', '"', '\'',
];
const NESTED_DEPTH_MAX: usize = 3;
pub(super) const FLAG_PREFIX: char = '-';
pub(super) const LONG_FLAG_PREFIX: &str = "--";
pub(super) const FLAG_VALUE_SEPARATOR: char = '=';
pub(super) const SHORTCUT_PREFIX: char = '+';
pub(super) const VERB_SEPARATOR: char = '-';
pub(super) const PATH_SEPARATOR: char = '/';
const PACKAGE_VERSION_SEPARATOR: char = '@';
pub(super) const HTTP_METHODS: &[&str] =
    &["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];

/// 判定结果，按严重程度排序（取一条命令里各段的最大值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verdict {
    /// 没碰带身份的 CLI。
    None,
    /// 只读：本机会话直接跑。
    Read,
    /// 写：本机会话弹确认卡（sidecar 负责）。
    Write,
    /// 禁用子命令：宿主直接拒绝。
    Denied,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::None => "none",
            Verdict::Read => "read",
            Verdict::Write => "write",
            Verdict::Denied => "denied",
        }
    }

    pub fn hit(self) -> bool {
        self != Verdict::None
    }
}

#[derive(Debug, Deserialize)]
pub struct RulesFile {
    pub entries: Vec<RuleEntry>,
}

#[derive(Debug, Deserialize)]
pub struct RuleEntry {
    pub id: String,
    pub kind: String,
    pub identity_bearing: bool,
    #[serde(default)]
    pub programs: Vec<String>,
    #[serde(default)]
    pub packages: Vec<String>,
    #[serde(default)]
    pub url_prefixes: Vec<String>,
    #[serde(default)]
    pub identity_env: Vec<String>,
    #[serde(default)]
    pub denied: Vec<Rule>,
    #[serde(default)]
    pub write: Vec<Rule>,
    #[serde(default)]
    pub write_verbs: Vec<String>,
    /// 远程 MCP：本机会话里要确认的工具。
    #[serde(default)]
    pub write_tools: Vec<ToolRule>,
    /// 远程 MCP：一律不许调的工具。
    #[serde(default)]
    pub denied_tools: Vec<ToolRule>,
}

/// 远程 MCP 的一条工具规则（工具名按 `tools/list` 里的名字，比较时不分大小写）。
#[derive(Debug, Deserialize)]
pub struct ToolRule {
    pub tool: String,
}

#[derive(Debug, Deserialize)]
pub struct Rule {
    #[serde(default)]
    pub prefix: Vec<String>,
    #[serde(default)]
    pub with_flags: Vec<String>,
    #[serde(default)]
    pub http_api: Option<HttpApi>,
}

/// 通用 HTTP 子命令（`glab api` 一类）的参数级规则（§A8）。
#[derive(Debug, Deserialize)]
pub struct HttpApi {
    pub method_flags: Vec<String>,
    #[serde(default)]
    pub method_positional: bool,
    pub read_methods: Vec<String>,
    pub body_flags: Vec<String>,
    #[serde(default)]
    pub graphql_endpoints: Vec<String>,
    #[serde(default)]
    pub graphql_write_keyword: String,
    /// 显式切实例 / 切身份的参数（`--hostname`）：凭据身份跟着变，一律按写确认。
    #[serde(default)]
    pub identity_flags: Vec<String>,
}

static RULES: LazyLock<RulesFile> = LazyLock::new(|| {
    serde_json::from_str(RULES_JSON)
        .expect("cli/identity_rules.json 是编进宿主的常量，单测保证可解析")
});

pub fn rules() -> &'static RulesFile {
    &RULES
}

fn cli_entries() -> impl Iterator<Item = &'static RuleEntry> {
    rules()
        .entries
        .iter()
        .filter(|entry| entry.identity_bearing && entry.kind == KIND_CLI)
}

/// 登记表别名：用户把带身份的 CLI 以别的名字登记时（shim 名就是登记名），这个名字也算它。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alias {
    pub name: String,
    pub entry_id: String,
}

/// 去路径、小写、去可执行后缀。
pub fn normalize_program(word: &str) -> String {
    let base = word
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(word)
        .to_lowercase();
    let stripped = PROGRAM_SUFFIXES
        .iter()
        .find_map(|suffix| base.strip_suffix(suffix))
        .map(str::to_owned);
    stripped.unwrap_or(base)
}

fn is_package_word(lower: &str, package: &str) -> bool {
    lower == package
        || lower
            .strip_prefix(package)
            .is_some_and(|rest| rest.starts_with(PACKAGE_VERSION_SEPARATOR))
}

fn entry_for_word(word: &str, aliases: &[Alias]) -> Option<&'static RuleEntry> {
    let cleaned = word.trim_matches(TOKEN_TRIM);
    if cleaned.is_empty() {
        return None;
    }
    let lower = cleaned.to_lowercase();
    let program = normalize_program(cleaned);
    cli_entries()
        .find(|entry| {
            entry.programs.contains(&program)
                || entry.packages.iter().any(|p| is_package_word(&lower, p))
        })
        .or_else(|| {
            let alias = aliases.iter().find(|a| a.name.to_lowercase() == program)?;
            cli_entries().find(|entry| entry.id == alias.entry_id)
        })
}

/// 登记表条目（名字 / 绝对路径 / npx spec）是不是带身份的 CLI；返回规则条目 id。
pub fn entry_of_registered(
    name: &str,
    path: Option<&str>,
    npx_spec: Option<&str>,
) -> Option<&'static str> {
    [Some(name), path, npx_spec]
        .into_iter()
        .flatten()
        .find_map(|word| entry_for_word(word, &[]))
        .map(|entry| entry.id.as_str())
}

/// 按规则条目 id 判一组已切好的参数（不含程序名）；没有这个 CLI 条目为 `None`。
/// 推荐目录校验自己会跑的登录 / 状态命令用，口径与执行闸门一致。
pub fn judge_argv(entry_id: &str, argv: &[String]) -> Verdict {
    cli_entries()
        .find(|entry| entry.id == entry_id)
        .map_or(Verdict::None, |entry| {
            super::identity_judge::judge(entry, argv, &argv.join(" "))
        })
}

/// 内置规则判一条命令。
pub fn classify(command: &str) -> Verdict {
    classify_with(command, &[])
}

/// 带登记表别名判一条命令。
pub fn classify_with(command: &str, aliases: &[Alias]) -> Verdict {
    let structured = classify_depth(command, command, aliases, 0);
    if structured.hit() {
        return structured;
    }
    let raw_hit = command
        .split(|c: char| c.is_whitespace() || RAW_SPLIT.contains(&c))
        .any(|token| entry_for_word(token, aliases).is_some());
    if raw_hit {
        Verdict::Write
    } else {
        Verdict::None
    }
}

fn classify_depth(command: &str, root: &str, aliases: &[Alias], depth: usize) -> Verdict {
    let mut verdict = Verdict::None;
    for segment in command.split(SEGMENT_SEPARATORS) {
        let words = super::identity_judge::split_words(segment);
        for (index, word) in words.iter().enumerate() {
            if depth < NESTED_DEPTH_MAX && word.contains(char::is_whitespace) {
                verdict = verdict.max(classify_depth(word, root, aliases, depth + 1));
                continue;
            }
            if let Some(entry) = entry_for_word(word, aliases) {
                verdict = verdict.max(super::identity_judge::judge(
                    entry,
                    &words[index + 1..],
                    root,
                ));
            }
        }
    }
    verdict
}

/// 远程 MCP 服务器（URL 或 stdio 桥接的参数里带地址）是不是带本人身份。
/// TODO(P2b)：`McpServerDraft.catalog_id` 落地后按目录 id 判定，URL 只作兜底。
pub fn mcp_identity_bearing(url: Option<&str>, args: &[String]) -> bool {
    let prefixes: Vec<String> = rules()
        .entries
        .iter()
        .filter(|entry| entry.identity_bearing && entry.kind == KIND_REMOTE_MCP)
        .flat_map(|entry| entry.url_prefixes.iter().map(|p| p.to_lowercase()))
        .collect();
    url.into_iter()
        .chain(args.iter().map(String::as_str))
        .map(|text| {
            format!(
                "{}{PATH_SEPARATOR}",
                text.trim().to_lowercase().trim_end_matches(PATH_SEPARATOR)
            )
        })
        .any(|text| prefixes.iter().any(|prefix| text.contains(prefix.as_str())))
}

/// 远程 MCP 条目（按规则条目 id）的一个工具：`denied_tools` → `Denied`，`write_tools` → `Write`，
/// 其余 → `Read`；不是带身份的远程 MCP 条目 → `None`。
/// 写工具的确认卡还没接（P2b 的 `catalog_id` 落地后接），目前只有单测在用。
#[cfg_attr(not(test), allow(dead_code))]
pub fn mcp_tool_verdict(entry_id: &str, tool: &str) -> Verdict {
    let Some(entry) = rules().entries.iter().find(|entry| {
        entry.identity_bearing && entry.kind == KIND_REMOTE_MCP && entry.id == entry_id
    }) else {
        return Verdict::None;
    };
    let named = |rules: &[ToolRule]| {
        rules
            .iter()
            .any(|rule| rule.tool.eq_ignore_ascii_case(tool))
    };
    if named(&entry.denied_tools) {
        Verdict::Denied
    } else if named(&entry.write_tools) {
        Verdict::Write
    } else {
        Verdict::Read
    }
}

#[cfg(test)]
#[path = "identity_rules_tests.rs"]
mod tests;
