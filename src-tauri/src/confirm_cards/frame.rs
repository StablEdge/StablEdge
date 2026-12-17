//! 从一帧流式内容里挑出宿主要执行的确认卡。
//!
//! 只认 `type = ask_user_question` 的帧，帧上的 `question_id` 是作答用的提问 id；`questions[]` 里
//! `input_kind` 是这三类（见 [`Kind::from_input_kind`]）的才算。其余帧、其余 `input_kind`、
//! 不认识的字段一律不管（图形版照旧按自己的规则显示）。题目 id 的取法同图形版 `streamMisc.ts`：
//! `id`，没有取 `question_id`，再没有按序号 `q1`、`q2`……

use serde_json::Value;

use super::registry::CardKey;
use super::Kind;
use crate::commands::agent::constants::sse::TYPE_FIELD;

/// 提问帧的 `type`（客户端 `tui/src/protocol.rs` 同名常量）。
const QUESTION_FRAME_TYPE: &str = "ask_user_question";
const QUESTION_ID_FIELD: &str = "question_id";
const QUESTIONS_FIELD: &str = "questions";
const INPUT_KIND_FIELD: &str = "input_kind";
const ITEM_ID_FIELD: &str = "id";
const ITEM_ID_PREFIX: &str = "q";

/// 帧里的一张确认卡：键、卡类、整道题（执行时再解析题面）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ObservedCard {
    pub key: CardKey,
    pub kind: Kind,
    pub question: Value,
}

fn id_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// 这一帧里宿主要执行的确认卡；不是提问帧或没有这三类卡时为空。
pub(crate) fn cards_in(frame: &Value) -> Vec<ObservedCard> {
    if frame.get(TYPE_FIELD).and_then(Value::as_str) != Some(QUESTION_FRAME_TYPE) {
        return Vec::new();
    }
    let Some(question_id) = id_text(frame.get(QUESTION_ID_FIELD)) else {
        return Vec::new();
    };
    let Some(items) = frame.get(QUESTIONS_FIELD).and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            let input_kind = item.get(INPUT_KIND_FIELD).and_then(Value::as_str)?;
            let kind = Kind::from_input_kind(input_kind)?;
            let sub_id = id_text(item.get(ITEM_ID_FIELD))
                .or_else(|| id_text(item.get(QUESTION_ID_FIELD)))
                .unwrap_or_else(|| format!("{ITEM_ID_PREFIX}{}", index + 1));
            Some(ObservedCard {
                key: CardKey {
                    question_id: question_id.clone(),
                    sub_id,
                },
                kind,
                question: item.clone(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frame(questions: Value) -> Value {
        json!({ "type": "ask_user_question", "question_id": "Q1", "stream_id": "s", "questions": questions })
    }

    #[test]
    fn picks_the_three_confirm_kinds() {
        let cards = cards_in(&frame(json!([
            { "id": "d", "input_kind": "task_dispatch_confirm", "task_dispatch": { "title": "t" } },
            { "input_kind": "task_action_confirm", "task_action": { "action": "accept" } },
            { "id": "s", "input_kind": "share_confirm", "share": {} },
        ])));
        #[cfg(not(feature = "me"))]
        {
            assert_eq!(cards.len(), 3);
            assert_eq!(cards[2].kind, Kind::Share);
            assert_eq!(cards[2].key.sub_id, "s");
        }
        // 个人版没有转发卡，`share_confirm` 不登记。
        #[cfg(feature = "me")]
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].kind, Kind::TaskDispatch);
        assert_eq!(cards[0].key.question_id, "Q1");
        assert_eq!(cards[0].key.sub_id, "d");
        assert_eq!(cards[1].kind, Kind::TaskAction);
        assert_eq!(cards[1].key.sub_id, "q2");
    }

    #[test]
    fn ignores_other_kinds_frames_and_unknown_fields() {
        let other = frame(json!([
            { "id": "a", "input_kind": "share_request_confirm", "share": {} },
            { "id": "b", "input_kind": "credential" },
            { "id": "c", "question": "plain" },
            { "id": "d", "input_kind": 7 },
        ]));
        assert!(cards_in(&other).is_empty());
        assert!(cards_in(&json!({ "type": "text", "question_id": "Q1" })).is_empty());
        assert!(cards_in(&json!({ "type": "ask_user_question", "questions": [] })).is_empty());
        assert!(cards_in(&json!({ "type": "ask_user_question", "question_id": "Q1" })).is_empty());
        // 不认识的字段原样留在题里，不影响挑卡。
        let extra = frame(json!([
            { "id": "x", "input_kind": "task_action_confirm", "future_field": { "a": 1 } },
        ]));
        let cards = cards_in(&extra);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].question["future_field"]["a"], 1);
    }
}
