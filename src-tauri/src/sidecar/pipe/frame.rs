//! 帧编解码（对齐稿 v0.1 §1.2）：`u32` 大端长度 + `u8` 帧类型 + 载荷，长度只算帧类型之后的载荷。
//!
//! - JSON 帧载荷是一条 [`Msg`]。
//! - 二进制帧载荷 = 8 字节请求 id + 4 字节 seq（都是大端）+ 原始字节。
//! - 超过单帧上限的长度头直接判协议错误，不分配内存。编码端超限同样拒绝，由调用方改走流。

use tokio::io::{AsyncRead, AsyncReadExt};

use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::frame as spec;

const LEN_BYTES: usize = spec::LEN_PREFIX_BYTES as usize;
const HEAD_BYTES: usize = LEN_BYTES + 1;
const ID_BYTES: usize = spec::BINARY_ID_BYTES as usize;
const SEQ_BYTES: usize = spec::BINARY_SEQ_BYTES as usize;
const BINARY_HEAD_BYTES: usize = ID_BYTES + SEQ_BYTES;
pub(crate) const MAX_PAYLOAD: usize = spec::MAX_PAYLOAD_BYTES as usize;
const TYPE_JSON: u8 = spec::TYPE_JSON as u8;
const TYPE_BINARY: u8 = spec::TYPE_BINARY as u8;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Frame {
    Json(Msg),
    Binary { id: u64, seq: u32, bytes: Vec<u8> },
}

#[derive(Debug)]
pub(crate) enum FrameError {
    /// 对端在帧边界上关了管道。
    Eof,
    Io(std::io::Error),
    /// 帧不合法：超长、类型未知、JSON 解析失败、截断。
    Protocol(String),
}

/// 编码一条 JSON 帧。载荷超过单帧上限时返回协议错误（不断开管道，调用方改走流）。
pub(crate) fn encode_msg(msg: &Msg) -> Result<Vec<u8>, PipeErr> {
    let body = serde_json::to_vec(msg)
        .map_err(|e| PipeErr::protocol(format!("encode json frame: {e}")))?;
    assemble(TYPE_JSON, body.len(), |out| out.extend_from_slice(&body))
}

/// 编码一条二进制帧。
pub(crate) fn encode_binary(id: u64, seq: u32, bytes: &[u8]) -> Result<Vec<u8>, PipeErr> {
    assemble(TYPE_BINARY, BINARY_HEAD_BYTES + bytes.len(), |out| {
        out.extend_from_slice(&id.to_be_bytes());
        out.extend_from_slice(&seq.to_be_bytes());
        out.extend_from_slice(bytes);
    })
}

fn assemble(kind: u8, len: usize, fill: impl FnOnce(&mut Vec<u8>)) -> Result<Vec<u8>, PipeErr> {
    if len > MAX_PAYLOAD {
        return Err(PipeErr::protocol(format!(
            "frame payload {len} bytes exceeds the {MAX_PAYLOAD}-byte limit"
        )));
    }
    let mut out = Vec::with_capacity(HEAD_BYTES + len);
    // len ≤ MAX_PAYLOAD < u32::MAX（ipc::sidecar_pipe 的编译期断言保证）。
    out.extend_from_slice(&(len as u32).to_be_bytes());
    out.push(kind);
    fill(&mut out);
    Ok(out)
}

/// 读一帧。帧边界上 EOF 返回 [`FrameError::Eof`]。
pub(crate) async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Frame, FrameError> {
    let mut head = [0u8; HEAD_BYTES];
    if let Err(e) = reader.read_exact(&mut head).await {
        return Err(match e.kind() {
            std::io::ErrorKind::UnexpectedEof => FrameError::Eof,
            _ => FrameError::Io(e),
        });
    }
    let mut len_bytes = [0u8; LEN_BYTES];
    len_bytes.copy_from_slice(&head[..LEN_BYTES]);
    let len = u32::from_be_bytes(len_bytes) as usize;
    if len > MAX_PAYLOAD {
        return Err(FrameError::Protocol(format!(
            "frame length {len} exceeds the {MAX_PAYLOAD}-byte limit"
        )));
    }
    let kind = head[LEN_BYTES];
    if kind != TYPE_JSON && kind != TYPE_BINARY {
        return Err(FrameError::Protocol(format!(
            "unknown frame type {kind:#04x}"
        )));
    }
    let mut payload = vec![0u8; len];
    if let Err(e) = reader.read_exact(&mut payload).await {
        return Err(match e.kind() {
            std::io::ErrorKind::UnexpectedEof => FrameError::Protocol("truncated frame".into()),
            _ => FrameError::Io(e),
        });
    }
    if kind == TYPE_JSON {
        return serde_json::from_slice(&payload)
            .map(Frame::Json)
            .map_err(|e| FrameError::Protocol(format!("bad json frame: {e}")));
    }
    if payload.len() < BINARY_HEAD_BYTES {
        return Err(FrameError::Protocol(
            "binary frame shorter than its header".into(),
        ));
    }
    let bytes = payload.split_off(BINARY_HEAD_BYTES);
    let mut id = [0u8; ID_BYTES];
    id.copy_from_slice(&payload[..ID_BYTES]);
    let mut seq = [0u8; SEQ_BYTES];
    seq.copy_from_slice(&payload[ID_BYTES..]);
    Ok(Frame::Binary {
        id: u64::from_be_bytes(id),
        seq: u32::from_be_bytes(seq),
        bytes,
    })
}
