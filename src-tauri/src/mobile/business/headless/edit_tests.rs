use serde_json::json;

use super::*;

fn catalog(keys: &[&str]) -> Catalog {
    Catalog {
        keys: keys.iter().map(|key| (*key).to_owned()).collect(),
        items: keys.iter().map(|key| json!({ "key": key })).collect(),
    }
}

#[test]
fn text_needs_words_or_files_and_stays_under_the_limit() {
    assert!(text_ok("hello", false));
    assert!(text_ok("", true));
    assert!(!text_ok("", false));
    let longest = "a".repeat(MAX_SEND_CHARS);
    assert!(text_ok(&longest, false));
    let too_long = "a".repeat(MAX_SEND_CHARS + 1);
    assert!(!text_ok(&too_long, true));
    // 按 UTF-16 码元计：一个表情占两个。
    let emoji = "😀".repeat(MAX_SEND_CHARS / 2 + 1);
    assert!(!text_ok(&emoji, false));
}

#[test]
fn message_is_found_by_segment_id_only() {
    let segments = vec![
        json!({ "id": "m1", "turnId": "turn-1", "segType": "user" }),
        json!({ "id": "m2", "turnId": "turn-2", "segType": "user" }),
    ];
    let found = find_message(&segments, "m2").expect("m2 exists");
    assert_eq!(found["turnId"], "turn-2");
    assert!(find_message(&segments, "turn-1").is_none());
    assert!(find_message(&segments, "missing").is_none());
    assert!(find_message(&segments, "").is_none());
}

#[test]
fn only_own_user_messages_can_be_edited() {
    assert!(is_own(&json!({ "segType": "user" })));
    assert!(is_own(
        &json!({ "segType": "user", "metadata": { "systemOrigin": null, "peerMessages": false } })
    ));
    assert!(!is_own(&json!({ "segType": "text" })));
    assert!(!is_own(
        &json!({ "segType": "user", "metadata": { "systemOrigin": "subagent" } })
    ));
    assert!(!is_own(
        &json!({ "segType": "user", "metadata": { "peerMessages": [{ "id": "p1" }] } })
    ));
}

#[test]
fn model_must_be_in_the_catalog_to_truncate() {
    let models = catalog(&["m-a", "m-b"]);
    assert!(model_authorized(&models, Some("m-b")));
    assert!(model_authorized(&models, Some(" m-a ")));
    assert!(!model_authorized(&models, Some("auto")));
    assert!(!model_authorized(&models, Some("")));
    assert!(!model_authorized(&models, None));
    assert!(!model_authorized(&catalog(&[]), Some("m-a")));
}

#[test]
fn kept_files_are_known_by_marker_id_and_by_index() {
    let photo = compose::file_marker("f-photo", "a.png", "C:/in/a.png");
    let doc = compose::file_marker("f-doc", "b.txt", "C:/in/b.txt");
    let kept = attach::kept_files(&format!("{photo}\n{doc}\nlook"));
    assert_eq!(
        kept.by_id,
        vec![
            ("f-photo".to_owned(), photo.clone()),
            ("0".to_owned(), photo.clone()),
            ("f-doc".to_owned(), doc.clone()),
            ("1".to_owned(), doc),
        ]
    );
    assert_eq!(kept.images.len(), 1);
    assert_eq!(kept.images[0]["path"], "C:/in/a.png");
    assert!(attach::kept_files("plain words").by_id.is_empty());
}

#[test]
fn edits_carry_no_quote_and_no_client_id() {
    let parsed = parsed_of("new text".into(), true);
    assert_eq!(parsed.text, "new text");
    assert_eq!(parsed.quote, "");
    assert_eq!(parsed.quotes, 0);
    assert_eq!(parsed.client_id, "");
    assert!(parsed.has_files);
}
