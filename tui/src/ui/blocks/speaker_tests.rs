//! 办公室负责人的说话人标签：只在一段回复的第一块上，插在块前空行之后。

use super::*;
use crate::theme::{Depth, GlyphSet, RenderProfile};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn reply(text: &str) -> Block {
    Block::Assistant {
        text: text.to_owned(),
        iteration: String::new(),
    }
}

fn text_of(line: &Line<'_>) -> String {
    line.spans.iter().map(|s| s.content.as_ref()).collect()
}

#[test]
fn only_the_first_block_of_a_reply_gets_a_speaker() {
    let user = Block::User("hi".to_owned());
    let first = reply("a");
    assert!(starts_reply(&first, Some(&user)));
    assert!(starts_reply(&first, None));
    assert!(!starts_reply(&reply("b"), Some(&first)));
    assert!(!starts_reply(&user, None));
}

#[test]
fn speaker_goes_after_the_gap_line() {
    let mut lines = vec![Line::default(), Line::from("body")];
    speaker(&THEME, "Lead · Ann", &mut lines);
    assert_eq!(lines.len(), 3);
    assert_eq!(text_of(&lines[0]), "");
    assert!(text_of(&lines[1]).ends_with("Lead · Ann"));
    let mut tight = vec![Line::from("body")];
    speaker(&THEME, "Lead", &mut tight);
    assert!(text_of(&tight[0]).ends_with("Lead"));
    assert_eq!(text_of(&tight[1]), "body");
}
