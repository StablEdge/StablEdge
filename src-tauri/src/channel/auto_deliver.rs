//! 一轮跑完后，把这一轮做出来的交付物自动发进聊天。
//!
//! # 为什么由宿主自动发，而不是让模型自己发
//!
//! 渠道对面看不到这台机器的磁盘。以前靠一个 `remote_send_file` 工具补这件事，代价是每份文件
//! 都要模型多一次工具调用去决定发不发、发哪个——而它经常做完东西就只回一句"已保存到
//! xxx.html"，对面拿不到任何东西。改成宿主兜底：`artifact_report` 登记过的产物一律送达。
//!
//! `artifact_report` 是唯一的数据源。`text_file`、`shell` 写盘**不入表**，所以模型不登记就
//! 什么都不会发——这是提示词里那句"交付物用 artifact_report 登记"必须存在的原因。
//!
//! # 为什么必须在后台跑
//!
//! 单个文件等 provider ACK 最长 150 秒（见 [`super::outbound_attachment`]），且没有批量接口。
//! 串行发三个大文件能把入站队列堵住七分半——那条队列是严格串行的，堵住期间**所有**渠道对话
//! 都收不到消息。所以这里 spawn 出去，`handle_inbound` 立刻返回接下一帧。
//!
//! # 发完总有一条汇总
//!
//! 文件按登记顺序一个个发，全部有了结果后，宿主补**一条**系统提示：发出去了哪些、哪些还在路上、
//! 哪些发不了以及文件在本机哪儿。它和 `!` 命令的回执一样由宿主直接发，不经 agent，也不进对话
//! 上下文——对面据此知道这一批到此为止，不必猜后面还有没有。
//!
//! 发不了（Telegram 没有附件通道、飞书图片卡在 10 MB、账号没开 `allow_send_files`）不算出错，
//! 重试也不会变，给出本机路径人就能自己去取。`SEND_FILE_NOT_ACKED` 要单列：字节已经交出去、
//! 投递可能还在路上，把它写成"没发成功"会让人以为要重来。
use super::config::ChannelConfig;
use super::outbound_attachment::{
    self, SEND_FILE_AUTH_EXPIRED, SEND_FILE_BYTES_LOST, SEND_FILE_DISABLED, SEND_FILE_NOT_ACKED,
    SEND_FILE_NOT_FOUND, SEND_FILE_PROVIDER_REFUSED, SEND_FILE_TOO_LARGE, SEND_FILE_UNSUPPORTED,
    SEND_FILE_UPLOAD_REJECTED,
};
use super::outbound_text::{self, Speaker};
use super::peer_route::PeerRoute;
use crate::agent_output::{AgentOutputRow, AgentOutputService};
use std::collections::HashSet;
use std::path::Path;

/// 汇总里每一类最多列几个文件。列过头会把一条提示挤成一屏路径。
const NOTE_MAX_ITEMS: usize = 10;

