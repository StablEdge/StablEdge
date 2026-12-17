use super::*;
use serde_json::json;

fn options(raw: RawOptions<'_>) -> TranscribeOptions {
    parse(raw).unwrap()
}

fn code(raw: RawOptions<'_>) -> &'static str {
    parse(raw).unwrap_err().code
}

#[test]
fn speakers_and_timestamps_default_to_off() {
    let plain = options(RawOptions::default());
    assert!(!plain.speakers && !plain.timestamps);
    assert!(plain.formats.is_empty() && plain.trim.is_none());
    assert!(!plain.needs_times());
    assert_eq!(plain.output_label(), OUTPUT_TEXT);
}

#[test]
fn legacy_output_maps_to_the_new_switches() {
    let speakers = options(RawOptions {
        output: Some("speakers"),
        ..Default::default()
    });
    assert!(speakers.speakers && !speakers.timestamps);
    // `timestamps` 不再自动带说话人。
    let timestamps = options(RawOptions {
        output: Some("timestamps"),
        ..Default::default()
    });
    assert!(!timestamps.speakers && timestamps.timestamps);
    assert_eq!(timestamps.output_label(), OUTPUT_TIMESTAMPS);
    let explicit = options(RawOptions {
        speakers: Some(true),
        output: Some("text"),
        ..Default::default()
    });
    assert!(explicit.speakers);
    let bad = RawOptions {
        output: Some("srt"),
        ..Default::default()
    };
    assert_eq!(code(bad), codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT);
}

#[test]
fn formats_are_deduplicated_and_time_formats_need_times() {
    let names = vec![
        "SRT".to_string(),
        ".md".to_string(),
        "srt".to_string(),
        " ".to_string(),
    ];
    let parsed = options(RawOptions {
        formats: &names,
        ..Default::default()
    });
    assert_eq!(parsed.formats, vec![ExportFormat::Srt, ExportFormat::Md]);
    assert!(parsed.needs_times());
    let md_only = vec!["md".to_string(), "txt".to_string()];
    let md = options(RawOptions {
        formats: &md_only,
        ..Default::default()
    });
    assert!(!md.needs_times());
    let unknown = vec!["docx".to_string()];
    let bad = RawOptions {
        formats: &unknown,
        ..Default::default()
    };
    assert_eq!(code(bad), codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT);
}

#[test]
fn trim_accepts_seconds_and_clock_text() {
    let start = json!("00:01:30.5");
    let end = json!(180);
    let parsed = options(RawOptions {
        start: Some(&start),
        end: Some(&end),
        ..Default::default()
    });
    assert_eq!(
        parsed.trim,
        Some(TrimRequest {
            start_secs: 90.5,
            end_secs: Some(180.0)
        })
    );
    assert_eq!(
        parse_time("start", Some(&json!("2:05"))).unwrap(),
        Some(125.0)
    );
    assert_eq!(parse_time("start", Some(&json!(" "))).unwrap(), None);
    assert_eq!(parse_time("start", Some(&Value::Null)).unwrap(), None);
    for bad in [
        json!("1:75"),
        json!("a:b"),
        json!(-1),
        json!("1:2:3:4"),
        json!(true),
    ] {
        assert!(parse_time("start", Some(&bad)).is_err(), "{bad}");
    }
    // 只给 0 起点等于不裁剪。
    let zero = json!(0);
    let none = options(RawOptions {
        start: Some(&zero),
        ..Default::default()
    });
    assert_eq!(none.trim, None);
}

#[test]
fn trim_must_be_ordered_and_inside_the_media() {
    let start = json!(60);
    let end = json!(30);
    let reversed = RawOptions {
        start: Some(&start),
        end: Some(&end),
        ..Default::default()
    };
    assert_eq!(code(reversed), codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT);
    let request = TrimRequest {
        start_secs: 60.0,
        end_secs: Some(500.0),
    };
    let (trim, clamped) = request.resolve(300.0).unwrap();
    assert_eq!(
        trim,
        Trim {
            start: 60.0,
            end: 300.0
        }
    );
    assert!(clamped);
    assert_eq!(trim.seconds(), 240.0);
    let open = TrimRequest {
        start_secs: 10.0,
        end_secs: None,
    };
    assert_eq!(
        open.resolve(300.0).unwrap(),
        (
            Trim {
                start: 10.0,
                end: 300.0
            },
            false
        )
    );
    let outside = request.resolve(30.0).unwrap_err();
    assert_eq!(outside.code, codes::MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE);
}

#[test]
fn language_hint_is_validated() {
    assert_eq!(parse_language(None).unwrap(), None);
    assert_eq!(parse_language(Some("")).unwrap(), None);
    assert_eq!(
        parse_language(Some(" en-US ")).unwrap().as_deref(),
        Some("en-US")
    );
    assert!(parse_language(Some("zh&x=1")).is_err());
    assert!(parse_language(Some(&"a".repeat(LANGUAGE_MAX_CHARS + 1))).is_err());
}
