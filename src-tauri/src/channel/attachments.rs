//! 渠道附件的字节通道：分块帧进来，装配成完整附件，再落到那条对话的 `in/` 目录。
//!
//! # 为什么走帧而不是共享目录
//!
//! Connector 是这对进程里不可信的一半。让它自己把下载来的文件写盘，等于把**文件名**和
//! **大小**的决定权交给它——路径穿越与撑爆磁盘就只能靠事后检查去补。走分块帧的话宿主是
//! 唯一的写盘者：名字由宿主按 attachment id 重造（只留后缀），上限在装配阶段就是构造性
//! 成立的，而不是一条补丁。代价是 base64 的 33% 膨胀，在一条本机管道上无关紧要。
//!
//! # 未获准的人不会在磁盘上留下任何东西
//!
//! 分块先攒在内存里，只有 [`stage`] 被调用（即入站事件已经过了 allowlist 裁决、对话也定
//! 下来了）才落盘。名单外的人发一百张图，宿主这边始终是零字节写入，攒着的那份也会被
//! [`ATTACHMENT_TTL_MS`] 收走。
use super::generated_attachment::ChannelAttachmentChunk;
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use std::path::{Path, PathBuf};

/// 单个附件的字节上限。飞书自己的上限是图片 10 MB、文件 30 MB，取 32 MiB 覆盖它。
pub const MAX_ATTACHMENT_BYTES: usize = 32 * 1024 * 1024;
/// 同时在装配中的附件数上限；超了先淘汰最久没动过的那份。
pub const MAX_PENDING_ATTACHMENTS: usize = 8;
/// 一条入站消息最多带几个附件；多出来的丢掉，不让一条消息把预算吃光。
pub const MAX_ATTACHMENTS_PER_EVENT: usize = 4;
/// 孤儿分块的存活时间：入站事件被拒（或根本没来）时，攒着的字节到点自己走。
pub const ATTACHMENT_TTL_MS: i64 = 5 * 60 * 1000;

pub const ATTACHMENT_TOO_LARGE: &str = "CHANNEL_ATTACHMENT_TOO_LARGE";
pub const ATTACHMENT_OUT_OF_ORDER: &str = "CHANNEL_ATTACHMENT_OUT_OF_ORDER";
pub const ATTACHMENT_INVALID: &str = "CHANNEL_ATTACHMENT_INVALID";

/// 装配完成、尚未落盘的一个附件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompleteAttachment {
    pub attachment_id: String,
    /// 对方那边的原始文件名，仅用于展示；落盘路径绝不取自它。
    pub name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

/// 已落盘的附件：给 agent 的就是这个路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedAttachment {
    pub path: PathBuf,
    pub name: String,
    pub mime_type: String,
    pub bytes: u64,
    pub is_image: bool,
}

#[derive(Debug)]
struct Pending {
    attachment_id: String,
    name: String,
    mime_type: String,
    /// 下一块应有的 seq；乱序即协议被破坏，整份丢掉而不是拼出一个坏文件。
    next_seq: i64,
    data: Vec<u8>,
    complete: bool,
    updated_at: i64,
}

/// 入站附件装配台。
#[derive(Debug, Default)]
pub struct AttachmentInbox {
    entries: Vec<Pending>,
}

