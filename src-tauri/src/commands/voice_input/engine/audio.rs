//! 麦克风采集：打开默认输入设备，把任意声道 / 采样格式归一成单声道 f32 帧，经有界队列
//! 交给会话线程。听写要把整段录音上传，所以队列**不丢帧**：会话线程跟不上采集时以稳定
//! 错误结束，而不是交出一段中间缺音的录音。

use crate::commands::voice_input::codes;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use crossbeam_channel::{Receiver, Sender, TrySendError};
use std::sync::mpsc;

/// 最多缓存的 cpal 回调帧数（每帧约 10ms，约 2.5 秒余量）。会话线程只是把帧追加进
/// 内存，正常远远用不满。
const FRAME_QUEUE_CAPACITY: usize = 256;
/// u16 采样的静音中点与满幅（无符号 16 位以 32768 为零点）。
const U16_MIDPOINT: f32 = 32_768.0;
/// cpal 中途错误只留第一条。
const ERROR_QUEUE_CAPACITY: usize = 1;

/// 打开中的麦克风：`stream` 落地即停止采集，所以必须与录音循环放在同一个线程里持有。
pub struct Microphone {
    /// 只为持有生命周期：落地即停止采集，不会被读取。
    _stream: Stream,
    pub sample_rate: i32,
    pub frames: Receiver<Vec<f32>>,
    errors: mpsc::Receiver<String>,
}

impl Microphone {
    /// 中途错误（设备流报错、队列溢出）只保留第一条；消费线程取到后必须终止。
    pub fn take_error(&self) -> Option<String> {
        self.errors.try_recv().ok()
    }
}

/// 打开默认麦克风并开始采集。`on_error` 在设备流中途出错时被调用（来自 cpal 回调线程）。
pub fn open(on_error: impl Fn(String) + Send + 'static) -> Result<Microphone, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| codes::tagged(codes::VOICE_INPUT_DEVICE_MISSING, "没有找到默认麦克风"))?;
    let supported = device
        .default_input_config()
        .map_err(|error| codes::tagged(codes::VOICE_INPUT_DEVICE_CONFIG_FAILED, error))?;
    let sample_rate = supported.sample_rate().0 as i32;
    let (tx, frames) = crossbeam_channel::bounded::<Vec<f32>>(FRAME_QUEUE_CAPACITY);
    let (error_tx, errors) = mpsc::sync_channel::<String>(ERROR_QUEUE_CAPACITY);
    let overflow_error_tx = error_tx.clone();
    let stream = build_input_stream(&device, supported, tx, overflow_error_tx, move |error| {
        let _ = error_tx.try_send(error.clone());
        on_error(error);
    })?;
    stream
        .play()
        .map_err(|error| codes::tagged(codes::VOICE_INPUT_DEVICE_START_FAILED, error))?;
    Ok(Microphone {
        _stream: stream,
        sample_rate,
        frames,
        errors,
    })
}

fn build_input_stream(
    device: &Device,
    supported: cpal::SupportedStreamConfig,
    tx: Sender<Vec<f32>>,
    overflow_error_tx: mpsc::SyncSender<String>,
    on_error: impl Fn(String) + Send + 'static,
) -> Result<Stream, String> {
    let config: StreamConfig = supported.clone().into();
    let channels = config.channels as usize;
    let error_handler = move |error| {
        on_error(codes::tagged(
            codes::VOICE_INPUT_DEVICE_STREAM_FAILED,
            error,
        ))
    };
    let built = match supported.sample_format() {
        SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                enqueue(
                    &tx,
                    &overflow_error_tx,
                    to_mono(data, channels, |sample| sample),
                );
            },
            error_handler,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                enqueue(
                    &tx,
                    &overflow_error_tx,
                    to_mono(data, channels, |sample| sample as f32 / i16::MAX as f32),
                );
            },
            error_handler,
            None,
        ),
        SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _| {
                enqueue(
                    &tx,
                    &overflow_error_tx,
                    to_mono(data, channels, |sample| {
                        (sample as f32 - U16_MIDPOINT) / U16_MIDPOINT
                    }),
                );
            },
            error_handler,
            None,
        ),
        other => {
            return Err(codes::tagged(
                codes::VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED,
                format!("{other:?}"),
            ))
        }
    };
    built.map_err(|error| codes::tagged(codes::VOICE_INPUT_DEVICE_START_FAILED, error))
}

/// 入队；队列满时不丢帧，改报溢出错误，让会话以稳定错误结束。
fn enqueue(tx: &Sender<Vec<f32>>, overflow_error_tx: &mpsc::SyncSender<String>, frame: Vec<f32>) {
    if matches!(tx.try_send(frame), Err(TrySendError::Full(_))) {
        let _ = overflow_error_tx.try_send(codes::tagged(
            codes::VOICE_INPUT_BUFFER_OVERFLOW,
            "录音处理跟不上采集，已停止以免录音缺段",
        ));
    }
}

fn to_mono<T: Copy>(samples: &[T], channels: usize, convert: impl Fn(T) -> f32) -> Vec<f32> {
    samples
        .chunks(channels)
        .map(|frame| frame.iter().copied().map(&convert).sum::<f32>() / frame.len() as f32)
        .collect()
}

/// 一帧的归一化电平（RMS）。
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_mono_averages_channels() {
        let mixed = to_mono(&[1.0f32, 0.0, 0.5, 0.5], 2, |sample| sample);
        assert_eq!(mixed, vec![0.5, 0.5]);
    }

    #[test]
    fn rms_of_silence_is_zero() {
        assert_eq!(rms(&[]), 0.0);
        assert_eq!(rms(&[0.0, 0.0]), 0.0);
        assert!((rms(&[0.5, -0.5]) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn full_queue_reports_overflow_instead_of_dropping_audio() {
        let (tx, rx) = crossbeam_channel::bounded(1);
        let (error_tx, error_rx) = mpsc::sync_channel(1);
        tx.send(vec![1.0]).unwrap();
        enqueue(&tx, &error_tx, vec![2.0]);
        assert_eq!(rx.recv().unwrap(), vec![1.0]);
        assert!(rx.try_recv().is_err());
        assert!(error_rx
            .recv()
            .unwrap()
            .starts_with(codes::VOICE_INPUT_BUFFER_OVERFLOW));
    }
}
