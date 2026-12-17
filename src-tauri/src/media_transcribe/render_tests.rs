use super::*;
use crate::media_transcribe::merge::{merge, SegmentPart, SegmentResult, Sentence};

fn timed(speaker: Option<&str>, text: &str, start: u64, end: u64) -> Sentence {
    Sentence {
        speaker: speaker.map(str::to_string),
        text: text.to_string(),
        start_ms: Some(start),
        end_ms: Some(end),
    }
}

/// 有说话人的两句 + 同一说话人的第三句。
fn with_speakers() -> Transcript {
    let sentences = vec![
        timed(Some("SPK0"), "大家好。", 60_070, 62_350),
        timed(Some("SPK1"), "开始吧", 62_350, 64_000),
        timed(Some("SPK1"), "OK <go>", 64_000, 65_500),
    ];
    let parts = [SegmentPart {
        offset_ms: 0,
        result: SegmentResult::Sentences(sentences),
    }];
    merge(&parts, true, true)
}

fn without_speakers() -> Transcript {
    let sentences = vec![
        timed(None, "第一句。", 0, 1_500),
        timed(None, "第二句。", 1_500, 3_000),
    ];
    let parts = [SegmentPart {
        offset_ms: 0,
        result: SegmentResult::Sentences(sentences),
    }];
    merge(&parts, false, true)
}

fn meta(speakers: bool, timestamps: bool) -> RenderMeta<'static> {
    RenderMeta {
        source_name: "meeting.mp4",
        media_duration_secs: 3_600.0,
        trim: Some(Trim {
            start: 60.0,
            end: 180.0,
        }),
        language: Some("zh"),
        speakers,
        timestamps,
        speakers_per_segment: false,
        generated_at: "2026-11-17T21:00:00+08:00",
        warnings: &[],
    }
}

#[test]
fn timestamps_are_formatted_from_millis() {
    assert_eq!(format_timestamp(65_200), "001:05.20");
    assert_eq!(format_timestamp(7_500_000), "125:00.00");
    assert_eq!(format_timestamp(59_999), "001:00.00");
    assert_eq!(clock_ms(3_723_045, ','), "01:02:03,045");
}

#[test]
fn inline_text_merges_adjacent_speakers_or_lists_timed_lines() {
    let transcript = with_speakers();
    assert_eq!(
        inline(&transcript, false),
        "SPK0：大家好。\nSPK1：开始吧 OK <go>"
    );
    let timed = inline(&transcript, true);
    assert_eq!(
        timed.lines().next(),
        Some("[001:00.07 - 001:02.35] SPK0: 大家好。")
    );
    assert_eq!(inline(&without_speakers(), false), "第一句。\n第二句。");
    assert_eq!(
        inline(&without_speakers(), true),
        "[000:00.00 - 000:01.50] 第一句。\n[000:01.50 - 000:03.00] 第二句。"
    );
}

#[test]
fn srt_and_vtt_use_standard_cues_and_speaker_marks() {
    let transcript = with_speakers();
    let srt = export(ExportFormat::Srt, &transcript, &meta(true, false)).unwrap();
    assert!(srt.starts_with("1\n00:01:00,070 --> 00:01:02,350\n[SPK0] 大家好。\n"));
    assert!(srt.contains("\n3\n00:01:04,000 --> 00:01:05,500\n[SPK1] OK <go>\n"));
    let vtt = export(ExportFormat::Vtt, &transcript, &meta(true, false)).unwrap();
    assert!(vtt.starts_with("WEBVTT\n\n00:01:00.070 --> 00:01:02.350\n<v SPK0>大家好。\n"));
    assert!(vtt.contains("<v SPK1>OK &lt;go&gt;"));
    let plain = export(ExportFormat::Srt, &without_speakers(), &meta(false, false)).unwrap();
    assert!(plain.contains("00:00:00,000 --> 00:00:01,500\n第一句。\n"));
    assert!(!plain.contains('['));
}

#[test]
fn subtitles_skip_untimed_cues_and_never_invent_times() {
    let parts = [SegmentPart {
        offset_ms: 0,
        result: SegmentResult::Text("没有时间".into()),
    }];
    let untimed = merge(&parts, false, true);
    assert!(export(ExportFormat::Srt, &untimed, &meta(false, true)).is_none());
    assert!(export(ExportFormat::Vtt, &untimed, &meta(false, true)).is_none());
    assert!(export(ExportFormat::Json, &untimed, &meta(false, true)).is_some());
    // 旧任务的句子时间是 null：跳过这句，编号连续，不编时间。
    let mut missing = timed(None, "缺时间", 0, 0);
    (missing.start_ms, missing.end_ms) = (None, None);
    let sentences = vec![
        timed(None, "一", 0, 900),
        missing,
        timed(None, "三", 2_000, 2_500),
    ];
    let parts = [SegmentPart {
        offset_ms: 0,
        result: SegmentResult::Sentences(sentences),
    }];
    let mixed = merge(&parts, false, true);
    let srt = export(ExportFormat::Srt, &mixed, &meta(false, true)).unwrap();
    assert!(!srt.contains("缺时间"));
    assert!(srt.contains("\n2\n00:00:02,000 --> 00:00:02,500\n三\n"));
    let vtt = export(ExportFormat::Vtt, &mixed, &meta(false, true)).unwrap();
    assert!(!vtt.contains("缺时间"));
}

#[test]
fn markdown_has_header_table_and_speaker_paragraphs() {
    let md = export(ExportFormat::Md, &with_speakers(), &meta(true, true)).unwrap();
    assert!(md.starts_with("# 转写：meeting.mp4\n"));
    assert!(md.contains("| 时长 | 01:00:00 |"));
    assert!(md.contains("| 裁剪 | 00:01:00 – 00:03:00 |"));
    assert!(md.contains("| 句数 | 3 |"));
    assert!(md.contains("**SPK0** `[00:01:00]` 大家好。\n"));
    assert!(md.contains("**SPK1** `[00:01:02]` 开始吧 OK <go>\n"));
    let plain = export(ExportFormat::Md, &without_speakers(), &meta(false, false)).unwrap();
    assert!(plain.contains("\n第一句。\n\n第二句。\n"));
    assert!(!plain.contains("**"));
}

#[test]
fn json_export_follows_the_schema_without_model_names() {
    let text = export(ExportFormat::Json, &with_speakers(), &meta(true, true)).unwrap();
    let value: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(value["schema"], TRANSCRIPT_JSON_SCHEMA);
    assert_eq!(value["source"]["name"], "meeting.mp4");
    assert_eq!(value["trimmed"]["start"], 60.0);
    assert_eq!(value["diarization"], "on");
    assert_eq!(value["speakers"], json!(["SPK0", "SPK1"]));
    let first = &value["segments"][0];
    assert_eq!(first["index"], 1);
    assert_eq!(first["start_ms"], 60_070);
    assert_eq!(first["start"], 60.07);
    assert_eq!(first["speaker"], "SPK0");
    assert!(value.get("model").is_none());
    let plain = export(ExportFormat::Json, &without_speakers(), &meta(false, true)).unwrap();
    let value: serde_json::Value = serde_json::from_str(&plain).unwrap();
    assert_eq!(value["diarization"], "off");
    assert_eq!(value["segments"][1]["speaker"], serde_json::Value::Null);
    assert_eq!(value["text"], "第一句。\n第二句。");
}

#[test]
fn preview_cuts_on_char_boundaries() {
    assert_eq!(preview("你好世界", 2), ("你好", true));
    assert_eq!(preview("你好", 2), ("你好", false));
    assert_eq!(preview("", 5), ("", false));
}
