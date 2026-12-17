//! `stabledge exec` 的参数（对齐稿 v1.1 §4.1）。没有「全部允许」「跳过审批」一类开关。
//!
//! ```text
//! stabledge exec [选项] [--] "问题"     问题也可以从 stdin 读：写 - ，或不给问题且 stdin 不是终端
//! ```
//! 选项认 `--name value` 和 `--name=value` 两种写法；`--` 之后全当问题。未知选项、缺值、取值不在表里
//! 都是参数错误（退出码 2）。

use std::path::PathBuf;
use std::time::Duration;

use super::super::{DEFAULT_MODE, MODES};

const CWD: &str = "--cwd";
const THREAD: &str = "--thread";
const MODE: &str = "--mode";
const MODEL: &str = "--model";
const EFFORT: &str = "--effort";
const IMAGE: &str = "--image";
const OUTPUT: &str = "--output";
const TIMEOUT: &str = "--timeout";
const PROFILE: &str = "--profile";
const NO_SPAWN: &str = "--no-spawn";
const VERBOSE: &str = "-v";
const HELP: [&str; 2] = ["--help", "-h"];
const END_OF_OPTIONS: &str = "--";
const STDIN_MARK: &str = "-";
/// 带值的选项。
const VALUED: [&str; 9] = [
    CWD, THREAD, MODE, MODEL, EFFORT, IMAGE, OUTPUT, TIMEOUT, PROFILE,
];
/// 一轮最多几张图（宿主同值；超了本地先拦）。
pub const MAX_IMAGES: usize = 10;
/// 无人值守档，从严到宽（同设置项 `cli_unattended_profile`）。
pub use crate::protocol::settings_write::UNATTENDED_PROFILES as PROFILES;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Text,
    Json,
    Jsonl,
}

impl Format {
    const NAMES: [(&'static str, Self); 3] = [
        ("text", Self::Text),
        ("json", Self::Json),
        ("jsonl", Self::Jsonl),
    ];

    fn parse(text: &str) -> Option<Self> {
        Self::NAMES
            .iter()
            .find(|(name, _)| *name == text)
            .map(|(_, format)| *format)
    }
}

/// 问题从哪来。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Question {
    Text(String),
    Stdin,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExecArgs {
    pub question: Question,
    pub cwd: Option<PathBuf>,
    pub thread: Option<String>,
    pub mode: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub images: Vec<PathBuf>,
    pub format: Format,
    /// `None` 为不限（`--timeout 0` 或没给）。
    pub timeout: Option<Duration>,
    pub profile: Option<String>,
    pub no_spawn: bool,
    pub verbose: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Parsed {
    /// 装箱：参数比 `Help` 大得多（clippy large_enum_variant）。
    Run(Box<ExecArgs>),
    Help,
}

/// 参数错误：语言键（`tui:exec.arg.*`）和插值。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArgError {
    pub key: &'static str,
    pub value: String,
}

fn error(key: &'static str, value: &str) -> ArgError {
    ArgError {
        key,
        value: value.to_owned(),
    }
}

/// 解析 `exec` 之后的参数。`stdin_is_terminal` 决定不给问题时是报错还是读 stdin。
pub fn parse(args: &[String], stdin_is_terminal: bool) -> Result<Parsed, ArgError> {
    let mut parsed = ExecArgs {
        question: Question::Stdin,
        cwd: None,
        thread: None,
        mode: DEFAULT_MODE.to_owned(),
        model: None,
        effort: None,
        images: Vec::new(),
        format: Format::Text,
        timeout: None,
        profile: None,
        no_spawn: false,
        verbose: false,
    };
    let mut words: Vec<String> = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == END_OF_OPTIONS {
            words.extend(iter.by_ref().cloned());
            break;
        }
        if HELP.contains(&arg.as_str()) {
            return Ok(Parsed::Help);
        }
        if arg == NO_SPAWN {
            parsed.no_spawn = true;
            continue;
        }
        if arg == VERBOSE {
            parsed.verbose = true;
            continue;
        }
        if arg == STDIN_MARK || !arg.starts_with('-') {
            words.push(arg.clone());
            continue;
        }
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) => (name, Some(value.to_owned())),
            None => (arg.as_str(), None),
        };
        if !VALUED.contains(&name) {
            return Err(error("tui:exec.arg.unknown", arg));
        }
        let value = match inline {
            Some(value) => value,
            None => iter
                .next()
                .cloned()
                .ok_or_else(|| error("tui:exec.arg.missingValue", name))?,
        };
        set(&mut parsed, name, value)?;
    }
    parsed.question = question(words, stdin_is_terminal)?;
    Ok(Parsed::Run(Box::new(parsed)))
}

