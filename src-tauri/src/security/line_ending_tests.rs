//! 主导换行统计与统一的单测；`encode_for_agent_write` 的端到端用例在
//! `text_encoding_stream_tests.rs`。

use super::*;

#[test]
fn stats_count_crlf_and_lf_and_treat_abnormal_runs_as_crlf() {
    let stats = LineEndingStats::of(b"a\r\nb\nc\r\r\nd\re");
    assert_eq!((stats.crlf, stats.lf), (2, 1));
    assert_eq!(stats.dominant(), Some(LineEnding::Crlf));
}

#[test]
fn stats_across_chunk_boundary_keep_crlf() {
    let mut stats = LineEndingStats::default();
    stats.feed(b"a\r");
    stats.feed(b"\nb\n");
    assert_eq!((stats.crlf, stats.lf), (1, 1));
}

#[test]
fn tie_or_no_newline_has_no_dominant() {
    assert_eq!(LineEndingStats::of(b"a\r\nb\n").dominant(), None);
    assert_eq!(LineEndingStats::of(b"no newline").dominant(), None);
    assert_eq!(LineEndingStats::of(b"").dominant(), None);
}

#[test]
fn normalize_to_crlf_does_not_double_convert() {
    let got = normalize_line_endings("a\nb\r\nc\n", LineEnding::Crlf);
    assert_eq!(got, "a\r\nb\r\nc\r\n");
}

#[test]
fn normalize_to_lf_strips_single_cr_only() {
    let got = normalize_line_endings("a\r\nb\nc\r\n", LineEnding::Lf);
    assert_eq!(got, "a\nb\nc\n");
}

#[test]
fn abnormal_sequences_and_lone_cr_are_preserved() {
    let input = "a\r\r\nb\rc\n";
    assert_eq!(
        normalize_line_endings(input, LineEnding::Crlf),
        "a\r\r\nb\rc\r\n"
    );
    assert_eq!(normalize_line_endings(input, LineEnding::Lf), input);
}

#[test]
fn already_aligned_content_is_borrowed() {
    assert!(matches!(
        normalize_line_endings("a\r\nb", LineEnding::Crlf),
        Cow::Borrowed(_)
    ));
    assert!(matches!(
        normalize_line_endings("a\nb", LineEnding::Lf),
        Cow::Borrowed(_)
    ));
}

#[test]
fn multibyte_text_survives_normalization() {
    let got = normalize_line_endings("中文\n表情😀\r\n", LineEnding::Crlf);
    assert_eq!(got, "中文\r\n表情😀\r\n");
}

#[test]
fn align_without_stats_keeps_content() {
    assert_eq!(align_line_endings(None, "a\nb\r\n"), "a\nb\r\n");
}

#[test]
fn scan_file_matches_in_memory_stats() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big.txt");
    let mut bytes = vec![b'x'; ENCODING_DETECT_CHUNK_BYTES - 1];
    bytes.extend_from_slice(b"\r\n\r\nend\n");
    std::fs::write(&path, &bytes).unwrap();
    assert_eq!(
        scan_file_line_endings(&path).unwrap(),
        LineEndingStats::of(&bytes)
    );
}
