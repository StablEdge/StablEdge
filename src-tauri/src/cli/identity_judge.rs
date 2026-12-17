//! 带身份 CLI 判定的切词与命中后的判读 / 写 / 禁用（[`super::identity_rules`] 的后半段）。
//!
//! - [`split_words`]：一段命令按引号切词；引号不配对就去掉引号按空白切；
//! - `args`：命中词之后的原始词（引号已去掉）；禁用旗标只认这一层，免得消息正文里的 `-y` 被硬拒。
//! - `tokens`：把带空白的词再按空白摊开、去掉包裹标点（`Start-Process x -ArgumentList "im +send"`
//!   一类也认得出子命令）；写判定（前缀、HTTP 参数、写动词）用这一层，宁可误拦。

use super::identity_rules::{
    HttpApi, Rule, RuleEntry, Verdict, FLAG_PREFIX, FLAG_VALUE_SEPARATOR, HTTP_METHODS,
    LONG_FLAG_PREFIX, PATH_SEPARATOR, SHORTCUT_PREFIX, TOKEN_TRIM, VERB_SEPARATOR,
};

/// 单字母短旗标（`-X`、`-f`）的长度：可以把值直接粘在后面（`-XPOST`、`-fkey=v`）。
const SHORT_FLAG_LEN: usize = 2;
const QUOTES: &[char] = &['"', '\''];

/// 按引号切词；引号不配对返回 `None`。
fn quoted_words(segment: &str) -> Option<Vec<String>> {
    let (mut words, mut current) = (Vec::new(), String::new());
    let (mut quote, mut has_word): (Option<char>, bool) = (None, false);
    for ch in segment.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if QUOTES.contains(&ch) => {
                quote = Some(ch);
                has_word = true;
            }
            None if ch.is_whitespace() => {
                if has_word {
                    words.push(std::mem::take(&mut current));
                    has_word = false;
                }
            }
            None => {
                current.push(ch);
                has_word = true;
            }
        }
    }
    if quote.is_some() {
        return None;
    }
    if has_word {
        words.push(current);
    }
    Some(words)
}

pub(super) fn split_words(segment: &str) -> Vec<String> {
    quoted_words(segment).unwrap_or_else(|| {
        segment
            .split_whitespace()
            .map(|word| word.replace(QUOTES, ""))
            .filter(|word| !word.is_empty())
            .collect()
    })
}

fn flatten(args: &[String]) -> Vec<String> {
    args.iter()
        .flat_map(|word| word.split_whitespace())
        .map(|token| token.trim_matches(TOKEN_TRIM))
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .collect()
}

fn is_short_flag(flag: &str) -> bool {
    flag.len() == SHORT_FLAG_LEN
        && flag.starts_with(FLAG_PREFIX)
        && !flag.starts_with(LONG_FLAG_PREFIX)
}

/// `token` 是 `flag=值`，或短旗标粘值（`-XPOST`）时取出值。
fn glued_value<'a>(token: &'a str, flag: &str) -> Option<&'a str> {
    if let Some(value) = token
        .strip_prefix(flag)
        .and_then(|rest| rest.strip_prefix(FLAG_VALUE_SEPARATOR))
    {
        return Some(value);
    }
    if is_short_flag(flag) && !token.starts_with(LONG_FLAG_PREFIX) && token.len() > SHORT_FLAG_LEN {
        return token.strip_prefix(flag);
    }
    None
}

fn names_flag(token: &str, flag: &str, glued: bool) -> bool {
    token == flag
        || token
            .strip_prefix(flag)
            .is_some_and(|rest| rest.starts_with(FLAG_VALUE_SEPARATOR))
        || (glued && glued_value(token, flag).is_some())
}

fn has_flag<S: AsRef<str>>(words: &[S], flags: &[String], glued: bool) -> bool {
    words.iter().any(|word| {
        flags
            .iter()
            .any(|flag| names_flag(word.as_ref(), flag, glued))
    })
}

fn lower_prefix(rule: &Rule) -> Vec<String> {
    rule.prefix
        .iter()
        .map(|token| token.to_lowercase())
        .collect()
}

fn starts_with(positionals: &[String], prefix: &[String]) -> bool {
    positionals.len() >= prefix.len() && positionals[..prefix.len()] == *prefix
}

