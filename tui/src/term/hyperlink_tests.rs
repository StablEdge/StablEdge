use super::*;
use ratatui::style::Color;

#[test]
fn wraps_text_and_strips_control_characters() {
    let wrapped = wrap("https://a.example/x?\x1b]0;evil\x07y", "a\x1bb");
    assert_eq!(
        wrapped,
        "\x1b]8;;https://a.example/x?]0;evily\x1b\\ab\x1b]8;;\x1b\\"
    );
}

#[test]
fn writes_nothing_without_links_and_restores_the_cursor() {
    let mut out = Vec::new();
    write(&mut out, &[]).expect("写内存");
    assert!(out.is_empty());
    let link = Link {
        x: 3,
        y: 4,
        text: "https://a.example".to_owned(),
        url: "https://a.example/full".to_owned(),
        style: Style::default().fg(Color::Blue),
    };
    write(&mut out, &[link]).expect("写内存");
    let text = String::from_utf8(out).expect("utf8");
    assert!(text.starts_with("\x1b7"));
    assert!(text.ends_with("\x1b8"));
    assert!(text.contains("\x1b[5;4H"));
    assert!(text.contains(&wrap("https://a.example/full", "https://a.example")));
}
