//! 授权了结（`*.oauth.completed`）与失败说明；CLI 的 Terminal 类登录（`run_yourself`）。

use serde_json::Value;

use super::{text, Domain};
use crate::msg::{string_pairs, RemoteError};
use crate::protocol::codes::OAUTH_FLOW_NOT_FOUND;

/// 失败了又没有文案时的说法。
const FAILED_CODE_KEY: &str = "tui:oauth.failedCode";
/// 这次授权宿主那头已经不在了（超时、取消、重启）：不管宿主怎么写，都叫用户重来。
const FLOW_GONE_KEY: &str = "tui:oauth.flowGone";
/// `cli.login.start` 的 Terminal 类应答：`{run_yourself: {program, args, command_line}}`。
const RUN_YOURSELF_FIELD: &str = "run_yourself";

/// 一次授权了结（`*.oauth.completed`）。
pub struct Completed {
    pub domain: Domain,
    pub flow_id: String,
    pub outcome: Result<(), RemoteError>,
}

/// 不是授权了结的推送、或没有 flow_id 时 `None`。失败的写法同桥的错误对象。
pub fn parse_completed(name: &str, data: &Value) -> Option<Completed> {
    let domain = Domain::of_event(name)?;
    let flow_id = text(data, "flow_id");
    if flow_id.is_empty() {
        return None;
    }
    let outcome = if data.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err(RemoteError {
            code: text(data, "error_code"),
            message: text(data, "message"),
            message_key: Some(text(data, "message_key")).filter(|k| !k.is_empty()),
            params: string_pairs(data.get("params")),
            retry_after_seconds: None,
            extra: Box::default(),
        })
    };
    Some(Completed {
        domain,
        flow_id,
        outcome,
    })
}

/// 失败的说明：授权已不在就叫用户重来；其余有文案用文案，没有就报错误码。
pub fn failure_text(error: &RemoteError) -> String {
    if error.code == OAUTH_FLOW_NOT_FOUND {
        return crate::i18n::t(FLOW_GONE_KEY);
    }
    match error.to_string() {
        text if text.is_empty() => crate::i18n::tf(FAILED_CODE_KEY, &[("code", &error.code)]),
        text => text,
    }
}

/// Terminal 类登录要用户自己在 shell 里跑的命令，**只用来显示，不执行**。
/// 宿主按本平台转义好的 `command_line` 优先；没给就把 program 和 args 用空格接起来。
pub fn run_yourself(v: &Value) -> Option<String> {
    let run = v.get(RUN_YOURSELF_FIELD)?;
    let line = text(run, "command_line");
    if !line.is_empty() {
        return Some(line);
    }
    let program = text(run, "program");
    if program.is_empty() {
        return None;
    }
    let args = run
        .get("args")
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    let parts: Vec<String> = std::iter::once(program)
        .chain(args.filter_map(Value::as_str).map(str::to_owned))
        .collect();
    Some(parts.join(" "))
}