impl AttachmentInbox {
    /// 收一块。返回 `Err` 时该附件已被丢弃，后续分块也会因为找不到条目而被拒。
    pub fn accept(
        &mut self,
        chunk: &ChannelAttachmentChunk,
        now_ms: i64,
    ) -> Result<(), &'static str> {
        chunk.validate().map_err(|_| ATTACHMENT_INVALID)?;
        self.prune(now_ms);
        let decoded = BASE64_STANDARD
            .decode(chunk.data_b64.as_bytes())
            .map_err(|_| ATTACHMENT_INVALID)?;
        let index = match self
            .entries
            .iter()
            .position(|entry| entry.attachment_id == chunk.attachment_id)
        {
            Some(index) => index,
            None => {
                // 首块必须是 seq 0：一份从中间开始的附件永远拼不完整。
                if chunk.seq != 0 {
                    return Err(ATTACHMENT_OUT_OF_ORDER);
                }
                if chunk.total_bytes as usize > MAX_ATTACHMENT_BYTES {
                    return Err(ATTACHMENT_TOO_LARGE);
                }
                self.make_room();
                self.entries.push(Pending {
                    attachment_id: chunk.attachment_id.clone(),
                    name: chunk.name.clone(),
                    mime_type: chunk.mime_type.clone(),
                    next_seq: 0,
                    data: Vec::new(),
                    complete: false,
                    updated_at: now_ms,
                });
                self.entries.len() - 1
            }
        };
        let entry = &mut self.entries[index];
        if entry.complete || chunk.seq != entry.next_seq {
            self.entries.remove(index);
            return Err(ATTACHMENT_OUT_OF_ORDER);
        }
        if entry.data.len() + decoded.len() > MAX_ATTACHMENT_BYTES {
            self.entries.remove(index);
            return Err(ATTACHMENT_TOO_LARGE);
        }
        entry.data.extend_from_slice(&decoded);
        entry.next_seq += 1;
        entry.complete = chunk.is_final;
        entry.updated_at = now_ms;
        Ok(())
    }

    /// 按 id 取走已装配完成的附件；未完成的留在台上等后续分块。
    pub fn take(&mut self, ids: &[String]) -> Vec<CompleteAttachment> {
        let mut taken = Vec::new();
        for id in ids.iter().take(MAX_ATTACHMENTS_PER_EVENT) {
            let Some(index) = self
                .entries
                .iter()
                .position(|entry| &entry.attachment_id == id && entry.complete)
            else {
                continue;
            };
            let entry = self.entries.remove(index);
            taken.push(CompleteAttachment {
                attachment_id: entry.attachment_id,
                name: entry.name,
                mime_type: entry.mime_type,
                bytes: entry.data,
            });
        }
        taken
    }

    /// 丢掉某个附件（入站事件被拒时用，字节不留在内存里）。
    pub fn discard(&mut self, ids: &[String]) {
        self.entries
            .retain(|entry| !ids.iter().any(|id| id == &entry.attachment_id));
    }

    /// 台上还攒着几份。生产代码不看它——上限是构造性成立的，不靠调用方检查；测试要看，
    /// 因为"被拒的那份有没有真的走"只能从这里观察。
    #[cfg(test)]
    pub fn pending_count(&self) -> usize {
        self.entries.len()
    }

    fn prune(&mut self, now_ms: i64) {
        self.entries
            .retain(|entry| now_ms - entry.updated_at < ATTACHMENT_TTL_MS);
    }

    fn make_room(&mut self) {
        while self.entries.len() >= MAX_PENDING_ATTACHMENTS {
            let oldest = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, entry)| entry.updated_at)
                .map(|(index, _)| index);
            match oldest {
                Some(index) => {
                    self.entries.remove(index);
                }
                None => break,
            }
        }
    }
}

/// 把装配好的附件写进 `{conversations_dir}/{thread_id}/in/`，返回可交给 agent 的路径。
///
/// 存盘名由宿主重造（`ca-<毫秒>-<8位随机>.<后缀>`），只从对方给的文件名里取后缀，且后缀
/// 本身要过 [`safe_extension`]：文件名是不可信输入，把它拼进路径就是路径穿越。落盘失败的
/// 那一个跳过而不是整批失败——一条消息里一张图坏了，另一张仍然该被看到。
pub fn stage(
    conversations_dir: &Path,
    thread_id: &str,
    attachments: &[CompleteAttachment],
) -> Vec<StagedAttachment> {
    let in_dir =
        crate::commands::file_manager::manifest::thread_in_dir(conversations_dir, thread_id);
    if std::fs::create_dir_all(&in_dir).is_err() {
        return Vec::new();
    }
    let mut staged = Vec::new();
    for attachment in attachments.iter().take(MAX_ATTACHMENTS_PER_EVENT) {
        let name = display_name(&attachment.name, &attachment.mime_type);
        let stored = in_dir.join(stored_name(&name));
        if std::fs::write(&stored, &attachment.bytes).is_err() {
            tracing::warn!("channel attachment could not be staged");
            continue;
        }
        staged.push(StagedAttachment {
            path: stored,
            name: name.clone(),
            mime_type: attachment.mime_type.clone(),
            bytes: attachment.bytes.len() as u64,
            is_image: crate::commands::file_manager::manifest::is_image_ext(&name),
        });
    }
    staged
}

