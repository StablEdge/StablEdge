//! 测试共用：脚本化的识别传输层、手写 wav、随包 ffmpeg 与临时目录夹具。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use futures_util::future::BoxFuture;

use super::ffmpeg;
use crate::asr_client::{AsrCancel, AsrError, AsrReply, AsrRequest, AsrTransport};

const SAMPLE_RATE: u32 = 16_000;
const BITS_PER_SAMPLE: u16 = 16;
const BYTES_PER_SAMPLE: u32 = 2;
/// 单声道时一帧的字节数即每样本字节数。
const BLOCK_ALIGN: u16 = 2;
const WAV_HEADER_BYTES: u32 = 44;
/// RIFF 长度字段不含最前面的 `RIFF` 与长度本身这 8 字节。
const RIFF_PREAMBLE_BYTES: u32 = 8;
const WAV_FMT_CHUNK_BYTES: u32 = 16;
const WAV_PCM_FORMAT: u16 = 1;
const WAV_MONO: u16 = 1;
const TONE_HZ: f64 = 440.0;
pub(crate) const TONE_AMPLITUDE: f64 = 16_000.0;
const SERVICE_MAX: &str = "209715200";

/// 一次请求：「方法 路径」与查询参数。
pub(crate) type SeenRequest = (String, Vec<(&'static str, String)>);

/// 按顺序回放预设响应，记下每个请求。
#[derive(Default)]
pub(crate) struct Scripted {
    replies: Mutex<VecDeque<Result<AsrReply, AsrError>>>,
    seen: Mutex<Vec<SeenRequest>>,
    /// 收到第 N 个请求（从 1 数）时触发取消。
    pub cancel_at: Option<(usize, AsrCancel)>,
}

impl Scripted {
    pub(crate) fn new(replies: Vec<Result<AsrReply, AsrError>>) -> Self {
        Self {
            replies: Mutex::new(replies.into()),
            ..Default::default()
        }
    }

    pub(crate) fn seen(&self) -> Vec<SeenRequest> {
        self.seen.lock().unwrap().clone()
    }

    pub(crate) fn paths(&self) -> Vec<String> {
        self.seen().into_iter().map(|(path, _)| path).collect()
    }
}

impl AsrTransport for Scripted {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        let count = {
            let mut seen = self.seen.lock().unwrap();
            let line = format!("{} {}", request.method, request.path);
            seen.push((line, request.query.clone()));
            seen.len()
        };
        if let Some((at, cancel)) = self.cancel_at.as_ref() {
            if *at == count {
                cancel.cancel();
            }
        }
        let next = self.replies.lock().unwrap().pop_front();
        let reply = next.expect("unexpected request");
        Box::pin(async move { reply })
    }
}

pub(crate) fn json(status: u16, body: &str) -> Result<AsrReply, AsrError> {
    Ok(AsrReply {
        status,
        body: body.as_bytes().to_vec(),
        retry_after: None,
    })
}

/// 已开通的能力声明：一个模型 `m`，`modes` 为 JSON 字符串列表内容，不声明 `features`。
pub(crate) fn capability(modes: &str, constraints: &str) -> Result<AsrReply, AsrError> {
    capability_with(modes, constraints, "{}")
}

/// 同 [`capability`]，另带能力声明 `features`（JSON 对象）。
pub(crate) fn capability_with(
    modes: &str,
    constraints: &str,
    features: &str,
) -> Result<AsrReply, AsrError> {
    json(
        200,
        &format!(
            r#"{{"enabled":true,"modes":[{modes}],"max_upload_bytes":{SERVICE_MAX},"default_model":"m",
               "models":[{{"model":"m","modes":[{modes}],"constraints":{constraints},
                           "features":{features}}}]}}"#
        ),
    )
}

/// 说话人和时间戳都支持的能力声明。
pub(crate) const FULL_FEATURES: &str = r#"{"diarization":true,"segment_timestamps":true}"#;

pub(crate) fn text_capability() -> Result<AsrReply, AsrError> {
    capability(r#""text""#, "{}")
}

pub(crate) fn accepted(task_id: &str) -> Result<AsrReply, AsrError> {
    let body = format!(r#"{{"task_id":"{task_id}","status":"waiting"}}"#);
    json(202, &body)
}

pub(crate) fn completed(result: &str) -> Result<AsrReply, AsrError> {
    let body = format!(r#"{{"status":"completed","result":{result}}}"#);
    json(200, &body)
}

pub(crate) fn bundled_ffmpeg() -> PathBuf {
    // mac 源码树里的通用二进制在 resources/ffmpeg-macos/ffmpeg（打包时才映射到 ffmpeg/，保护清单 §51）。
    #[cfg(target_os = "macos")]
    {
        let mac = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("ffmpeg-macos")
            .join("ffmpeg");
        assert!(mac.is_file(), "bundled ffmpeg in src-tauri/resources/ffmpeg-macos");
        return mac;
    }
    #[allow(unreachable_code)]
    let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
    ffmpeg::resolve_ffmpeg(&resources).expect("bundled ffmpeg in src-tauri/resources/ffmpeg")
}

/// 16 kHz 单声道 16 位 wav；`amplitude` 为 0 时是数字静音。
pub(crate) fn write_wav(path: &Path, seconds: f64, amplitude: f64) {
    let samples = (seconds * f64::from(SAMPLE_RATE)) as u32;
    let data_len = samples * BYTES_PER_SAMPLE;
    let mut bytes = Vec::with_capacity((WAV_HEADER_BYTES + data_len) as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(WAV_HEADER_BYTES - RIFF_PREAMBLE_BYTES + data_len).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&WAV_FMT_CHUNK_BYTES.to_le_bytes());
    bytes.extend_from_slice(&WAV_PCM_FORMAT.to_le_bytes());
    bytes.extend_from_slice(&WAV_MONO.to_le_bytes());
    bytes.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    bytes.extend_from_slice(&(SAMPLE_RATE * BYTES_PER_SAMPLE).to_le_bytes());
    bytes.extend_from_slice(&BLOCK_ALIGN.to_le_bytes());
    bytes.extend_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_len.to_le_bytes());
    for i in 0..samples {
        let t = f64::from(i) / f64::from(SAMPLE_RATE);
        let value = (amplitude * (2.0 * std::f64::consts::PI * TONE_HZ * t).sin()) as i16;
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    std::fs::write(path, bytes).unwrap();
}

/// 一个源文件加一个独立的宿主临时根目录，随 `TempDir` 一起删除。
pub(crate) struct Fixture {
    _dir: tempfile::TempDir,
    pub source: PathBuf,
    pub temp_root: PathBuf,
}

pub(crate) fn fixture(name: &str, write: impl FnOnce(&Path)) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join(name);
    write(&source);
    let temp_root = dir.path().join("tmp");
    std::fs::create_dir_all(&temp_root).unwrap();
    Fixture {
        _dir: dir,
        source,
        temp_root,
    }
}

pub(crate) fn tone(name: &str, seconds: f64) -> Fixture {
    fixture(name, |path| write_wav(path, seconds, TONE_AMPLITUDE))
}