/// 一个文件最后的去向。
enum Fate<'a> {
    Sent(&'a AgentOutputRow),
    /// 没等到回执，见 [`SEND_FILE_NOT_ACKED`]。
    Unconfirmed(&'a AgentOutputRow),
    Failed(&'a AgentOutputRow, &'static str),
}

/// 一轮结束后要交付的东西。全是 owned：这份任务要活过 `handle_inbound`。
pub(super) struct Delivery {
    pub thread_id: String,
    /// 这一轮的 sidecar 流 id，也是从 `output` 表里挑出本轮产物的唯一可靠键——渠道轮次
    /// 不写 `turn_id`，按 `thread_id` 查会把几天前的产物一起发出去。
    pub stream_id: String,
    pub route: PeerRoute,
    pub config: ChannelConfig,
    /// 入站事件 id，用来给兜底说明派生幂等键。
    pub event_id: String,
}

pub(super) fn spawn(task: Delivery) {
    crate::runtime::spawn_background(async move {
        run(task).await;
    });
}

async fn run(task: Delivery) {
    let state = crate::host::app_state();
    let service = AgentOutputService::new(state.user_root(), state.conversations_dir());
    let rows = match service.list_by_stream(&task.thread_id, &task.stream_id) {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(error = %error, "channel turn artifacts could not be listed");
            return;
        }
    };
    if rows.is_empty() {
        // 这是"文件为什么没发过来"最常见的答案：模型写了盘却没用 artifact_report 登记，对面一条
        // 汇总都收不到。不留这一行，排查时它与"根本没走到这里"无法区分。
        tracing::debug!(
            thread_id = %task.thread_id,
            stream_id = %task.stream_id,
            "channel turn registered no artifacts; nothing to deliver"
        );
        return;
    }
    let mut fates: Vec<Fate<'_>> = Vec::new();
    // 同一个文件可能被登记成多行（不同 tool_call_id 各自登记）；出站账本只防 delivery_id
    // 重放，不防同文件重发，所以去重必须在这里做，否则对面收到两份一样的。
    let mut sent_paths: HashSet<&str> = HashSet::new();
    for row in &rows {
        if !sent_paths.insert(row.stored_path.as_str()) {
            continue;
        }
        let outcome = outbound_attachment::deliver_file(
            &state.channel,
            &task.config,
            &task.thread_id,
            Path::new(&row.stored_path),
            &row.title,
        )
        .await;
        fates.push(match outcome {
            Ok(sent) => {
                tracing::info!(
                    name = %sent.name,
                    bytes = sent.bytes,
                    "channel turn artifact delivered"
                );
                Fate::Sent(row)
            }
            Err(SEND_FILE_NOT_ACKED) => {
                tracing::info!("channel turn artifact delivery unconfirmed");
                Fate::Unconfirmed(row)
            }
            Err(code) => {
                tracing::info!(code, "channel turn artifact cannot be delivered as a file");
                Fate::Failed(row, code)
            }
        });
    }
    outbound_text::deliver(
        &state.channel,
        &task.config,
        &task.route,
        &format!("files:{}", task.event_id),
        &note(&fates),
        Speaker::System,
    )
    .await;
}

/// 这一批文件的汇总提示。
///
/// 发不了的给全路径而不是只给文件名：对面要么远程连上这台机器去取，要么让 agent 下一轮把内容
/// 念出来，两件事都需要路径。大小同样要给——它常常正是发不出去的原因。
fn note(fates: &[Fate<'_>]) -> String {
    let sent: Vec<&AgentOutputRow> = fates
        .iter()
        .filter_map(|fate| match fate {
            Fate::Sent(row) => Some(*row),
            _ => None,
        })
        .collect();
    let unconfirmed: Vec<&AgentOutputRow> = fates
        .iter()
        .filter_map(|fate| match fate {
            Fate::Unconfirmed(row) => Some(*row),
            _ => None,
        })
        .collect();
    let failed: Vec<(&AgentOutputRow, &str)> = fates
        .iter()
        .filter_map(|fate| match fate {
            Fate::Failed(row, code) => Some((*row, *code)),
            _ => None,
        })
        .collect();

    let mut sections: Vec<String> = Vec::new();
    if !sent.is_empty() {
        let lines = sent.iter().copied().map(brief);
        sections.push(section(format!("已发送 {} 个文件：", sent.len()), lines));
    }
    if !unconfirmed.is_empty() {
        let lines = unconfirmed.iter().copied().map(brief);
        sections.push(section(
            format!(
                "{} 个文件还没等到平台确认，可能稍后到达，不必重发：",
                unconfirmed.len()
            ),
            lines,
        ));
    }
    if !failed.is_empty() {
        let lines = failed.iter().map(|(row, code)| {
            format!(
                "· {}（{}，{}）\n  {}",
                row.file_name,
                human_size(row.file_size),
                reason(code),
                row.stored_path
            )
        });
        sections.push(section(
            format!("{} 个文件没能发过来，已保存在本机：", failed.len()),
            lines,
        ));
    }
    sections.join("\n")
}

fn brief(row: &AgentOutputRow) -> String {
    format!("· {}（{}）", row.file_name, human_size(row.file_size))
}

fn section(header: String, items: impl ExactSizeIterator<Item = String>) -> String {
    let total = items.len();
    let mut lines = vec![header];
    lines.extend(items.take(NOTE_MAX_ITEMS));
    if total > NOTE_MAX_ITEMS {
        lines.push(format!("…另有 {} 个", total - NOTE_MAX_ITEMS));
    }
    lines.join("\n")
}

/// 失败码 → 对面看得懂的一句话。它决定人接下来做什么：换个渠道、开开关、还是找管理员补权限。
fn reason(code: &str) -> &'static str {
    match code {
        SEND_FILE_UNSUPPORTED => "这个渠道不支持发文件",
        SEND_FILE_TOO_LARGE => "超过这个渠道的大小上限",
        SEND_FILE_DISABLED => "这个连接没开「发送文件」",
        SEND_FILE_UPLOAD_REJECTED => "平台拒绝了上传（飞书、钉钉多半是缺上传权限）",
        SEND_FILE_AUTH_EXPIRED => "连接授权已失效，需要在桌面端重新扫码",
        SEND_FILE_PROVIDER_REFUSED => "平台拒收",
        SEND_FILE_BYTES_LOST => "本机传给连接器时出错",
        SEND_FILE_NOT_FOUND => "文件已不在原处",
        _ => "发送失败",
    }
}