fn set(parsed: &mut ExecArgs, name: &str, value: String) -> Result<(), ArgError> {
    let bad = |value: &str| error("tui:exec.arg.badValue", &format!("{name} {value}"));
    if value.trim().is_empty() {
        return Err(bad(&value));
    }
    match name {
        CWD => parsed.cwd = Some(PathBuf::from(value)),
        THREAD => parsed.thread = Some(value),
        MODE if MODES.contains(&value.as_str()) => parsed.mode = value,
        MODEL => parsed.model = Some(value),
        EFFORT => parsed.effort = Some(value),
        IMAGE if parsed.images.len() < MAX_IMAGES => parsed.images.push(PathBuf::from(value)),
        IMAGE => return Err(error("tui:exec.arg.tooManyImages", &MAX_IMAGES.to_string())),
        OUTPUT => parsed.format = Format::parse(&value).ok_or_else(|| bad(&value))?,
        TIMEOUT => {
            let seconds: u64 = value.trim().parse().map_err(|_| bad(&value))?;
            parsed.timeout = (seconds > 0).then(|| Duration::from_secs(seconds));
        }
        PROFILE if PROFILES.contains(&value.as_str()) => parsed.profile = Some(value),
        _ => return Err(bad(&value)),
    }
    Ok(())
}

/// 问题：单独一个 `-` 读 stdin；没有词时 stdin 不是终端也读 stdin；其余各词用空格连起来。
fn question(words: Vec<String>, stdin_is_terminal: bool) -> Result<Question, ArgError> {
    if words.len() == 1 && words[0] == STDIN_MARK {
        return Ok(Question::Stdin);
    }
    if words.is_empty() {
        if stdin_is_terminal {
            return Err(error("tui:exec.arg.missingQuestion", ""));
        }
        return Ok(Question::Stdin);
    }
    let text = words.join(" ");
    if text.trim().is_empty() {
        return Err(error("tui:exec.arg.missingQuestion", ""));
    }
    Ok(Question::Text(text))
}

/// `--profile` 比设置档严吗：`requested` 比 `setting` 宽时返回 `true`（按设置档跑，要写明）。
pub fn wider_than(requested: &str, setting: &str) -> bool {
    let rank = |profile: &str| PROFILES.iter().position(|item| *item == profile);
    matches!((rank(requested), rank(setting)), (Some(a), Some(b)) if a > b)
}

/// `--help` 里的用法行（文案键另给）。
pub fn usage(program: &str) -> String {
    format!(
        "{program} exec [{CWD} <dir>] [{THREAD} <id>] [{MODE} <{}>] [{MODEL} <key>] [{EFFORT} <id>] \
         [{IMAGE} <path>]... [{OUTPUT} text|json|jsonl] [{TIMEOUT} <seconds>] [{PROFILE} <{}>] \
         [{NO_SPAWN}] [{VERBOSE}] [--] <question|->",
        MODES.join("|"),
        PROFILES.join("|"),
    )
}

/// `--help` 里逐项说明：`(选项, 语言键)`。
pub const OPTION_HELP: [(&str, &str); 11] = [
    (CWD, "tui:exec.help.cwd"),
    (THREAD, "tui:exec.help.thread"),
    (MODE, "tui:exec.help.mode"),
    (MODEL, "tui:exec.help.model"),
    (EFFORT, "tui:exec.help.effort"),
    (IMAGE, "tui:exec.help.image"),
    (OUTPUT, "tui:exec.help.output"),
    (TIMEOUT, "tui:exec.help.timeout"),
    (PROFILE, "tui:exec.help.profile"),
    (NO_SPAWN, "tui:exec.help.noSpawn"),
    (VERBOSE, "tui:exec.help.verbose"),
];

#[cfg(test)]
#[path = "args_tests.rs"]
mod tests;
