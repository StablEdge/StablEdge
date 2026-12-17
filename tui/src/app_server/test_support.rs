//! 转发器单测用的假宿主（本机回环端口）和可控的 stdin。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::protocol::{codes, BRIDGE_FILE, BRIDGE_FILE_VERSION};

pub(super) const TOKEN: &str = "bridge-secret";

/// 假宿主怎么回 `hello`。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum HelloReply {
    Accept,
    Unauthorized,
    TooOld,
}

pub(super) struct FakeHost {
    pub(super) port: u16,
    /// 每条连接的 `hello` 里收到的令牌。
    pub(super) tokens: Arc<Mutex<Vec<String>>>,
    /// 接受了握手的连接被对方关掉时各来一条。
    pub(super) closed: Receiver<()>,
}

impl FakeHost {
    /// 起假宿主。握手成功后每个请求回一条应答、推一条 `stream`；`close_after` 个请求之后主动断开。
    pub(super) fn start(reply: HelloReply, close_after: Option<usize>) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let tokens = Arc::new(Mutex::new(Vec::new()));
        let (closed_tx, closed) = mpsc::channel();
        let seen = Arc::clone(&tokens);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let seen = Arc::clone(&seen);
                let closed_tx = closed_tx.clone();
                std::thread::spawn(move || serve(stream, reply, close_after, &seen, &closed_tx));
            }
        });
        Self {
            port,
            tokens,
            closed,
        }
    }

    /// 在 `dir` 里写指向自己的桥文件，返回桥文件路径。
    pub(super) fn write_bridge_file(&self, dir: &Path) -> PathBuf {
        let path = dir.join(BRIDGE_FILE);
        let file = json!({ "version": BRIDGE_FILE_VERSION, "port": self.port, "token": TOKEN });
        std::fs::write(&path, file.to_string()).expect("write bridge file");
        path
    }
}

fn serve(
    stream: TcpStream,
    reply: HelloReply,
    close_after: Option<usize>,
    seen: &Mutex<Vec<String>>,
    closed: &Sender<()>,
) {
    let mut writer = stream.try_clone().expect("clone");
    let mut lines = BufReader::new(stream).lines();
    let Some(Ok(first)) = lines.next() else {
        return;
    };
    let hello: Value = serde_json::from_str(&first).unwrap_or_default();
    let token = hello["params"]["token"].as_str().unwrap_or_default();
    seen.lock().expect("lock").push(token.to_owned());
    let id = hello["id"].clone();
    let answer = match reply {
        HelloReply::Accept => {
            json!({ "id": id, "result": { "host": { "capabilities": ["app_shell.v1"] } } })
        }
        HelloReply::Unauthorized => json!({ "id": id, "error": { "code": codes::UNAUTHORIZED } }),
        HelloReply::TooOld => json!({
            "id": id,
            "error": { "code": codes::PROTOCOL_TOO_OLD, "min_client_protocol_version": "9.0.0" },
        }),
    };
    if writeln!(writer, "{answer}").is_err() || reply != HelloReply::Accept {
        return;
    }
    let mut served = 0;
    for line in lines {
        let Ok(line) = line else { break };
        let request: Value = serde_json::from_str(&line).unwrap_or_default();
        let _ = writeln!(
            writer,
            "{}",
            json!({ "id": request["id"], "result": { "ok": true } })
        );
        let _ = writeln!(
            writer,
            "{}",
            json!({ "event": "stream", "data": { "type": "token" } })
        );
        served += 1;
        if close_after == Some(served) {
            return;
        }
    }
    let _ = closed.send(());
}

/// 测试控制的 stdin：发过去的字节按顺序读出，发送端全丢掉就是 EOF。
pub(super) struct ShellInput {
    rx: Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
}

pub(super) fn shell_input() -> (Sender<Vec<u8>>, ShellInput) {
    let (tx, rx) = mpsc::channel();
    let input = ShellInput {
        rx,
        buf: Vec::new(),
        pos: 0,
    };
    (tx, input)
}

/// 一行 JSON（带换行）。
pub(super) fn line(value: Value) -> Vec<u8> {
    format!("{value}\n").into_bytes()
}

impl Read for ShellInput {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(bytes) => {
                    self.buf = bytes;
                    self.pos = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let n = out.len().min(self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// 每个测试一个独立的临时目录（用完调用方删）。
pub(super) fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("se-app-server-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}
