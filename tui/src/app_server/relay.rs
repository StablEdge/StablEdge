//! 转发核心：读壳的第一行 `hello`，填上桥文件里的令牌交给宿主（`TUI_BRIDGE_UNAUTHORIZED` 重读桥文件、
//! 重试一次），之后两个方向逐行原样转发（GUI 壳协议 §1.1）。
//!
//! 对 stdin / stdout / 日志和宿主一侧（[`HostLink`]）都是泛型，单测用内存管道和本机假宿主跑。
//! stdout 只写协议帧：宿主原样的行、转发器自己的错误应答、`app_server.host_lost`。日志只写 `log`
//! （stderr），只记连接、握手结果和退出原因，不记任何一行正文。

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{self, Sender};

use serde_json::{json, Map, Value};
use zeroize::Zeroizing;

use super::codes::{
    APP_SERVER_HELLO_REQUIRED, APP_SERVER_HOST_UNAVAILABLE, EXIT_HANDSHAKE_REJECTED,
    EXIT_HELLO_REQUIRED, EXIT_HOST_LOST, EXIT_HOST_UNAVAILABLE, EXIT_OK, HELLO_REQUIRED_KEY,
    HOST_LOST_CLOSED, HOST_LOST_EVENT, HOST_LOST_IO_ERROR, HOST_UNAVAILABLE_KEY,
};
use crate::bridge::{HELLO_TIMEOUT, MESSAGE_KEY_FIELD};
use crate::i18n::t;
use crate::protocol::{codes, methods, secret_methods};

/// 握手时 `TUI_BRIDGE_UNAUTHORIZED` 最多重试几次：多半是读桥文件和连接之间宿主重启过。
const UNAUTHORIZED_RETRIES: u32 = 1;
/// `hello` 参数里的令牌（宿主 `tui_bridge/version.rs` 读的同一个名字）。
const TOKEN_PARAM: &str = "token";
const PARAMS_FIELD: &str = "params";
const LOG_PREFIX: &str = "[app-server]";
const NEWLINE: u8 = b'\n';

/// 宿主一侧：确认宿主可用（必要时拉起），给壳新开一条连接，连同桥文件里的令牌一起返回。
/// 每次调用都重读桥文件（令牌被拒后重试靠这一点）。
pub(crate) trait HostLink {
    fn open(&mut self) -> Result<(TcpStream, Zeroizing<String>), String>;
}

pub(crate) enum Handshake {
    /// 握手成功：`reader` 里可能已经缓冲了宿主紧跟着推来的行，转发时接着用它读。
    Ready {
        reader: BufReader<TcpStream>,
        reply: Vec<u8>,
    },
    Rejected {
        reply: Vec<u8>,
        code: String,
    },
    Unavailable(String),
}

