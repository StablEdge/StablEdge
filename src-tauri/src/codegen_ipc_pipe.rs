//! `codegen_ipc` 里宿主 ↔ sidecar 私有管道的生成段（对齐稿 v0.1 §1）。
//!
//! - Python：帧与流控数值、`kind`、字段名、管道方法名、错误码，全部生成（sidecar 两端都要用）。
//! - TS：只生成错误码 `SIDECAR_PIPE_ERROR`（前端不碰管道，只认错误码）。

use crate::ipc::{
    sidecar_pipe, sidecar_pipe_codes, sidecar_pipe_http, sidecar_pipe_session,
    sidecar_pipe_upstream,
};

use super::{emit_py_section, emit_ts_object};

const PY_PREFIX: &str = "SIDECAR_PIPE_";

/// 生成段：标题、名字前缀、条目。
type Section = (
    &'static str,
    &'static str,
    &'static [(&'static str, &'static str)],
);

const SECTIONS: &[Section] = &[
    (
        "Host ↔ sidecar private pipe: frame kinds",
        "KIND_",
        sidecar_pipe::kinds::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: JSON field names",
        "FIELD_",
        sidecar_pipe::fields::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: handshake field names",
        "FIELD_",
        sidecar_pipe_session::fields::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: built-in methods",
        "METHOD_",
        sidecar_pipe::methods::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: handshake notes",
        "METHOD_",
        sidecar_pipe_session::methods::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: spawn environment variables",
        "ENV_",
        sidecar_pipe_session::env::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: HTTP-over-pipe methods",
        "METHOD_",
        sidecar_pipe_http::methods::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: HTTP-over-pipe fields",
        "HTTP_",
        sidecar_pipe_http::fields::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: net.upstream params",
        "UPSTREAM_",
        sidecar_pipe_upstream::fields::ALL,
    ),
    (
        "Host ↔ sidecar private pipe: error codes",
        "ERROR_",
        sidecar_pipe_codes::ALL,
    ),
];

pub(super) fn emit_ts(out: &mut String) {
    emit_ts_object(out, "SIDECAR_PIPE_ERROR", sidecar_pipe_codes::ALL);
}

pub(super) fn emit_py(out: &mut String) {
    out.push_str("# Host ↔ sidecar private pipe: frame and flow numbers\n");
    let numbers = sidecar_pipe::NUMBERS
        .iter()
        .chain(sidecar_pipe_session::NUMBERS)
        .chain(sidecar_pipe_upstream::NUMBERS)
        .chain(sidecar_pipe_http::NUMBERS);
    for &(name, value) in numbers {
        out.push_str(&format!("{PY_PREFIX}{name}: Final[int] = {value}\n"));
    }
    out.push('\n');
    for &(title, group, entries) in SECTIONS {
        emit_py_section(out, title, &format!("{PY_PREFIX}{group}"), entries, None);
    }
}
