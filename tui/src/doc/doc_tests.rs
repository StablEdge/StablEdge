//! `/doc`、`/media`：字面值钉死、能力位、参数拆分、显示用的小函数、转写参数。

use serde_json::json;

use super::media::clip;
use super::*;
use crate::protocol::doc::{events, methods, stages, PARAM_CONFIRM};

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|word| (*word).to_owned()).collect()
}

#[test]
fn wire_literals_match_the_host() {
    assert_eq!(methods::OFFICE_VERSIONS_LIST, "office.versions.list");
    assert_eq!(methods::OFFICE_VERSIONS_RESTORE, "office.versions.restore");
    assert_eq!(methods::OFFICE_INSPECT, "office.inspect");
    assert_eq!(methods::OFFICE_XLSX_READ_RANGE, "office.xlsx.read_range");
    assert_eq!(methods::OFFICE_XLSX_QUERY, "office.xlsx.query");
    assert_eq!(methods::OFFICE_OPEN_EXTERNAL, "office.open_external");
    assert_eq!(methods::MEDIA_SAVE_COPY, "media.save_copy");
    assert_eq!(methods::MEDIA_TRANSCRIBE, "media.transcribe");
    assert_eq!(
        events::MEDIA_TRANSCRIBE_PROGRESS,
        "media.transcribe_progress"
    );
    assert_eq!((stages::DONE, stages::FAILED), ("done", "failed"));
    assert_eq!(PARAM_CONFIRM, "confirm");
    assert_eq!(OFFICE_READ, "office.read");
    assert_eq!(OFFICE_RESTORE, "office.restore");
    assert_eq!(MEDIA_MANAGE, "media.manage");
}

#[test]
fn commands_follow_the_host_capabilities() {
    publish_available(&host(json!([OFFICE_READ])));
    assert_eq!(command_visible(DOC_COMMAND), Some(true));
    assert_eq!(command_visible(MEDIA_COMMAND), Some(false));
    assert!(!restore_available(), "恢复另要 office.restore");
    publish_available(&host(json!([OFFICE_READ, OFFICE_RESTORE, MEDIA_MANAGE])));
    assert_eq!(command_visible(MEDIA_COMMAND), Some(true));
    assert!(restore_available());
    publish_available(&HostInfo::parse(&json!({})));
    assert_eq!(
        command_visible(DOC_COMMAND),
        Some(false),
        "不报清单的老宿主没有"
    );
    assert_eq!(command_visible(MEDIA_COMMAND), Some(false));
    assert_eq!(command_visible("help"), None, "别的命令不归这里管");
}

#[test]
fn group_registers_both_commands_and_their_aliases() {
    let names: Vec<&str> = GROUP.commands.iter().map(|c| c.name).collect();
    assert_eq!(names, [DOC_COMMAND, MEDIA_COMMAND]);
    assert_eq!(
        GROUP.aliases,
        [
            (DOC_COMMAND, DOC_ALIAS_KEY),
            (MEDIA_COMMAND, MEDIA_ALIAS_KEY)
        ]
    );
    assert_eq!(DOC_ALIAS_KEY, "tui:doc.command.alias");
    assert_ne!(DOC_COMMAND, "office", "/office 归团队办公室");
}

#[test]
fn split_args_keeps_quoted_spaces_and_backslashes() {
    assert_eq!(
        split_args(r#"read "D:\My Files\a.xlsx" A1:B2"#),
        words(&["read", r"D:\My Files\a.xlsx", "A1:B2"])
    );
    assert_eq!(
        split_args("  versions   a.docx "),
        words(&["versions", "a.docx"])
    );
    assert_eq!(
        split_args(r#"find a.xlsx """#),
        words(&["find", "a.xlsx", ""])
    );
    assert!(split_args("   ").is_empty());
}

#[test]
fn column_letters_and_cell_names() {
    assert_eq!(col_letters(0), "A");
    assert_eq!(col_letters(25), "Z");
    assert_eq!(col_letters(26), "AA");
    assert_eq!(col_letters(701), "ZZ");
    assert_eq!(col_letters(702), "AAA");
    assert_eq!(cell_name(2, 1), "B3");
}

#[test]
fn size_labels() {
    assert_eq!(size_label(512), "512 B");
    assert_eq!(size_label(1536), "1.5 KB");
    assert_eq!(size_label(3 * 1024 * 1024), "3.0 MB");
}

#[test]
fn listed_versions_need_both_ids() {
    let record = json!({
        "versionId": "v1", "threadId": "office-manual", "path": "a.docx",
        "createdAtMs": 0, "byteSize": 10,
    });
    let version = listed_version(&record).expect("完整记录");
    assert_eq!(
        (
            version.path.as_str(),
            version.thread_id.as_str(),
            version.version_id.as_str()
        ),
        ("a.docx", "office-manual", "v1")
    );
    assert!(listed_version(&json!({ "versionId": "v1" })).is_none());
    set_listed(vec![version.clone()]);
    assert_eq!(listed(1), Some(version));
    assert_eq!(listed(0), None);
    assert_eq!(listed(2), None);
    set_listed(Vec::new());
}

#[test]
fn confirm_word_is_case_insensitive() {
    assert!(is_confirm_word("yes"));
    assert!(is_confirm_word("YES"));
    assert!(!is_confirm_word("no"));
}

#[test]
fn find_query_matches_the_session_query_shape() {
    let query = find_query("total", 50);
    assert_eq!(query["kind"], "find");
    assert_eq!(query["text"], "total");
    assert_eq!(query["lookIn"], "values");
    assert_eq!(query["matchCase"], false);
    assert_eq!(query["limit"], 50);
    assert!(query["sheetId"].is_null() && query["range"].is_null());
}

#[test]
fn range_rows_and_hits_render_a1_names() {
    let row = json!({ "r": 2, "cells": [{ "c": 0, "v": "x" }, { "c": 3, "v": "12" }] });
    assert_eq!(range_row(&row), "A3=x  D3=12");
    let sheets = [json!({ "sheetId": "s2", "name": "Data" })];
    assert_eq!(
        hit_label(&json!({ "sheetId": "s2", "r": 0, "c": 1 }), &sheets),
        "Data!B1"
    );
    assert_eq!(hit_label(&json!({ "r": 0, "c": 0 }), &sheets), "!A1");
}

#[test]
fn transcribe_options_map_to_tool_params() {
    let params = transcribe_params(
        "a.mp3",
        &words(&["SRT", "speakers", "start=1:30", "end=95", "lang=zh"]),
    )
    .expect("认得的选项");
    assert_eq!(params["path"], "a.mp3");
    assert_eq!(params["formats"], json!(["srt"]));
    assert_eq!(params["speakers"], true);
    assert_eq!(params["start"], "1:30");
    assert_eq!(params["end"], 95.0);
    assert_eq!(params["language"], "zh");
    assert!(params.get("timestamps").is_none());
    assert!(transcribe_params("a.mp3", &words(&["save_to=x.txt"])).is_none());
    assert!(transcribe_params("a.mp3", &[])
        .expect("没有选项")
        .get("formats")
        .is_none());
}

#[test]
fn long_transcripts_are_clipped() {
    assert_eq!(clip("short"), "short");
    let long = "字".repeat(2001);
    let shown = clip(&long);
    assert_eq!(shown.chars().count(), 2001);
    assert!(shown.ends_with('…'));
}