/// 前缀在位置参数里连续出现的第一个下标；空前缀为 0。
fn find_run(positionals: &[String], prefix: &[String]) -> Option<usize> {
    if prefix.is_empty() {
        return Some(0);
    }
    positionals
        .windows(prefix.len())
        .position(|window| window == prefix)
}

fn is_read_method(api: &HttpApi, value: &str) -> bool {
    api.read_methods
        .iter()
        .any(|method| method.eq_ignore_ascii_case(value))
}

/// 显式方法不是只读的、带请求体 / 字段、带换身份参数、GraphQL 里出现 mutation：都算写。
fn http_api_writes(api: &HttpApi, after: &[String], tokens: &[String]) -> bool {
    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index].as_str();
        for flag in &api.method_flags {
            if let Some(value) = glued_value(token, flag) {
                if !is_read_method(api, value) {
                    return true;
                }
            } else if token == flag {
                match tokens.get(index + 1) {
                    Some(value) if !value.starts_with(FLAG_PREFIX) => {
                        if !is_read_method(api, value) {
                            return true;
                        }
                    }
                    _ => return true,
                }
            }
        }
        let flag_hit = |flags: &[String]| flags.iter().any(|flag| names_flag(token, flag, true));
        if flag_hit(&api.body_flags[..]) || flag_hit(&api.identity_flags[..]) {
            return true;
        }
        index += 1;
    }
    if api.method_positional {
        let method = after.first().map(|m| m.to_uppercase());
        match method {
            Some(method) if HTTP_METHODS.contains(&method.as_str()) => {
                if !is_read_method(api, &method) {
                    return true;
                }
            }
            _ => return true,
        }
    }
    let keyword = api.graphql_write_keyword.to_lowercase();
    let graphql = after.iter().any(|token| {
        api.graphql_endpoints.iter().any(|endpoint| {
            let endpoint = endpoint.to_lowercase();
            *token == endpoint || token.ends_with(&format!("{PATH_SEPARATOR}{endpoint}"))
        })
    });
    graphql
        && !keyword.is_empty()
        && tokens
            .iter()
            .any(|token| token.to_lowercase().contains(&keyword))
}

fn is_write_verb(entry: &RuleEntry, token: &str) -> bool {
    let bare = token.trim_start_matches(SHORTCUT_PREFIX);
    let head = bare.split(VERB_SEPARATOR).next().unwrap_or(bare);
    entry
        .write_verbs
        .iter()
        .any(|verb| verb == bare || verb == head)
}

/// 命中条目后的判定；`root` 是整条原始命令（看换身份的环境变量）。
pub(super) fn judge(entry: &RuleEntry, args: &[String], root: &str) -> Verdict {
    let tokens = flatten(args);
    let positionals: Vec<String> = tokens
        .iter()
        .filter(|token| !token.starts_with(FLAG_PREFIX))
        .map(|token| token.to_lowercase())
        .collect();
    let mut verdict = Verdict::Read;
    for rule in &entry.denied {
        let prefix = lower_prefix(rule);
        let strict_flags = rule.with_flags.is_empty() || has_flag(args, &rule.with_flags, false);
        let loose_flags =
            rule.with_flags.is_empty() || has_flag(&tokens[..], &rule.with_flags, false);
        if prefix.is_empty() && rule.with_flags.is_empty() {
            continue;
        }
        if starts_with(&positionals, &prefix) && strict_flags {
            return Verdict::Denied;
        }
        if find_run(&positionals, &prefix).is_some() && loose_flags {
            verdict = Verdict::Write;
        }
    }
    if verdict == Verdict::Write {
        return verdict;
    }
    for rule in &entry.write {
        let prefix = lower_prefix(rule);
        let Some(at) = find_run(&positionals, &prefix) else {
            continue;
        };
        if !rule.with_flags.is_empty() && !has_flag(&tokens[..], &rule.with_flags, true) {
            continue;
        }
        match &rule.http_api {
            None => return Verdict::Write,
            Some(api) if http_api_writes(api, &positionals[at + prefix.len()..], &tokens) => {
                return Verdict::Write
            }
            Some(_) => {}
        }
    }
    if positionals.iter().any(|token| is_write_verb(entry, token)) {
        return Verdict::Write;
    }
    let upper = root.to_uppercase();
    if entry
        .identity_env
        .iter()
        .any(|name| upper.contains(&name.to_uppercase()))
    {
        return Verdict::Write;
    }
    Verdict::Read
}
