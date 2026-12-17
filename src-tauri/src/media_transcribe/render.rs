//! 把合并后的逐句结构渲染成给 Agent 的正文，以及 txt / md / srt / vtt / json 导出（纯函数）。
//!
//! - 正文与 txt 相同：要时间时每句 `[MMM:SS.ss - MMM:SS.ss] SPK0: 文本`；不要时间时，开了说话人
//!   就把相邻同一说话人合成一行 `SPK0：文本`，否则一句一行；
//! - srt / vtt 只出有起止时间的句子，没时间的跳过、不编时间（`timestamps_missing` 已提醒）；
//!   一句都没有时就不出这个格式（由调用方记进 `export_errors`）；
//! - json 是唯一完整的「源」：时间同时给整数毫秒和秒，不写模型名或供应商。

use std::fmt::Write as _;

use serde_json::json;

use super::constants::{MILLIS_PER_SECOND, TRANSCRIPT_JSON_SCHEMA};
use super::merge::{Cue, Transcript};
use super::options::{ExportFormat, Trim};

const MS_PER_SECOND: u64 = 1_000;
const MS_PER_CENTI: u64 = 10;
const SECONDS_PER_MINUTE: u64 = 60;
const SECONDS_PER_HOUR: u64 = 3_600;
const LINE_BREAK: char = '\n';
const SRT_MILLIS_SEPARATOR: char = ',';
const VTT_MILLIS_SEPARATOR: char = '.';
const VTT_HEADER: &str = "WEBVTT";
const CUE_ARROW: &str = " --> ";
const DIARIZATION_ON: &str = "on";
const DIARIZATION_OFF: &str = "off";
/// 不要时间时同一说话人一行用全角冒号（和识别服务的对话行一致）；带时间的行用半角。
const SPEAKER_LINE_SEPARATOR: &str = "：";
const SPEAKER_TIMED_SEPARATOR: &str = ": ";

/// 导出时用到的上下文。
#[derive(Clone, Copy, Debug)]
pub(crate) struct RenderMeta<'a> {
    pub source_name: &'a str,
    /// 原文件时长（秒）。
    pub media_duration_secs: f64,
    pub trim: Option<Trim>,
    pub language: Option<&'a str>,
    pub speakers: bool,
    pub timestamps: bool,
    pub speakers_per_segment: bool,
    pub generated_at: &'a str,
    pub warnings: &'a [&'static str],
}

/// 毫秒 → `MMM:SS.ss`（分钟至少三位，和识别服务的格式一致）。
pub(crate) fn format_timestamp(ms: u64) -> String {
    let centis = (ms + MS_PER_CENTI / 2) / MS_PER_CENTI;
    let centis_per_second = MS_PER_SECOND / MS_PER_CENTI;
    let centis_per_minute = SECONDS_PER_MINUTE * centis_per_second;
    let rest = centis % centis_per_minute;
    format!(
        "{:03}:{:02}.{:02}",
        centis / centis_per_minute,
        rest / centis_per_second,
        rest % centis_per_second
    )
}

/// 毫秒 → `HH:MM:SS<sep>mmm`（srt 用逗号，vtt 用点）。
fn clock_ms(ms: u64, separator: char) -> String {
    format!("{}{separator}{:03}", clock(ms), ms % MS_PER_SECOND)
}

/// 毫秒 → `HH:MM:SS`。
fn clock(ms: u64) -> String {
    let secs = ms / MS_PER_SECOND;
    format!(
        "{:02}:{:02}:{:02}",
        secs / SECONDS_PER_HOUR,
        secs % SECONDS_PER_HOUR / SECONDS_PER_MINUTE,
        secs % SECONDS_PER_MINUTE
    )
}

fn secs_clock(secs: f64) -> String {
    clock((secs.max(0.0) * MILLIS_PER_SECOND).round() as u64)
}

fn push_line(out: &mut String, line: &str) {
    if !out.is_empty() {
        out.push(LINE_BREAK);
    }
    out.push_str(line);
}

/// 相邻两句拼进同一行时的连接：两边都不是 ASCII（中文等）时直接相连，否则加空格。
fn joiner(left: &str, right: &str) -> &'static str {
    let ascii = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    if ascii(left.chars().last()) || ascii(right.chars().next()) {
        " "
    } else {
        ""
    }
}

/// 相邻同一说话人的句子归成一组（没开说话人时每句一组）。
fn groups(cues: &[Cue]) -> Vec<&[Cue]> {
    let mut out: Vec<&[Cue]> = Vec::new();
    let mut start = 0;
    for index in 1..=cues.len() {
        let split = index == cues.len()
            || cues[index].speaker.is_none()
            || cues[index].speaker != cues[index - 1].speaker;
        if split {
            out.push(&cues[start..index]);
            start = index;
        }
    }
    out
}

fn joined(group: &[Cue]) -> String {
    let mut text = String::new();
    for cue in group {
        let piece = cue.text.as_str();
        text.push_str(joiner(&text, piece));
        text.push_str(piece);
    }
    text.trim().to_string()
}

/// 给 Agent 的正文（也是 txt 导出的内容）。
pub(crate) fn inline(transcript: &Transcript, timestamps: bool) -> String {
    let mut out = String::new();
    if timestamps {
        for cue in &transcript.cues {
            let mut line = String::new();
            if let Some((start, end)) = cue.times() {
                let _ = write!(
                    line,
                    "[{} - {}] ",
                    format_timestamp(start),
                    format_timestamp(end)
                );
            }
            if let Some(speaker) = &cue.speaker {
                let _ = write!(line, "{speaker}{SPEAKER_TIMED_SEPARATOR}");
            }
            line.push_str(&cue.text);
            push_line(&mut out, &line);
        }
        return out;
    }
    for group in groups(&transcript.cues) {
        match &group[0].speaker {
            Some(speaker) => push_line(
                &mut out,
                &format!("{speaker}{SPEAKER_LINE_SEPARATOR}{}", joined(group)),
            ),
            None => push_line(&mut out, &group[0].text),
        }
    }
    out
}

