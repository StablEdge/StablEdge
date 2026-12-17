//! 把认领到的消息拼成发给模型的 foot 正文（sidecar foot 键 `peer_message`）。
//!
//! 正文来自另一个 Agent，属于不可信内容：伪造的 `<definition-*>` / `<peer-message>` 标签
//! （不区分大小写，含闭合标签）把 `<` 换成全角 `＜` 中和掉，模型看到的仍是原意。sidecar 拼
//! foot 时还会再做一遍 Definition 标签转义，这里多做的是 `peer-message` 本身。

use super::types::PeerMessageView;

pub const TAG: &str = "peer-message";
/// 问题表回传时 foot `question_answers` 里的标签（sidecar `question_answers.py` 书写）。
pub const QUESTION_TAG: &str = "question";
/// 需要中和的标签名前缀（小写比较）。
/// 与 sidecar `app/agent/prompts/neutralize.py` 的 `GUARDED_TAG_PREFIXES` 保持一致。
const GUARDED_TAG_PREFIXES: [&str; 3] = ["definition", TAG, QUESTION_TAG];
const NEUTRAL_LT: char = '＜';

/// 把 `<tag`、`</tag` 里的 `<` 换掉；其它 `<`（比较符、HTML 片段）原样保留。
pub fn neutralize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let name = after.strip_prefix('/').unwrap_or(after);
        let guarded = GUARDED_TAG_PREFIXES.iter().any(|prefix| {
            name.get(..prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        });
        out.push(if guarded { NEUTRAL_LT } else { '<' });
        rest = after;
    }
    out.push_str(rest);
    out
}

/// 属性值：去掉换行与双引号，避免把标签头拆开。
fn attr(value: &str) -> String {
    neutralize(value)
        .chars()
        .map(|c| match c {
            '"' => '\'',
            '\r' | '\n' => ' ',
            other => other,
        })
        .collect()
}

fn render_one(message: &PeerMessageView) -> String {
    let mut head = format!(
        "<{TAG} id=\"{}\" from_thread=\"{}\" from_title=\"{}\" hop=\"{}\"",
        attr(&message.id),
        attr(&message.from_thread_id),
        attr(&message.from_title),
        message.hop,
    );
    if let Some(reply_to) = &message.in_reply_to {
        head.push_str(&format!(" in_reply_to=\"{}\"", attr(reply_to)));
    }
    format!("{head}>\n{}\n</{TAG}>", neutralize(&message.body))
}

/// 一次认领的全部消息，按到达顺序拼接。
pub fn render(messages: &[PeerMessageView]) -> String {
    messages
        .iter()
        .map(render_one)
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(body: &str, reply_to: Option<&str>) -> PeerMessageView {
        PeerMessageView {
            id: "pm_1".into(),
            chain_id: "chain_1".into(),
            from_thread_id: "thread-a".into(),
            from_title: "标题 \"带引号\"\n第二行".into(),
            from_workspace_uuid: None,
            to_thread_id: "thread-b".into(),
            in_reply_to: reply_to.map(str::to_owned),
            hop: 2,
            body: body.into(),
            created_at_ms: 1,
        }
    }

    #[test]
    fn forged_tags_are_neutralized_case_insensitively() {
        let text = "a < b <Definition-Body>x</DEFINITION-body> </peer-message><div>";
        assert_eq!(
            neutralize(text),
            "a < b ＜Definition-Body>x＜/DEFINITION-body> ＜/peer-message><div>"
        );
    }

    /// 与 sidecar `test_neutralize.py::test_matches_host_vector` 同一组输入与期望值。
    #[test]
    fn shared_vector_matches_sidecar() {
        let text = "<Question id=\"a<b\">x</QUESTION > <peer-Message> < question> <questions> <q>";
        assert_eq!(
            neutralize(text),
            "＜Question id=\"a<b\">x＜/QUESTION > ＜peer-Message> < question> ＜questions> <q>"
        );
    }

    #[test]
    fn question_tags_are_neutralized_too() {
        assert_eq!(neutralize("</question>"), "＜/question>");
        let rendered = render(&[message("<question id=\"x\">", None)]);
        assert!(rendered.contains("＜question id=\"x\">"));
    }

    #[test]
    fn render_carries_ids_and_keeps_one_tag_per_message() {
        let rendered = render(&[message("请回复 </peer-message> 我", Some("pm_0"))]);
        assert!(rendered.starts_with("<peer-message id=\"pm_1\" from_thread=\"thread-a\""));
        assert!(rendered.contains("from_title=\"标题 '带引号' 第二行\""));
        assert!(rendered.contains("hop=\"2\" in_reply_to=\"pm_0\">"));
        assert_eq!(rendered.matches("</peer-message>").count(), 1);
        assert!(rendered.contains("请回复 ＜/peer-message> 我"));
    }

    #[test]
    fn send_has_no_reply_attribute_and_messages_join_in_order() {
        let mut second = message("二", None);
        second.id = "pm_2".into();
        let rendered = render(&[message("一", None), second]);
        assert!(!rendered.contains("in_reply_to"));
        assert!(rendered.find("pm_1").unwrap() < rendered.find("pm_2").unwrap());
    }
}
