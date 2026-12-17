//! ffmpeg 命令行参数（纯函数）。
//!
//! 所有路径都加 `file:` 前缀，文件名以 `-` 开头或带 `:` 时也不会被当成参数或协议；
//! `-protocol_whitelist` 放在 `-i` 前，只允许本地文件和管道。

use std::ffi::OsString;
use std::path::Path;

use super::constants::{
    FFMPEG_FILE_PREFIX, FFMPEG_PROTOCOL_WHITELIST, SEGMENT_FILE_STEM, SEGMENT_INDEX_PATTERN,
    SEGMENT_LIST_FILE, TARGET_CHANNELS, TARGET_SAMPLE_RATE,
};
use super::options::Trim;
use super::plan::TranscodePlan;

const COMMON_ARGS: &[&str] = &[
    "-hide_banner",
    "-nostdin",
    "-nostats",
    "-y",
    "-progress",
    "pipe:1",
    "-protocol_whitelist",
    FFMPEG_PROTOCOL_WHITELIST,
];
/// 只取第一条音轨，丢掉视频、字幕、数据流。
const FIRST_AUDIO_ONLY: &[&str] = &["-map", "0:a:0", "-vn", "-sn", "-dn"];
const PROBE_OUTPUT: &[&str] = &["-af", "volumedetect", "-f", "null", "-"];
const RESAMPLE: &[&str] = &["-ac", TARGET_CHANNELS, "-ar", TARGET_SAMPLE_RATE];
/// 分段文件里的时间戳从 0 开始；分段起点从分段清单里读。
const SEGMENT_MUXER: &[&str] = &["-f", "segment", "-reset_timestamps", "1"];
const SEGMENT_LIST_TYPE: &[&str] = &["-segment_list_type", "csv"];
/// `-segment_time` 的小数位数。
const SEGMENT_TIME_DECIMALS: usize = 3;

pub(crate) fn file_url(path: &Path) -> OsString {
    let mut url = OsString::from(FFMPEG_FILE_PREFIX);
    url.push(path.as_os_str());
    url
}

fn push_all(args: &mut Vec<OsString>, items: &[&str]) {
    args.extend(items.iter().map(OsString::from));
}

/// 裁剪时 `-ss` / `-t` 放在 `-i` 前（输入端定位，只解码需要的那一段）；各段的时间戳从
/// 裁剪起点算起，合并时再加回裁剪起点。
fn with_input(source: &Path, trim: Option<Trim>) -> Vec<OsString> {
    let mut args = Vec::new();
    push_all(&mut args, COMMON_ARGS);
    if let Some(trim) = trim {
        args.push("-ss".into());
        args.push(format!("{:.*}", SEGMENT_TIME_DECIMALS, trim.start).into());
        args.push("-t".into());
        args.push(format!("{:.*}", SEGMENT_TIME_DECIMALS, trim.seconds()).into());
    }
    args.push("-i".into());
    args.push(file_url(source));
    push_all(&mut args, FIRST_AUDIO_ONLY);
    args
}

/// 探测：读完整条音轨，输出时长、流信息和峰值音量，不写任何文件。
pub(crate) fn probe_args(source: &Path) -> Vec<OsString> {
    let mut args = with_input(source, None);
    push_all(&mut args, PROBE_OUTPUT);
    args
}

/// 分段文件名模板里的文件名（不含目录）。
pub(crate) fn segment_file_name(plan: &TranscodePlan, index: usize) -> String {
    format!("{SEGMENT_FILE_STEM}{index:05}.{}", plan.format.extension())
}

/// 转码并切段：16 kHz 单声道，按计划的格式和段长写到 `out_dir`，另写一份分段清单；
/// 给了裁剪区间就只转这一段。
pub(crate) fn transcode_args(
    source: &Path,
    out_dir: &Path,
    plan: &TranscodePlan,
    trim: Option<Trim>,
) -> Vec<OsString> {
    let mut args = with_input(source, trim);
    push_all(&mut args, RESAMPLE);
    push_all(&mut args, plan.format.codec_args());
    push_all(&mut args, SEGMENT_MUXER);
    args.push("-segment_time".into());
    args.push(format!("{:.*}", SEGMENT_TIME_DECIMALS, plan.segment_seconds).into());
    args.push("-segment_format".into());
    args.push(plan.format.muxer().into());
    args.push("-segment_list".into());
    args.push(file_url(&out_dir.join(SEGMENT_LIST_FILE)));
    push_all(&mut args, SEGMENT_LIST_TYPE);
    let pattern = format!(
        "{SEGMENT_FILE_STEM}{SEGMENT_INDEX_PATTERN}.{}",
        plan.format.extension()
    );
    args.push(file_url(&out_dir.join(pattern)));
    args
}

#[cfg(test)]
mod tests {
    use super::super::plan::UploadFormat;
    use super::*;

    fn plan() -> TranscodePlan {
        TranscodePlan {
            format: UploadFormat::Opus,
            segment_seconds: 1_234.567_8,
            segment_count: 2,
            max_segment_bytes: 1,
        }
    }

    fn strings(args: &[OsString]) -> Vec<String> {
        args.iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn inputs_are_file_urls_behind_the_protocol_whitelist() {
        let args = strings(&probe_args(Path::new("-evil:name.mp4")));
        let whitelist = args
            .iter()
            .position(|a| a == "-protocol_whitelist")
            .unwrap();
        let input = args.iter().position(|a| a == "-i").unwrap();
        assert!(whitelist < input);
        assert_eq!(args[input + 1], "file:-evil:name.mp4");
        assert!(args.ends_with(&["-f".into(), "null".into(), "-".into()]));
        assert!(args.contains(&"volumedetect".to_string()));
    }

    #[test]
    fn transcode_writes_segments_and_list_into_out_dir() {
        let out = Path::new("tmpdir");
        let args = strings(&transcode_args(Path::new("a.m4a"), out, &plan(), None));
        assert!(!args.contains(&"-ss".to_string()));
        assert!(args.contains(&"libopus".to_string()));
        let vbr = args.iter().position(|a| a == "-vbr").unwrap();
        assert_eq!(args[vbr + 1], "constrained");
        let time = args.iter().position(|a| a == "-segment_time").unwrap();
        assert_eq!(args[time + 1], "1234.568");
        let list = args.iter().position(|a| a == "-segment_list").unwrap();
        assert_eq!(
            args[list + 1],
            format!("file:{}", out.join(SEGMENT_LIST_FILE).display())
        );
        let last = args.last().unwrap();
        assert_eq!(
            last,
            &format!("file:{}", out.join("segment_%05d.opus").display())
        );
        assert_eq!(segment_file_name(&plan(), 3), "segment_00003.opus");
    }

    #[test]
    fn trim_seeks_before_the_input() {
        let trim = Trim {
            start: 60.0,
            end: 90.123_45,
        };
        let args = strings(&transcode_args(
            Path::new("a.m4a"),
            Path::new("tmpdir"),
            &plan(),
            Some(trim),
        ));
        let seek = args.iter().position(|a| a == "-ss").unwrap();
        let input = args.iter().position(|a| a == "-i").unwrap();
        assert!(seek < input);
        assert_eq!(args[seek + 1], "60.000");
        assert_eq!(args[seek + 2], "-t");
        assert_eq!(args[seek + 3], "30.123");
    }
}
