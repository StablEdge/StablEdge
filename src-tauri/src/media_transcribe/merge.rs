//! 合并各段识别结果为统一的逐句结构（纯函数），各种输出都从它渲染（见 [`super::render`]）。
//!
//! - 时间：识别服务给的是相对本段开头的整数毫秒，加上本段在原文件里的起点（含裁剪起点）；
//! - 说话人：开关关着时一律丢掉；开着且分了多段时，标签前加段号（`P2-SPK0`），因为各段的
//!   编号由识别服务逐段给出，跨段同一个编号不一定是同一个人；
//! - 对话行 `SPK0：……` 拆成说话人和正文；拆不出标签的整行当正文。

use super::constants::{
    MILLIS_PER_SECOND, SEGMENT_LABEL_PREFIX, SEGMENT_LABEL_SEPARATOR, SPEAKER_LABEL_MAX_CHARS,
    WARNING_SPEAKERS_PER_SEGMENT, WARNING_SPEAKER_MISSING, WARNING_TIMESTAMPS_MISSING,
};
use crate::asr_client::AsrResult;

/// 对话行里说话人与正文之间的分隔（全角在前，和识别服务的写法一致）。
const LABEL_SEPARATORS: [char; 2] = ['：', ':'];

/// 一句识别结果；时间是相对本段开头的毫秒。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Sentence {
    pub speaker: Option<String>,
    pub text: String,
    pub start_ms: Option<u64>,
    pub end_ms: Option<u64>,
}

/// 一段的识别结果，形状和识别服务返回的一致。
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum SegmentResult {
    Text(String),
    Dialogue(Vec<String>),
    Sentences(Vec<Sentence>),
}

impl SegmentResult {
    pub(crate) fn from_asr(result: AsrResult) -> Self {
        match result {
            AsrResult::Text(text) => Self::Text(text),
            AsrResult::Dialogue(lines) => Self::Dialogue(lines),
            AsrResult::Sentences(sentences) => Self::Sentences(
                sentences
                    .into_iter()
                    .map(|sentence| Sentence {
                        speaker: sentence.speaker,
                        text: sentence.text,
                        start_ms: sentence.start_ms,
                        end_ms: sentence.end_ms,
                    })
                    .collect(),
            ),
        }
    }
}

/// 一段结果和它在原文件里的起点（毫秒）。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SegmentPart {
    pub offset_ms: u64,
    pub result: SegmentResult,
}

/// 秒 → 毫秒（四舍五入，负数按 0）。
pub(crate) fn secs_to_ms(secs: f64) -> u64 {
    (secs.max(0.0) * MILLIS_PER_SECOND).round() as u64
}

/// 合并后的一句：时间相对原文件。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Cue {
    pub start_ms: Option<u64>,
    pub end_ms: Option<u64>,
    pub speaker: Option<String>,
    pub text: String,
}

