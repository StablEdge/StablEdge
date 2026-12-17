//! 听写录音的上传编码：单声道 f32 → 16 kHz 16-bit PCM WAV（内存里完成，不落盘）。
//!
//! 纯逻辑，不碰设备。重采样用线性插值：听写只需要语音频段，16 kHz 足够，且上传体积
//! 比设备原生 48 kHz 小三倍。

use super::codes;

/// 上传给转写服务的采样率。
pub const UPLOAD_SAMPLE_RATE: u32 = 16_000;
/// 上传文件的扩展名（转写服务按扩展名识别格式；Content-Type 由 `asr_client` 按扩展名给出）。
pub const UPLOAD_EXTENSION: &str = "wav";
/// 16-bit PCM 每个采样的字节数。
const BYTES_PER_SAMPLE: usize = 2;
const SAMPLE_MIN: f32 = -1.0;
const SAMPLE_MAX: f32 = 1.0;

/// 标准 PCM WAV 头长度（RIFF + fmt + data 三个块头）。
const WAV_HEADER_BYTES: usize = 44;
/// RIFF 长度字段 = 文件长度 - 8，即 data 字节数 + 36。
const RIFF_SIZE_OVERHEAD: u32 = 36;
const FMT_CHUNK_BYTES: u32 = 16;
const FORMAT_PCM: u16 = 1;
const CHANNELS_MONO: u16 = 1;
const BITS_PER_SAMPLE: u16 = 16;
const BYTES_PER_FRAME: u16 = CHANNELS_MONO * BITS_PER_SAMPLE / 8;

/// 一段录好的听写音频（设备原生采样率、单声道）。
#[derive(Debug, Clone, Default)]
pub struct CapturedAudio {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
}

/// 线性插值重采样。`from == to` 或输入为空时原样返回。
pub fn resample_linear(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    if samples.is_empty() || from == 0 || to == 0 || from == to {
        return samples.to_vec();
    }
    let ratio = f64::from(from) / f64::from(to);
    let output_len = ((samples.len() as f64) / ratio).floor() as usize;
    let last = samples.len() - 1;
    (0..output_len)
        .map(|index| {
            let position = index as f64 * ratio;
            let left = (position.floor() as usize).min(last);
            let right = (left + 1).min(last);
            let fraction = (position - left as f64) as f32;
            samples[left] + (samples[right] - samples[left]) * fraction
        })
        .collect()
}

/// f32 采样（限幅到 ±1）转 16-bit PCM。
fn to_i16(sample: f32) -> i16 {
    (sample.clamp(SAMPLE_MIN, SAMPLE_MAX) * f32::from(i16::MAX)).round() as i16
}

/// 编码成 16 kHz 单声道 16-bit WAV 字节。
pub fn encode_upload_wav(audio: &CapturedAudio) -> Result<Vec<u8>, String> {
    let resampled = resample_linear(&audio.samples, audio.sample_rate, UPLOAD_SAMPLE_RATE);
    let data_bytes = (resampled.len() as u64)
        .checked_mul(BYTES_PER_SAMPLE as u64)
        // RIFF 长度字段是 u32，数据区最多 `u32::MAX - 36` 字节。
        .filter(|bytes| *bytes <= u64::from(u32::MAX - RIFF_SIZE_OVERHEAD))
        .ok_or_else(|| codes::tagged(codes::VOICE_ASR_AUDIO_ENCODE_FAILED, "录音过长"))?;
    let mut wav = Vec::with_capacity(WAV_HEADER_BYTES + data_bytes as usize);
    write_wav_header(&mut wav, UPLOAD_SAMPLE_RATE, data_bytes as u32);
    for sample in resampled {
        wav.extend_from_slice(&to_i16(sample).to_le_bytes());
    }
    Ok(wav)
}

fn write_wav_header(out: &mut Vec<u8>, sample_rate: u32, data_bytes: u32) {
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(RIFF_SIZE_OVERHEAD + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&FMT_CHUNK_BYTES.to_le_bytes());
    out.extend_from_slice(&FORMAT_PCM.to_le_bytes());
    out.extend_from_slice(&CHANNELS_MONO.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * u32::from(BYTES_PER_FRAME)).to_le_bytes());
    out.extend_from_slice(&BYTES_PER_FRAME.to_le_bytes());
    out.extend_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    const NATIVE_RATE: u32 = 48_000;

    #[test]
    fn same_rate_is_identity() {
        let samples = vec![0.1, -0.2, 0.3];
        assert_eq!(resample_linear(&samples, NATIVE_RATE, NATIVE_RATE), samples);
    }

    #[test]
    fn downsampling_divides_length_by_ratio() {
        let samples = vec![0.0; 48_000];
        let output = resample_linear(&samples, NATIVE_RATE, UPLOAD_SAMPLE_RATE);
        assert_eq!(output.len(), 16_000);
    }

    #[test]
    fn interpolates_between_neighbours() {
        let output = resample_linear(&[0.0, 1.0], 2, 4);
        assert_eq!(output.len(), 4);
        assert!((output[1] - 0.5).abs() < 1e-6);
        assert_eq!(output[3], 1.0);
    }

    #[test]
    fn wav_has_header_and_clamped_pcm() {
        let audio = CapturedAudio {
            samples: vec![2.0, -2.0, 0.0],
            sample_rate: UPLOAD_SAMPLE_RATE,
        };
        let wav = encode_upload_wav(&audio).unwrap();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), WAV_HEADER_BYTES + 3 * BYTES_PER_SAMPLE);
        let first = i16::from_le_bytes([wav[44], wav[45]]);
        let second = i16::from_le_bytes([wav[46], wav[47]]);
        assert_eq!(first, i16::MAX);
        assert_eq!(second, -i16::MAX);
        assert_eq!(
            u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]),
            UPLOAD_SAMPLE_RATE
        );
    }

    #[test]
    fn empty_capture_encodes_header_only() {
        let wav = encode_upload_wav(&CapturedAudio::default()).unwrap();
        assert_eq!(wav.len(), WAV_HEADER_BYTES);
        // RIFF 长度 = 36 + 0，data 长度 = 0。
        assert_eq!(
            u32::from_le_bytes([wav[4], wav[5], wav[6], wav[7]]),
            RIFF_SIZE_OVERHEAD
        );
        assert_eq!(u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]), 0);
    }
}