enum Event {
    Shell(Vec<u8>),
    ShellEof,
    Host(Vec<u8>),
    HostLost(&'static str),
}

/// 跑一个转发会话，返回进程退出码（`codes::EXIT_*`）。
pub(crate) fn run<H, I, O, E>(host: &mut H, input: I, out: &mut O, log: &mut E) -> i32
where
    H: HostLink,
    I: Read + Send + 'static,
    O: Write,
    E: Write,
{
    let mut input = BufReader::new(input);
    let mut first = Vec::new();
    if !matches!(input.read_until(NEWLINE, &mut first), Ok(n) if n > 0) {
        note(log, "stdin closed before hello; exit 0");
        return EXIT_OK;
    }
    let hello = serde_json::from_slice::<Value>(&first).ok();
    let id = hello
        .as_ref()
        .and_then(|value| value.get("id"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let Some(hello) = hello.filter(is_hello) else {
        note(log, "first line is not hello; exit 2");
        let _ = write_line(
            out,
            &error_reply(id, APP_SERVER_HELLO_REQUIRED, HELLO_REQUIRED_KEY),
        );
        return EXIT_HELLO_REQUIRED;
    };
    match handshake(host, &hello) {
        Handshake::Unavailable(detail) => {
            note(log, &format!("host unavailable: {detail}; exit 3"));
            let reply = error_reply(id, APP_SERVER_HOST_UNAVAILABLE, HOST_UNAVAILABLE_KEY);
            let _ = write_line(out, &reply);
            EXIT_HOST_UNAVAILABLE
        }
        Handshake::Rejected { reply, code } => {
            note(log, &format!("handshake rejected: {code}; exit 5"));
            let _ = write_line(out, &reply);
            EXIT_HANDSHAKE_REJECTED
        }
        Handshake::Ready { reader, reply } => {
            note(log, "handshake ok; relaying");
            if write_line(out, &reply).is_err() {
                let _ = reader.get_ref().shutdown(Shutdown::Both);
                note(log, "stdout closed; exit 0");
                return EXIT_OK;
            }
            relay(input, reader, out, log)
        }
    }
}

fn is_hello(value: &Value) -> bool {
    value.get("method").and_then(Value::as_str) == Some(methods::HELLO)
}

/// 带令牌握手：`hello` 不带令牌，这里从桥文件填上；`TUI_BRIDGE_UNAUTHORIZED` 重读桥文件重试一次。
pub(crate) fn handshake(host: &mut impl HostLink, hello: &Value) -> Handshake {
    let mut retries = UNAUTHORIZED_RETRIES;
    loop {
        let (stream, token) = match host.open() {
            Ok(opened) => opened,
            Err(detail) => return Handshake::Unavailable(detail),
        };
        let (reader, reply) = match exchange(stream, hello, &token) {
            Ok(exchanged) => exchanged,
            Err(error) => return Handshake::Unavailable(error.to_string()),
        };
        let Ok(parsed) = serde_json::from_slice::<Value>(&reply) else {
            return Handshake::Unavailable("hello reply is not JSON".to_owned());
        };
        let Some(error) = parsed.get("error") else {
            return Handshake::Ready { reader, reply };
        };
        let code = error
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        if code == codes::UNAUTHORIZED && retries > 0 {
            retries -= 1;
            continue;
        }
        return Handshake::Rejected { reply, code };
    }
}

/// 把带令牌的 `hello` 写给宿主，读回应答那一行。序列化缓冲释放时清零，带令牌的那份 JSON 写完就清零。
fn exchange(
    stream: TcpStream,
    hello: &Value,
    token: &str,
) -> io::Result<(BufReader<TcpStream>, Vec<u8>)> {
    let mut line = with_token(hello, token);
    let encoded = serde_json::to_vec(&line).map(Zeroizing::new);
    secret_methods::scrub(&mut line);
    let mut bytes = encoded.map_err(io::Error::other)?;
    bytes.push(NEWLINE);
    (&stream).write_all(&bytes)?;
    stream.set_read_timeout(Some(HELLO_TIMEOUT))?;
    let mut reader = BufReader::new(stream);
    let mut reply = Vec::new();
    if reader.read_until(NEWLINE, &mut reply)? == 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    // 握手完了转发要一直等推送：取消超时。
    reader.get_ref().set_read_timeout(None)?;
    Ok((reader, reply))
}

/// 壳的 `hello` 填上令牌：壳没带就加上，带了也覆盖；`params` 缺了或不是对象就换成只有令牌的对象。
pub(super) fn with_token(hello: &Value, token: &str) -> Value {
    let mut line = hello.clone();
    if let Some(object) = line.as_object_mut() {
        let params = object
            .entry(PARAMS_FIELD)
            .or_insert_with(|| Value::Object(Map::new()));
        if !params.is_object() {
            *params = Value::Object(Map::new());
        }
        if let Some(params) = params.as_object_mut() {
            params.insert(TOKEN_PARAM.to_owned(), Value::String(token.to_owned()));
        }
    }
    line
}

fn relay<I, O, E>(input: BufReader<I>, host: BufReader<TcpStream>, out: &mut O, log: &mut E) -> i32
where
    I: Read + Send + 'static,
    O: Write,
    E: Write,
{
    let mut writer = match host.get_ref().try_clone() {
        Ok(writer) => writer,
        Err(_) => return lost(out, log, HOST_LOST_IO_ERROR),
    };
    let (tx, rx) = mpsc::channel();
    pump(
        input,
        tx.clone(),
        Event::Shell,
        Event::ShellEof,
        Event::ShellEof,
    );
    let closed = Event::HostLost(HOST_LOST_CLOSED);
    pump(
        host,
        tx,
        Event::Host,
        closed,
        Event::HostLost(HOST_LOST_IO_ERROR),
    );
    while let Ok(event) = rx.recv() {
        match event {
            Event::Shell(line) => {
                if write_raw(&mut writer, &line).is_err() {
                    return lost(out, log, HOST_LOST_IO_ERROR);
                }
            }
            Event::ShellEof => {
                // 关掉连接：宿主按现有规则中止这条连接起的所有轮次。
                let _ = writer.shutdown(Shutdown::Both);
                note(log, "stdin closed; exit 0");
                return EXIT_OK;
            }
            Event::Host(line) => {
                if write_line(out, &line).is_err() {
                    let _ = writer.shutdown(Shutdown::Both);
                    note(log, "stdout closed; exit 0");
                    return EXIT_OK;
                }
            }
            Event::HostLost(reason) => return lost(out, log, reason),
        }
    }
    lost(out, log, HOST_LOST_CLOSED)
}

/// 一条读线程：按行读 `reader`，每行包成 `line(..)` 送进主循环；读完送 `eof`，读错送 `failed`。
fn pump<R>(mut reader: R, tx: Sender<Event>, line: fn(Vec<u8>) -> Event, eof: Event, failed: Event)
where
    R: BufRead + Send + 'static,
{
    std::thread::spawn(move || loop {
        let mut buf = Vec::new();
        let last = match reader.read_until(NEWLINE, &mut buf) {
            Ok(0) => eof,
            Err(_) => failed,
            Ok(_) => {
                if tx.send(line(buf)).is_err() {
                    return;
                }
                continue;
            }
        };
        let _ = tx.send(last);
        return;
    });
}

/// 推 `app_server.host_lost` 后返回 [`EXIT_HOST_LOST`]。
fn lost(out: &mut impl Write, log: &mut impl Write, reason: &str) -> i32 {
    note(log, &format!("host lost ({reason}); exit 4"));
    let event = json!({ "event": HOST_LOST_EVENT, "data": { "reason": reason } });
    let _ = write_line(out, &serde_json::to_vec(&event).unwrap_or_default());
    EXIT_HOST_LOST
}

/// 转发器自己回的错误应答（`id` 取壳那一行的，解析不了为 0）。
fn error_reply(id: u64, code: &str, key: &str) -> Vec<u8> {
    let reply = json!({
        "id": id,
        "error": { "code": code, "message": t(key), MESSAGE_KEY_FIELD: key },
    });
    serde_json::to_vec(&reply).unwrap_or_default()
}

/// 写一行到壳并立即 flush（壳按行读，不能留在缓冲里）。
fn write_line(out: &mut impl Write, line: &[u8]) -> io::Result<()> {
    write_raw(out, line)?;
    out.flush()
}

/// 原样写一行；最后一行没有换行（对端在行中间断开）时补上。
fn write_raw(out: &mut impl Write, line: &[u8]) -> io::Result<()> {
    out.write_all(line)?;
    if line.last() != Some(&NEWLINE) {
        out.write_all(&[NEWLINE])?;
    }
    Ok(())
}

fn note(log: &mut impl Write, what: &str) {
    let _ = writeln!(log, "{LOG_PREFIX} {what}");
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod tests;
