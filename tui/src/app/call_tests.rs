//! `take_reply`：嵌套请求替外层收下的应答，外层每圈先从积压里认领（防 `threads_changed` 重拉卡死）。

use std::collections::VecDeque;

use crossterm::event::Event;
use serde_json::json;

use super::take_reply;
use crate::msg::Msg;

fn reply(id: u64) -> Msg {
    Msg::Reply {
        id,
        result: Ok(json!({ "id": id })),
    }
}

#[test]
fn takes_only_the_matching_reply_and_keeps_order_of_the_rest() {
    let mut backlog = VecDeque::from([Msg::Input(Event::FocusGained), reply(7), reply(9)]);
    let got = take_reply(&mut backlog, 9).expect("reply 9 is in backlog");
    assert_eq!(got.ok(), Some(json!({ "id": 9 })));
    assert_eq!(backlog.len(), 2);
    assert!(matches!(backlog[0], Msg::Input(Event::FocusGained)));
    assert!(matches!(backlog[1], Msg::Reply { id: 7, .. }));
}

#[test]
fn leaves_backlog_untouched_when_reply_is_absent() {
    let mut backlog = VecDeque::from([reply(3), Msg::Input(Event::FocusLost)]);
    assert!(take_reply(&mut backlog, 4).is_none());
    assert_eq!(backlog.len(), 2);
}
