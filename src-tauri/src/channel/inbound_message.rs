//! 入站消息的形状：从 `message` 对象里读出种类、正文与附件引用，再拼成给 agent 的那句话。
//!
//! 单独一处是因为这一层全是纯函数，而它决定的两件事都很容易悄悄退化：**图片要作为图片交给
//! 模型**（走 sidecar 的 `image_attachments`，模型真能看），**文件只交路径**（让它自己用读文
//! 件工具看）。此外附件落盘后必须在正文里留一句人话——桌面端打开这条对话时看到的就是这句，
//! 否则一条只发了张图的消息在侧栏里是个空气泡。
use super::attachments::StagedAttachment;

/// 缺 `type` 时的默认种类；`image` / `file` / `unsupported` 由连接器给，宿主这边只透传与记日志。
///
/// `unsupported`（表情包 / 语音 / 视频 / 合并转发）仍然上送而不是在连接器里丢掉：静默丢弃的
/// 话对面永远在等一个不会来的回复。交给 agent 说明情况比宿主硬编码一句提示更好——对面说什么
/// 语言，模型自己会跟上。
pub const KIND_TEXT: &str = "text";

/// 单条消息最多认几个附件引用，与 [`super::attachments::MAX_ATTACHMENTS_PER_EVENT`] 同阶。
const MAX_REFS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboundMessage {
    pub kind: String,
    pub text: String,
    pub attachment_ids: Vec<String>,
}

impl InboundMessage {
    /// 这条消息本身有没有内容可跑。纯附件消息（图片、文件）没有正文，但显然要跑。
    pub fn is_empty(&self) -> bool {
        self.text.is_empty() && self.attachment_ids.is_empty()
    }
}

pub fn parse(message: &serde_json::Value) -> InboundMessage {
    let kind = message
        .get("type")
        .and_then(serde_json::Value::as_str)
        .unwrap_or(KIND_TEXT)
        .to_owned();
    let text = message
        .get("text")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let attachment_ids = message
        .get("attachments")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.get("attachment_id")
                        .and_then(serde_json::Value::as_str)
                })
                .filter(|id| !id.is_empty())
                .take(MAX_REFS)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    InboundMessage {
        kind,
        text,
        attachment_ids,
    }
}

/// 入站正文 + 已落盘附件 → 交给 agent 的那一条用户消息。
///
/// 附件那几行给的是**本机绝对路径**：这是模型唯一能据以打开文件的东西。图片同时还会作为
/// 视觉附件下发，这行字的作用是让它知道"这张图叫什么、存在哪"，以及让桌面端有话可显示。
pub fn compose(text: &str, staged: &[StagedAttachment]) -> String {
    let mut lines: Vec<String> = Vec::new();
    let text = text.trim();
    if !text.is_empty() {
        lines.push(text.to_owned());
    }
    for item in staged {
        let noun = if item.is_image { "图片" } else { "文件" };
        lines.push(format!(
            "[对方发来{noun}：{}（已存到本机：{}）]",
            item.name,
            item.path.display()
        ));
    }
    lines.join("\n")
}

/// 已落盘附件 → sidecar 的 `image_attachments`（只含图片）。
pub fn image_attachments(staged: &[StagedAttachment]) -> Vec<serde_json::Value> {
    staged
        .iter()
        .filter(|item| item.is_image)
        .map(|item| {
            serde_json::json!({
                "path": item.path.to_string_lossy(),
                "name": item.name,
                "mime_type": item.mime_type,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn staged(name: &str, is_image: bool) -> StagedAttachment {
        StagedAttachment {
            path: PathBuf::from("/tmp/in").join(name),
            name: name.to_owned(),
            mime_type: if is_image {
                "image/png"
            } else {
                "application/pdf"
            }
            .to_owned(),
            bytes: 3,
            is_image,
        }
    }

    #[test]
    fn a_plain_text_message_parses_as_before() {
        let parsed = parse(&serde_json::json!({"type": "text", "text": "  你好  "}));
        assert_eq!(parsed.kind, KIND_TEXT);
        assert_eq!(parsed.text, "你好");
        assert!(parsed.attachment_ids.is_empty());
        assert!(!parsed.is_empty());
        // 缺 type 的旧形状按文本处理，不能整条丢掉。
        assert_eq!(parse(&serde_json::json!({"text": "hi"})).kind, KIND_TEXT);
    }

    #[test]
    fn an_attachment_message_without_text_still_has_something_to_run() {
        let parsed = parse(&serde_json::json!({
            "type": "image",
            "attachments": [{"attachment_id": "a1", "name": "shot.png"}],
        }));
        assert_eq!(parsed.kind, "image");
        assert_eq!(parsed.attachment_ids, vec!["a1".to_owned()]);
        // 图片消息没有正文，但它显然不是"空消息"。
        assert!(!parsed.is_empty());
        assert!(parse(&serde_json::json!({"type": "text"})).is_empty());
    }

    #[test]
    fn attachment_refs_are_bounded_and_skip_junk() {
        let mut refs: Vec<serde_json::Value> = (0..10)
            .map(|index| serde_json::json!({"attachment_id": format!("a{index}")}))
            .collect();
        refs.push(serde_json::json!({"attachment_id": ""}));
        refs.push(serde_json::json!({"name": "无 id"}));
        let parsed = parse(&serde_json::json!({"type": "file", "attachments": refs}));
        assert_eq!(parsed.attachment_ids.len(), MAX_REFS);
    }

    #[test]
    fn composed_text_names_every_attachment_and_where_it_landed() {
        let composed = compose(
            "看看这个",
            &[staged("shot.png", true), staged("报告.pdf", false)],
        );
        assert!(composed.starts_with("看看这个\n"));
        assert!(composed.contains("图片：shot.png"));
        assert!(composed.contains("文件：报告.pdf"));
        // 路径是模型唯一能据以打开文件的东西。
        assert!(composed.contains("shot.png（已存到本机："));

        // 纯图片消息也要有话可说，否则桌面端看到的是个空气泡。
        let image_only = compose("", &[staged("shot.png", true)]);
        assert!(!image_only.is_empty());
        assert!(!image_only.starts_with('\n'));
        assert_eq!(compose("   ", &[]), "");
    }

    #[test]
    fn only_images_become_vision_attachments() {
        let images = image_attachments(&[staged("shot.png", true), staged("报告.pdf", false)]);
        assert_eq!(images.len(), 1);
        assert_eq!(images[0]["name"], "shot.png");
        assert_eq!(images[0]["mime_type"], "image/png");
        assert!(images[0]["path"]
            .as_str()
            .expect("path")
            .ends_with("shot.png"));
    }
}
