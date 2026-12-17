//! 解析 ffmpeg 探测输出：输入时长、有没有音轨、整段峰值音量。
//!
//! 探测只跑一遍 `ffmpeg -i <源> -map 0:a:0 -af volumedetect -f null -`：stderr 开头是输入流信息
//! （`Duration:`、`Stream #0:n: Audio:`），结尾是 volumedetect 的统计（`max_volume:`）。
//! 这里只取数字，不保留文件名、元数据等其他内容。

use std::time::Duration;

const DURATION_MARKER: &str = "Duration:";
const STREAM_MARKER: &str = "Stream #";
const AUDIO_STREAM_MARKER: &str = ": Audio:";
const MAX_VOLUME_MARKER: &str = "max_volume:";
const DECIBEL_UNIT: &str = "dB";
const NEGATIVE_INFINITY: &str = "-inf";
const SECONDS_PER_MINUTE: f64 = 60.0;
const SECONDS_PER_HOUR: f64 = 3_600.0;

/// 探测结论。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MediaProbe {
    /// 输入时长（秒）；容器没写时长时取解码到的最后时间。
    pub duration_secs: Option<f64>,
    /// 读出了至少一条流（文件能被识别）；没有任何流说明格式认不出或已损坏。
    pub has_streams: bool,
    pub has_audio: bool,
    /// 整段峰值（dB）；完全无声时是负无穷。
    pub max_volume_db: Option<f64>,
}

impl MediaProbe {
    /// `head` 是 stderr 开头（输入流信息），`tail` 是结尾（volumedetect 统计），
    /// `decoded` 是 `-progress` 报告的最后时间。
    pub(crate) fn parse(head: &str, tail: &str, decoded: Option<Duration>) -> Self {
        let duration_secs = head
            .lines()
            .find_map(parse_duration_line)
            .or_else(|| decoded.map(|d| d.as_secs_f64()).filter(|secs| *secs > 0.0));
        let has_streams = head.lines().any(is_stream_line);
        let has_audio = head.lines().chain(tail.lines()).any(is_audio_stream_line);
        let max_volume_db = tail.lines().rev().find_map(parse_max_volume_line);
        Self {
            duration_secs,
            has_streams,
            has_audio,
            max_volume_db,
        }
    }

    /// 峰值低于阈值（或完全无声）就算没有声音；没拿到峰值时不判静音，交给识别服务。
    pub(crate) fn is_silent(&self, threshold_db: f64) -> bool {
        self.max_volume_db.is_some_and(|peak| peak < threshold_db)
    }
}

fn is_stream_line(line: &str) -> bool {
    line.trim_start().starts_with(STREAM_MARKER)
}

fn is_audio_stream_line(line: &str) -> bool {
    is_stream_line(line) && line.contains(AUDIO_STREAM_MARKER)
}

/// `  Duration: 01:02:03.45, start: 0.000000, bitrate: 128 kb/s` → 3723.45；`N/A` 返回 `None`。
fn parse_duration_line(line: &str) -> Option<f64> {
    let rest = line.trim_start().strip_prefix(DURATION_MARKER)?;
    let value = rest.split(',').next()?.trim();
    parse_clock(value)
}

/// `HH:MM:SS.ss` → 秒。
pub(crate) fn parse_clock(value: &str) -> Option<f64> {
    let mut parts = value.split(':');
    let hours: f64 = parts.next()?.trim().parse().ok()?;
    let minutes: f64 = parts.next()?.trim().parse().ok()?;
    let seconds: f64 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some() || hours < 0.0 || minutes < 0.0 || seconds < 0.0 {
        return None;
    }
    Some(hours * SECONDS_PER_HOUR + minutes * SECONDS_PER_MINUTE + seconds)
}

/// `[Parsed_volumedetect_0 @ 000001] max_volume: -3.2 dB` → -3.2；`-inf dB` → 负无穷。
fn parse_max_volume_line(line: &str) -> Option<f64> {
    let (_, rest) = line.split_once(MAX_VOLUME_MARKER)?;
    let value = rest.trim().strip_suffix(DECIBEL_UNIT)?.trim();
    if value.eq_ignore_ascii_case(NEGATIVE_INFINITY) {
        return Some(f64::NEG_INFINITY);
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'file:a.mp4':\n  Duration: 00:01:30.50, start: 0.000000, bitrate: 900 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High)\n  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo\n";
    const TAIL: &str = "[Parsed_volumedetect_0 @ 0000020] n_samples: 7984200\n[Parsed_volumedetect_0 @ 0000020] mean_volume: -24.1 dB\n[Parsed_volumedetect_0 @ 0000020] max_volume: -3.2 dB\n";

    #[test]
    fn parses_duration_audio_and_peak() {
        let probe = MediaProbe::parse(HEAD, TAIL, None);
        assert_eq!(probe.duration_secs, Some(90.5));
        assert!(probe.has_streams);
        assert!(probe.has_audio);
        assert_eq!(probe.max_volume_db, Some(-3.2));
        assert!(!probe.is_silent(-50.0));
    }

    #[test]
    fn video_only_input_has_no_audio() {
        let head = "  Duration: 00:00:10.00, start: 0.0\n  Stream #0:0: Video: h264\n";
        let probe = MediaProbe::parse(head, "Stream map '0:a:0' matches no streams.", None);
        assert!(probe.has_streams);
        assert!(!probe.has_audio);
        assert_eq!(probe.max_volume_db, None);
        assert!(!probe.is_silent(-50.0));
    }

    #[test]
    fn unrecognized_input_has_no_streams() {
        let head = "[in#0 @ 0001] Error opening input: Invalid data found when processing input\n";
        let probe = MediaProbe::parse(head, head, None);
        assert!(!probe.has_streams);
        assert!(!probe.has_audio);
        assert_eq!(probe.duration_secs, None);
    }

    #[test]
    fn missing_duration_falls_back_to_decoded_time() {
        let head = "  Duration: N/A, bitrate: N/A\n  Stream #0:0: Audio: opus, 48000 Hz\n";
        let probe = MediaProbe::parse(head, "", Some(Duration::from_millis(12_500)));
        assert_eq!(probe.duration_secs, Some(12.5));
        let none = MediaProbe::parse(head, "", Some(Duration::ZERO));
        assert_eq!(none.duration_secs, None);
    }

    #[test]
    fn digital_silence_and_negative_infinity_are_silent() {
        let quiet = "[Parsed_volumedetect_0 @ 1] max_volume: -91.0 dB";
        assert!(MediaProbe::parse(HEAD, quiet, None).is_silent(-50.0));
        let inf = "[Parsed_volumedetect_0 @ 1] max_volume: -inf dB";
        let probe = MediaProbe::parse(HEAD, inf, None);
        assert_eq!(probe.max_volume_db, Some(f64::NEG_INFINITY));
        assert!(probe.is_silent(-50.0));
    }

    #[test]
    fn clock_parsing_rejects_malformed_values() {
        assert_eq!(parse_clock("01:02:03.5"), Some(3_723.5));
        assert_eq!(parse_clock("N/A"), None);
        assert_eq!(parse_clock("1:2"), None);
        assert_eq!(parse_clock("1:2:3:4"), None);
        assert_eq!(parse_clock("-1:00:00"), None);
    }
}