fn human_size(bytes: i64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    const KB: f64 = 1024.0;
    let bytes = bytes.max(0) as f64;
    if bytes >= MB {
        format!("{:.1} MB", bytes / MB)
    } else if bytes >= KB {
        format!("{:.0} KB", bytes / KB)
    } else {
        format!("{bytes:.0} B")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(name: &str, size: i64) -> AgentOutputRow {
        AgentOutputRow {
            id: "o1".into(),
            idempotency_key: "k1".into(),
            workspace_uuid: None,
            thread_id: "channel-lark-abc".into(),
            turn_id: String::new(),
            stream_id: Some("s1".into()),
            tool_call_id: None,
            file_name: name.into(),
            stored_path: format!("D:\\out\\{name}"),
            file_size: size,
            mime_type: "text/html".into(),
            title: String::new(),
            description: String::new(),
            source: "agent".into(),
            primary: true,
            created_at: 0,
        }
    }

    #[test]
    fn a_failed_file_says_why_and_where_it_is() {
        // 只说"发不了"对人没用：他要么远程连上来取，要么让 agent 念出来，都得有路径。
        let first = row("report.html", 2 * 1024 * 1024);
        let text = note(&[Fate::Failed(&first, SEND_FILE_UNSUPPORTED)]);
        assert!(text.contains("report.html"));
        assert!(text.contains("D:\\out\\report.html"));
        assert!(text.contains("2.0 MB"));
        assert!(text.contains("不支持发文件"));
    }

    #[test]
    fn a_fully_delivered_batch_still_gets_a_summary_without_paths() {
        // 全部送达也要有这一条：对面靠它知道这一批到此为止。本机路径对他没用，不给。
        let first = row("a.png", 2048);
        let second = row("b.pdf", 100);
        let text = note(&[Fate::Sent(&first), Fate::Sent(&second)]);
        assert!(text.starts_with("已发送 2 个文件："));
        assert!(text.find("a.png") < text.find("b.pdf"));
        assert!(!text.contains("D:\\out"));
    }

    #[test]
    fn a_long_list_is_summarised_instead_of_flooding_the_chat() {
        let rows: Vec<AgentOutputRow> = (0..14).map(|i| row(&format!("f{i}.txt"), 100)).collect();
        let fates: Vec<Fate<'_>> = rows.iter().map(Fate::Sent).collect();
        let text = note(&fates);
        assert!(text.contains("f0.txt"));
        assert!(!text.contains("f13.txt"));
        assert!(text.contains("另有 4 个"));
    }

    #[test]
    fn an_unconfirmed_delivery_is_never_reported_as_a_failure() {
        // "不知道送没送到"写成"没发过来"会让人以为要重来，而文件待会儿真的会到。
        let slow = row("big.zip", 25 * 1024 * 1024);
        let text = note(&[Fate::Unconfirmed(&slow)]);
        assert!(text.contains("不必重发"));
        assert!(!text.contains("没能发过来"));
        assert!(!text.contains("D:\\out"));
    }

    #[test]
    fn an_expired_connection_says_to_rescan_rather_than_retry() {
        // 微信 token 失效时换文件、重发都没用；不点明"重新扫码"，人会白试好几轮。
        let file = row("a.png", 2048);
        let text = note(&[Fate::Failed(&file, SEND_FILE_AUTH_EXPIRED)]);
        assert!(text.contains("重新扫码"));
    }

    #[test]
    fn sizes_read_the_way_a_person_would_say_them() {
        assert_eq!(human_size(0), "0 B");
        assert_eq!(human_size(2048), "2 KB");
        assert_eq!(human_size(5 * 1024 * 1024), "5.0 MB");
    }
}