/// 展示用文件名：对方没给名字时按 mime 造一个，且永远压成单段（去掉任何目录成分）。
fn display_name(raw: &str, mime_type: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('.');
    if !base.is_empty() {
        return base.chars().take(120).collect();
    }
    let ext = match mime_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "bin",
    };
    format!("attachment.{ext}")
}

/// 落盘名；只保留后缀，主名一律由宿主生成。
fn stored_name(display: &str) -> String {
    let id = format!(
        "ca-{}-{}",
        chrono::Utc::now().timestamp_millis(),
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    match safe_extension(display) {
        Some(ext) => format!("{id}.{ext}"),
        None => id,
    }
}

/// 只接受"字母数字、1–8 位"的后缀。`..`、路径分隔符、`:`（Windows ADS）与超长垃圾都在
/// 这一步被判成"没有后缀"，于是落盘名退化成纯 id，仍然是安全的单段文件名。
fn safe_extension(name: &str) -> Option<String> {
    let ext = name.rsplit_once('.')?.1;
    if ext.is_empty() || ext.len() > 8 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(id: &str, seq: i64, data: &[u8], is_final: bool) -> ChannelAttachmentChunk {
        ChannelAttachmentChunk {
            schema_version: 1,
            attachment_id: id.into(),
            seq,
            is_final,
            name: "shot.png".into(),
            mime_type: "image/png".into(),
            total_bytes: data.len() as i64,
            data_b64: BASE64_STANDARD.encode(data),
        }
    }

    #[test]
    fn chunks_assemble_in_order_and_only_complete_ones_can_be_taken() {
        let mut inbox = AttachmentInbox::default();
        inbox
            .accept(&chunk("a", 0, b"hello ", false), 0)
            .expect("first");
        // 只有收到 final 才算完整：半份附件不能被交出去当成一个文件。
        assert!(inbox.take(&["a".into()]).is_empty());
        inbox
            .accept(&chunk("a", 1, b"world", true), 1)
            .expect("last");

        let taken = inbox.take(&["a".into()]);
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].bytes, b"hello world");
        assert_eq!(taken[0].name, "shot.png");
        // 取走即出台，同一份不会被两条入站事件用两次。
        assert!(inbox.take(&["a".into()]).is_empty());
    }

    #[test]
    fn out_of_order_or_late_chunks_drop_the_whole_attachment() {
        let mut inbox = AttachmentInbox::default();
        // 从中间开始的附件永远拼不完整，不该占着预算等。
        assert_eq!(
            inbox.accept(&chunk("a", 3, b"x", false), 0),
            Err(ATTACHMENT_OUT_OF_ORDER)
        );
        assert_eq!(inbox.pending_count(), 0);

        inbox.accept(&chunk("b", 0, b"x", false), 0).expect("first");
        assert_eq!(
            inbox.accept(&chunk("b", 5, b"y", true), 1),
            Err(ATTACHMENT_OUT_OF_ORDER)
        );
        assert_eq!(inbox.pending_count(), 0);
    }

    #[test]
    fn oversized_attachments_are_refused_before_the_bytes_pile_up() {
        let mut inbox = AttachmentInbox::default();
        let mut declared = chunk("a", 0, b"x", false);
        declared.total_bytes = MAX_ATTACHMENT_BYTES as i64 + 1;
        // 声明就超限的，第一块都不收。
        assert_eq!(inbox.accept(&declared, 0), Err(ATTACHMENT_TOO_LARGE));

        // 声明合规但实际一直发，也要在累计处停下。
        let big = vec![0_u8; 1024 * 1024];
        let mut inbox = AttachmentInbox::default();
        let mut seq = 0;
        let mut refused = false;
        while seq < 64 {
            if inbox.accept(&chunk("b", seq, &big, false), seq).is_err() {
                refused = true;
                break;
            }
            seq += 1;
        }
        assert!(refused, "累计字节必须有上限");
        assert_eq!(inbox.pending_count(), 0);
    }

    #[test]
    fn orphaned_chunks_expire_and_denied_peers_leave_nothing_behind() {
        let mut inbox = AttachmentInbox::default();
        inbox.accept(&chunk("a", 0, b"x", false), 0).expect("first");
        // 入站事件被拒时显式丢弃：未获准的人不该在宿主内存里留下字节。
        inbox.discard(&["a".into()]);
        assert_eq!(inbox.pending_count(), 0);

        inbox.accept(&chunk("b", 0, b"x", false), 0).expect("first");
        inbox
            .accept(&chunk("c", 0, b"x", false), ATTACHMENT_TTL_MS + 1)
            .expect("later");
        // 过了 TTL 的那份在下一次收块时被收走。
        assert_eq!(inbox.pending_count(), 1);
    }

    #[test]
    fn the_pending_table_is_bounded() {
        let mut inbox = AttachmentInbox::default();
        for index in 0..(MAX_PENDING_ATTACHMENTS + 4) {
            inbox
                .accept(&chunk(&format!("a{index}"), 0, b"x", false), index as i64)
                .expect("first");
        }
        assert_eq!(inbox.pending_count(), MAX_PENDING_ATTACHMENTS);
    }

    #[test]
    fn stored_names_never_take_a_path_from_the_peer() {
        // 文件名是不可信输入：目录成分、`..`、ADS 后缀都不能进落盘名。
        assert_eq!(display_name("../../etc/passwd", "image/png"), "passwd");
        assert_eq!(
            display_name("C:\\win\\system.ini", "image/png"),
            "system.ini"
        );
        assert_eq!(display_name("   ", "image/png"), "attachment.png");
        assert_eq!(display_name("...", "application/pdf"), "attachment.bin");

        assert_eq!(safe_extension("a.png"), Some("png".into()));
        assert_eq!(safe_extension("a.PNG"), Some("png".into()));
        assert_eq!(safe_extension("passwd"), None);
        assert_eq!(safe_extension("a.exe:stream"), None);
        assert_eq!(safe_extension("a.verylongext"), None);

        let stored = stored_name("shot.png");
        assert!(stored.starts_with("ca-"), "{stored}");
        assert!(stored.ends_with(".png"), "{stored}");
        assert!(!stored.contains('/') && !stored.contains('\\'));
    }

    #[test]
    fn staging_writes_into_the_thread_inbox() {
        let root = std::env::temp_dir().join(format!("ch-att-{}", uuid::Uuid::new_v4()));
        let staged = stage(
            &root,
            "channel-lark-abc",
            &[CompleteAttachment {
                attachment_id: "a".into(),
                name: "shot.png".into(),
                mime_type: "image/png".into(),
                bytes: b"png-bytes".to_vec(),
            }],
        );
        assert_eq!(staged.len(), 1);
        assert!(staged[0].is_image);
        assert_eq!(staged[0].bytes, 9);
        assert_eq!(std::fs::read(&staged[0].path).expect("read"), b"png-bytes");
        // 与桌面端的输入附件同一个目录，两条路径对"这条对话的输入"给出同一个答案。
        assert!(staged[0]
            .path
            .starts_with(root.join("channel-lark-abc").join("in")));
        let _ = std::fs::remove_dir_all(&root);
    }
}
