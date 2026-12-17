use serde_json::json;

use super::*;

fn titles(id: &str) -> Option<String> {
    match id {
        "t1" => Some("First <chat>".into()),
        "t2" => Some(String::new()),
        _ => None,
    }
}

#[test]
fn parse_send_requires_content_and_client_id() {
    let ok = parse_send(&json!({ "text": "  hi  ", "client_msg_id": "c1" }), titles).unwrap();
    assert_eq!(ok.text, "hi");
    assert_eq!(ok.quotes, 0);
    let empty = parse_send(&json!({ "text": " ", "client_msg_id": "c1" }), titles);
    assert_eq!(empty.unwrap_err().code, code::BAD_REQUEST);
    let no_id = parse_send(&json!({ "text": "hi" }), titles);
    assert_eq!(no_id.unwrap_err().code, code::BAD_REQUEST);
    let long = "a".repeat(MAX_SEND_CHARS + 1);
    let too_long = parse_send(&json!({ "text": long, "client_msg_id": "c" }), titles);
    assert_eq!(too_long.unwrap_err().code, code::BAD_REQUEST);
    let files = json!({ "client_msg_id": "c", "attachments": [{ "path": "/x" }] });
    assert!(parse_send(&files, titles).unwrap().has_files);
}

#[test]
fn quotes_are_deduplicated_capped_and_must_exist() {
    let body = json!({ "client_msg_id": "c", "quote_conversation_ids": ["t1", "t1", "t2"] });
    let parsed = parse_send(&body, titles).unwrap();
    assert_eq!(parsed.quotes, 2);
    assert_eq!(
        parsed.quote,
        r#"<conversation:["First _chat_","t1"]> <conversation:["t2","t2"]>"#
    );
    let legacy = json!({ "client_msg_id": "c", "quote_conversation_id": "t1" });
    assert_eq!(parse_send(&legacy, titles).unwrap().quotes, 1);
    let missing = json!({ "client_msg_id": "c", "text": "x", "quote_conversation_ids": ["nope"] });
    assert_eq!(
        parse_send(&missing, titles).unwrap_err().code,
        code::NOT_FOUND
    );
}

#[test]
fn long_titles_are_clamped_with_an_ellipsis() {
    let marker = quote_marker(&"字".repeat(130), "t9");
    assert!(marker.contains(&format!("{}…", "字".repeat(120))));
}

#[test]
fn placeholders_are_replaced_once_and_unknown_ones_dropped() {
    let known = vec![
        ("f1".to_owned(), "<file:a|a.png|/a>".to_owned()),
        ("f2".to_owned(), "<file:b|b.txt|/b>".to_owned()),
    ];
    let leading = vec!["Q".to_owned(), known[0].1.clone(), known[1].1.clone()];
    let text = place_files("see <file:f2> and <file:f2> <file:zz>", &known, &leading);
    assert_eq!(text, "Q <file:a|a.png|/a>\nsee <file:b|b.txt|/b> and");
    assert_eq!(place_files("", &[], &[String::new()]), "");
    assert_eq!(place_files("", &[], &["Q".to_owned()]), "Q");
}

#[test]
fn skills_come_from_the_pick_list_then_hash_tokens() {
    let picked = json!(["pdf", 3]);
    let named = named_skills("use #docx and #pdf, not a#b", Some(&picked));
    assert_eq!(named, vec!["pdf", "docx"]);
    assert!(named_skills("plain", None).is_empty());
}

#[test]
fn image_media_types_follow_the_extension() {
    assert_eq!(image_media_type("A.JPG"), "image/jpeg");
    assert_eq!(image_media_type("x.bmp"), "image/bmp");
    assert_eq!(image_media_type("noext"), "image/png");
    assert_eq!(file_marker("i", "n.png", "/p"), "<file:i|n.png|/p>");
}