/// 渲染一种导出格式；缺这个格式必需的时间时返回 `None`。
pub(crate) fn export(
    format: ExportFormat,
    transcript: &Transcript,
    meta: &RenderMeta<'_>,
) -> Option<String> {
    match format {
        ExportFormat::Txt => Some(inline(transcript, meta.timestamps)),
        ExportFormat::Md => Some(markdown(transcript, meta)),
        ExportFormat::Srt => subtitles(transcript, SRT_MILLIS_SEPARATOR),
        ExportFormat::Vtt => subtitles(transcript, VTT_MILLIS_SEPARATOR),
        ExportFormat::Json => Some(json_export(transcript, meta)),
    }
}

fn markdown(transcript: &Transcript, meta: &RenderMeta<'_>) -> String {
    let trimmed = meta.trim.map_or_else(
        || "无".to_string(),
        |trim| format!("{} – {}", secs_clock(trim.start), secs_clock(trim.end)),
    );
    let speakers = if meta.speakers { "区分" } else { "不区分" };
    let mut out = format!(
        "# 转写：{}\n\n| 项目 | 内容 |\n| --- | --- |\n| 时长 | {} |\n| 裁剪 | {trimmed} |\n\
         | 说话人 | {speakers} |\n| 句数 | {} |\n| 生成时间 | {} |\n",
        meta.source_name,
        secs_clock(meta.media_duration_secs),
        transcript.cues.len(),
        meta.generated_at
    );
    for group in groups(&transcript.cues) {
        out.push(LINE_BREAK);
        let time = group[0]
            .start_ms
            .filter(|_| meta.timestamps)
            .map(|ms| format!("`[{}]` ", clock(ms)))
            .unwrap_or_default();
        match &group[0].speaker {
            Some(speaker) => {
                let _ = writeln!(out, "**{speaker}** {time}{}", joined(group));
            }
            None => {
                let _ = writeln!(out, "{time}{}", group[0].text);
            }
        }
    }
    out
}

/// vtt 正文里的 `&`、`<`、`>` 要转义，否则会被当成标签。
fn vtt_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn subtitles(transcript: &Transcript, separator: char) -> Option<String> {
    let vtt = separator == VTT_MILLIS_SEPARATOR;
    let mut out = String::new();
    if vtt {
        let _ = writeln!(out, "{VTT_HEADER}");
    }
    let timed = transcript
        .cues
        .iter()
        .filter_map(|cue| cue.times().map(|times| (cue, times)));
    for (index, (cue, (start, end))) in timed.enumerate() {
        // 字幕块之间靠空行分隔，正文里的换行要压成空格。
        let text = cue.text.split_whitespace().collect::<Vec<_>>().join(" ");
        out.push(LINE_BREAK);
        if !vtt {
            let _ = writeln!(out, "{}", index + 1);
        }
        let (from, to) = (clock_ms(start, separator), clock_ms(end, separator));
        let _ = writeln!(out, "{from}{CUE_ARROW}{to}");
        let _ = match (&cue.speaker, vtt) {
            (Some(speaker), true) => {
                writeln!(out, "<v {}>{}", vtt_escape(speaker), vtt_escape(&text))
            }
            (None, true) => writeln!(out, "{}", vtt_escape(&text)),
            (Some(speaker), false) => writeln!(out, "[{speaker}] {text}"),
            (None, false) => writeln!(out, "{text}"),
        };
    }
    let any = transcript.cues.iter().any(|cue| cue.times().is_some());
    any.then(|| out.trim_start_matches(LINE_BREAK).to_string())
}

fn json_export(transcript: &Transcript, meta: &RenderMeta<'_>) -> String {
    let secs = |ms: Option<u64>| ms.map(|ms| ms as f64 / MILLIS_PER_SECOND);
    let segments: Vec<_> = transcript
        .cues
        .iter()
        .enumerate()
        .map(|(index, cue)| {
            json!({
                "index": index + 1,
                "start_ms": cue.start_ms,
                "end_ms": cue.end_ms,
                "start": secs(cue.start_ms),
                "end": secs(cue.end_ms),
                "speaker": cue.speaker,
                "text": cue.text,
            })
        })
        .collect();
    let plain: Vec<&str> = transcript
        .cues
        .iter()
        .map(|cue| cue.text.as_str())
        .collect();
    let value = json!({
        "schema": TRANSCRIPT_JSON_SCHEMA,
        "source": {"name": meta.source_name, "duration_seconds": meta.media_duration_secs},
        "trimmed": meta.trim,
        "language": meta.language,
        "diarization": diarization_label(meta.speakers),
        "speakers_per_segment": meta.speakers_per_segment,
        "generated_at": meta.generated_at,
        "speakers": transcript.speakers,
        "warnings": meta.warnings,
        "segments": segments,
        "text": plain.join("\n"),
    });
    serde_json::to_string_pretty(&value).unwrap_or_default()
}

/// 说话人开关在响应里的写法。
pub(crate) fn diarization_label(speakers: bool) -> &'static str {
    [DIARIZATION_OFF, DIARIZATION_ON][usize::from(speakers)]
}

/// 按字符数截取预览（不切断多字节字符）。
pub(crate) fn preview(text: &str, max_chars: usize) -> (&str, bool) {
    match text.char_indices().nth(max_chars) {
        Some((cut, _)) => (&text[..cut], true),
        None => (text, false),
    }
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
