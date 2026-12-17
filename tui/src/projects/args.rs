//! 本组命令的参数：拆词、选项、按序号 / 名字 / id 找项目和主机、提示里怎么引用。

use serde_json::Value;

use crate::protocol::projects::params;

/// 选项名。
pub(super) const FLAG_CONFIRM: &str = "--confirm";
pub(super) const FLAG_NAME: &str = "--name";
pub(super) const FLAG_KEY: &str = "--key";
pub(super) const FLAG_PASSWORD: &str = "--password";
/// 用密钥时弹掩码框输私钥口令。
pub(super) const FLAG_PASSPHRASE: &str = "--passphrase";
pub(super) const FLAG_SECRET_ENV: &str = "--secret-env";
pub(super) const FLAG_CLEAR: &str = "--clear";
pub(super) const FLAG_TARGET: &str = "--target";
pub(super) const FLAG_MEMBERS: &str = "--members";
pub(super) const FLAG_RESTORE_ARCHIVED: &str = "--restore-archived";
pub(super) const FLAG_PROVIDER: &str = "--provider";
pub(super) const FLAG_MODEL: &str = "--model";
pub(super) const FLAG_PERMISSION: &str = "--permission";
pub(super) const FLAG_FILES: &str = "--files";
pub(super) const FLAG_APPROVAL: &str = "--approval";
pub(super) const FLAG_PROXY: &str = "--proxy";

/// 不取值的选项（后面的词仍是普通参数）。
const BARE_FLAGS: [&str; 4] = [
    FLAG_PASSWORD,
    FLAG_PASSPHRASE,
    FLAG_CLEAR,
    FLAG_RESTORE_ARCHIVED,
];
/// 选项的前缀。
const FLAG_PREFIX: &str = "--";
/// 引号：包起来的算一个词（可以有空格，也可以是空串）。
const QUOTE: char = '"';
/// 项目名前可以带的 `@`（同 `/new @项目`）。
const NAME_SIGIL: char = '@';
/// 列表里的成员之间用逗号分（`--members a,b`）。
pub(super) const LIST_SEPARATOR: char = ',';
/// 开关选项的取值。
pub(super) const ON: &str = "on";
pub(super) const OFF: &str = "off";

/// 拆好的参数：普通词按顺序放在 `words`，选项和它的值放在 `flags`。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Opts {
    /// 原样的参数（提示「再输一遍哪条命令」时用）。
    pub(super) raw: String,
    pub(super) words: Vec<String>,
    flags: Vec<(String, Option<String>)>,
}

/// 按空白拆词；引号包起来的算一个词，引号本身去掉。
pub(super) fn tokens(args: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let (mut quoted, mut started) = (false, false);
    for c in args.chars() {
        match c {
            QUOTE => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    out.push(std::mem::take(&mut current));
                }
                started = false;
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        out.push(current);
    }
    out
}

impl Opts {
    pub(super) fn parse(args: &str) -> Self {
        let mut opts = Self {
            raw: args.trim().to_owned(),
            ..Self::default()
        };
        let mut words = tokens(args).into_iter().peekable();
        while let Some(word) = words.next() {
            if !word.starts_with(FLAG_PREFIX) {
                opts.words.push(word);
                continue;
            }
            let takes_value = !BARE_FLAGS.contains(&word.as_str());
            let value = match words.peek() {
                Some(next) if takes_value && !next.starts_with(FLAG_PREFIX) => words.next(),
                _ => None,
            };
            opts.flags.push((word, value));
        }
        opts
    }

    /// 第 `i` 个普通词。
    pub(super) fn word(&self, i: usize) -> Option<&str> {
        self.words.get(i).map(String::as_str)
    }

    /// 从第 `i` 个普通词起拼回一段（改名时名字可以有空格）。
    pub(super) fn rest(&self, i: usize) -> String {
        self.words.get(i..).unwrap_or_default().join(" ")
    }

    /// 给没给这个选项。
    pub(super) fn has(&self, name: &str) -> bool {
        self.flags.iter().any(|(flag, _)| flag == name)
    }

    /// 选项的值；没给选项、或给了没跟值时 `None`。
    pub(super) fn value(&self, name: &str) -> Option<&str> {
        self.flags
            .iter()
            .find(|(flag, _)| flag == name)
            .and_then(|(_, value)| value.as_deref())
    }

    /// 开关选项：`on` / `off`；没给 `None`，给了别的值 `Err`。
    pub(super) fn switch(&self, name: &str) -> Result<Option<bool>, ()> {
        match self.value(name) {
            None if !self.has(name) => Ok(None),
            Some(ON) => Ok(Some(true)),
            Some(OFF) => Ok(Some(false)),
            _ => Err(()),
        }
    }
}

/// 在一张列表里找参数指的那项：`1..=len` 的序号，或（去掉 `@` 后）名字、`id_key` 一字不差。
pub(super) fn pick<'a>(rows: &'a [Value], token: &str, id_key: &str) -> Option<&'a Value> {
    if let Ok(n) = token.parse::<usize>() {
        return n.checked_sub(1).and_then(|i| rows.get(i));
    }
    let name = token.strip_prefix(NAME_SIGIL).unwrap_or(token);
    let field = |row: &Value, key: &str| row.get(key).and_then(Value::as_str) == Some(name);
    rows.iter()
        .find(|row| field(row, id_key))
        .or_else(|| rows.iter().find(|row| field(row, params::NAME)))
}

/// 提示里要用户照抄的一个词：有空白或是空串就加引号。
pub(super) fn quoted(text: &str) -> String {
    if text.is_empty() || text.chars().any(char::is_whitespace) {
        format!("{QUOTE}{text}{QUOTE}")
    } else {
        text.to_owned()
    }
}

/// 应答里的字符串字段（缺了是空串）。
pub(super) fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}