impl Cue {
    /// 起止时间都在时才算有时间。
    pub(crate) fn times(&self) -> Option<(u64, u64)> {
        self.start_ms.zip(self.end_ms)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Transcript {
    pub cues: Vec<Cue>,
    /// 出现过的说话人标签，按首次出现排序。
    pub speakers: Vec<String>,
    /// 要了说话人，但一句都没带。
    pub speaker_missing: bool,
    /// 要了时间，但有句子没带毫秒时间。
    pub timestamps_missing: bool,
}

impl Transcript {
    /// 给 Agent 的提醒（`WARNING_*`）；`parts` 是分了几段。
    pub(crate) fn warnings(&self, parts: usize) -> Vec<&'static str> {
        let flags = [
            (self.speaker_missing, WARNING_SPEAKER_MISSING),
            (
                parts > 1 && !self.speakers.is_empty(),
                WARNING_SPEAKERS_PER_SEGMENT,
            ),
            (self.timestamps_missing, WARNING_TIMESTAMPS_MISSING),
        ];
        flags
            .into_iter()
            .filter_map(|(on, warning)| on.then_some(warning))
            .collect()
    }
}

/// 合并各段。`speakers` / `times` 是这次要不要说话人、要不要时间。
pub(crate) fn merge(parts: &[SegmentPart], speakers: bool, times: bool) -> Transcript {
    let multi = parts.len() > 1;
    let mut cues = Vec::new();
    for (index, part) in parts.iter().enumerate() {
        let label = |raw: Option<&str>| {
            let raw = raw.map(str::trim).filter(|s| !s.is_empty() && speakers)?;
            Some(if multi {
                format!(
                    "{SEGMENT_LABEL_PREFIX}{}{SEGMENT_LABEL_SEPARATOR}{raw}",
                    index + 1
                )
            } else {
                raw.to_string()
            })
        };
        let mut push = |speaker: Option<String>, text: &str, times: Option<(u64, u64)>| {
            let text = text.trim();
            if text.is_empty() {
                return;
            }
            let shift = |ms: u64| part.offset_ms.saturating_add(ms);
            cues.push(Cue {
                start_ms: times.map(|(start, _)| shift(start)),
                end_ms: times.map(|(_, end)| shift(end)),
                speaker,
                text: text.to_string(),
            });
        };
        match &part.result {
            SegmentResult::Text(text) => push(None, text, None),
            SegmentResult::Dialogue(lines) => lines.iter().for_each(|line| {
                let (speaker, text) = split_label(line);
                push(label(speaker), text, None);
            }),
            SegmentResult::Sentences(sentences) => sentences.iter().for_each(|sentence| {
                let times = sentence.start_ms.zip(sentence.end_ms);
                push(label(sentence.speaker.as_deref()), &sentence.text, times);
            }),
        }
    }
    let mut labels: Vec<String> = Vec::new();
    for speaker in cues.iter().filter_map(|cue| cue.speaker.as_ref()) {
        if !labels.contains(speaker) {
            labels.push(speaker.clone());
        }
    }
    Transcript {
        speaker_missing: speakers && !cues.is_empty() && labels.is_empty(),
        timestamps_missing: times && cues.iter().any(|cue| cue.times().is_none()),
        speakers: labels,
        cues,
    }
}

/// `SPK0：你好` → (`SPK0`, `你好`)。标签不能为空、不能含空白、不能太长，否则整行当正文。
fn split_label(line: &str) -> (Option<&str>, &str) {
    let line = line.trim();
    let Some((label, text)) = line.split_once(&LABEL_SEPARATORS[..]) else {
        return (None, line);
    };
    let label = label.trim();
    let looks_like_label = !label.is_empty()
        && label.chars().count() <= SPEAKER_LABEL_MAX_CHARS
        && !label.chars().any(char::is_whitespace);
    if looks_like_label {
        (Some(label), text)
    } else {
        (None, line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sentence(speaker: Option<&str>, text: &str, start: u64, end: u64) -> Sentence {
        Sentence {
            speaker: speaker.map(str::to_string),
            text: text.to_string(),
            start_ms: Some(start),
            end_ms: Some(end),
        }
    }

    fn part(offset_ms: u64, result: SegmentResult) -> SegmentPart {
        SegmentPart { offset_ms, result }
    }

    #[test]
    fn text_segments_are_kept_in_order_skipping_blanks() {
        let parts = [
            part(0, SegmentResult::Text(" 第一段 ".into())),
            part(600_000, SegmentResult::Text("   ".into())),
            part(1_200_000, SegmentResult::Text("第三段".into())),
        ];
        let merged = merge(&parts, false, false);
        let texts: Vec<&str> = merged.cues.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, ["第一段", "第三段"]);
        assert!(!merged.speaker_missing && !merged.timestamps_missing);
    }

    #[test]
    fn dialogue_lines_are_split_into_speaker_and_text() {
        let lines = vec!["SPK0：你好".into(), "".into(), "注意 事项：别动".into()];
        let merged = merge(&[part(0, SegmentResult::Dialogue(lines))], true, false);
        assert_eq!(merged.cues[0].speaker.as_deref(), Some("SPK0"));
        assert_eq!(merged.cues[0].text, "你好");
        assert_eq!(merged.cues[1].speaker, None);
        assert_eq!(merged.cues[1].text, "注意 事项：别动");
        assert_eq!(merged.speakers, ["SPK0"]);
    }

    #[test]
    fn sentence_times_are_shifted_and_labels_carry_the_part_when_split() {
        let parts = [
            part(
                0,
                SegmentResult::Sentences(vec![sentence(Some("SPK0"), "开场", 1_000, 2_500)]),
            ),
            part(
                600_000,
                SegmentResult::Sentences(vec![
                    sentence(Some("SPK0"), "继续", 500, 3_000),
                    sentence(Some(" "), "", 4_000, 5_000),
                ]),
            ),
        ];
        let merged = merge(&parts, true, true);
        assert_eq!(merged.cues.len(), 2);
        assert_eq!(merged.cues[0].speaker.as_deref(), Some("P1-SPK0"));
        assert_eq!(merged.cues[1].speaker.as_deref(), Some("P2-SPK0"));
        assert_eq!(merged.cues[1].times(), Some((600_500, 603_000)));
        assert_eq!(merged.speakers, ["P1-SPK0", "P2-SPK0"]);
    }

    #[test]
    fn speakers_are_dropped_when_off_and_reported_missing_when_absent() {
        let with = SegmentResult::Sentences(vec![sentence(Some("SPK1"), "一", 0, 10)]);
        let off = merge(&[part(0, with)], false, true);
        assert_eq!(off.cues[0].speaker, None);
        assert!(off.speakers.is_empty() && !off.speaker_missing);
        let without = SegmentResult::Sentences(vec![sentence(None, "一", 0, 10)]);
        assert!(merge(&[part(0, without)], true, true).speaker_missing);
        let untimed = SegmentResult::Sentences(vec![Sentence {
            speaker: None,
            text: "一".into(),
            start_ms: Some(0),
            end_ms: None,
        }]);
        assert!(merge(&[part(0, untimed)], false, true).timestamps_missing);
    }

    #[test]
    fn seconds_round_to_millis() {
        assert_eq!(secs_to_ms(44.333_4), 44_333);
        assert_eq!(secs_to_ms(-1.0), 0);
    }
}
