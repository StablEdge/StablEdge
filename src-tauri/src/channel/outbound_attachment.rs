//! 出站附件：把一个本机文件切块送进连接器，再发一条引用它的投递。
//!
//! # 这是一条外流通道，所以单独授权
//!
//! 权限档（`RemotePermission`）管的是"远端能不能改这台机器"；发文件是**反方向**的事——一个只
//! 读档的账号照样能读遍工作区，再把文件发进别人的 IM。因此它由每账号的
//! `allow_send_files` 单独放行，默认关，且仍要过 `fs_guard`（读得到才发得出）与出站
//! allowlist。
//!
//! # 为什么是独立的一条投递
//!
//! 没有一个我们支持的渠道允许文字和文件共用一条消息（飞书的 `msg_type` 是互斥的）。所以附件
//! 从来不是回复的一部分，而是这一轮之外的另一条消息——这也是它必须靠 [`super::peer_route`]
//! 反查路由的原因（调用方只知道自己在哪条对话里，不知道对面是哪个账号哪个 chat）。
use super::config::ChannelConfig;
use super::generated_outbound::{ChannelOperation, ChannelOutboundRequest};
use super::peer_route::PeerRoute;
use super::ChannelService;
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use std::path::Path;

mod limits;
mod send_file_failure;

use limits::size_limit;
pub use limits::supports_attachment;

/// 每块的原始字节数；base64 后约 256 KiB，宿主自己的单行上限是 512 KiB。
pub const CHUNK_BYTES: usize = 192 * 1024;

/// 等一条投递被确认的上限。
///
/// 连接器最坏情况是**三次**网络调用（取 tenant token、上传资源、发消息），每次自带 30s 超时，
/// 所以下限就是 90s——实测里一次 32 KB 的文件走完全程用了 110s，卡在 90s 上会把一次成功的
/// 发送误报成失败，而调用方接着就会重发，对面收到两份。留足余量取 150s。
///
/// 这也是自动交付必须跑在后台任务里的原因：入站队列严格串行，串行等几个 150s 能把它堵住好
/// 几分钟（见 [`super::auto_deliver`]）。
const ACK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(150);

pub const SEND_FILE_NO_ROUTE: &str = "CHANNEL_SEND_FILE_NO_ROUTE";
pub const SEND_FILE_DISABLED: &str = "CHANNEL_SEND_FILE_DISABLED";
pub const SEND_FILE_NOT_FOUND: &str = "CHANNEL_SEND_FILE_NOT_FOUND";
pub const SEND_FILE_TOO_LARGE: &str = "CHANNEL_SEND_FILE_TOO_LARGE";
/// 这个渠道根本发不了附件（Telegram）。
///
/// 与 [`SEND_FILE_TOO_LARGE`] 分开：换个小文件对它没用，只能改口把内容写进文字。
pub const SEND_FILE_UNSUPPORTED: &str = "CHANNEL_SEND_FILE_UNSUPPORTED";
/// 连接器没在 [`ACK_TIMEOUT`] 内回话。
///
/// **这不等于没发出去。** 字节早已交给连接器，投递可能正在飞书那边慢慢走完（实测见过 110s）。
/// 因此它与其它失败码分岸：那些是"没送到，可以换个做法"，这一条是"不知道送没送到，别重发"——
/// 重发的代价是对面收到两份同样的文件。
pub const SEND_FILE_NOT_ACKED: &str = "CHANNEL_SEND_FILE_NOT_ACKED";
/// provider 拒绝了这次上传——最常见的原因是应用缺 `im:resource` 权限。
pub const SEND_FILE_UPLOAD_REJECTED: &str = "CHANNEL_SEND_FILE_UPLOAD_REJECTED";
/// 字节没能跟上那条投递（分块丢了或被拒），属于本机侧的问题。
pub const SEND_FILE_BYTES_LOST: &str = "CHANNEL_SEND_FILE_BYTES_LOST";
/// provider 收下了字节但拒绝了那条消息（会话不可达、被踢出群等）。
pub const SEND_FILE_PROVIDER_REFUSED: &str = "CHANNEL_SEND_FILE_PROVIDER_REFUSED";
/// 连接的授权已失效（微信 bot token 过期）。重试与换文件都没用，只能回桌面端重新扫码。
pub const SEND_FILE_AUTH_EXPIRED: &str = "CHANNEL_SEND_FILE_AUTH_EXPIRED";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SentFile {
    pub name: String,
    pub bytes: u64,
    pub is_image: bool,
}

/// 把 `path` 发给 `thread_id` 这条渠道对话的对面。
///
/// `path` 必须**已经过** `fs_guard` 校验（调用方在网关侧做，那里才有 thread scope）。
pub async fn deliver_file(
    channel: &ChannelService,
    config: &ChannelConfig,
    thread_id: &str,
    path: &Path,
    caption: &str,
) -> Result<SentFile, &'static str> {
    let route = channel
        .peer_route(thread_id)
        .await
        .ok_or(SEND_FILE_NO_ROUTE)?;
    if !account_allows_files(config, &route) {
        return Err(SEND_FILE_DISABLED);
    }
    // 在读盘之前问这一句：发不了附件的渠道，文件存不存在、多大都不影响答案。
    if !supports_attachment(route.provider) {
        return Err(SEND_FILE_UNSUPPORTED);
    }
    let metadata = tokio::fs::metadata(path)
        .await
        .map_err(|_| SEND_FILE_NOT_FOUND)?;
    if !metadata.is_file() {
        return Err(SEND_FILE_NOT_FOUND);
    }
    let name = file_name(path);
    let is_image = crate::commands::file_manager::manifest::is_image_ext(&name);
    if metadata.len() > size_limit(route.provider, is_image) {
        return Err(SEND_FILE_TOO_LARGE);
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| SEND_FILE_NOT_FOUND)?;
    let mime = crate::commands::file_manager::manifest::guess_mime(&name);
    let attachment_id = uuid::Uuid::new_v4().to_string();

    let request = ChannelOutboundRequest {
        schema_version: 1,
        delivery_id: uuid::Uuid::new_v4().to_string(),
        // 每次调用都是一次显式的发送意图，因此幂等键唯一：出站账本不该把 agent 有意发第二次
        // 的同一个文件当成重放吞掉。
        request_id: format!("file:{attachment_id}"),
        provider: route.provider,
        account_id: route.account_id.clone(),
        peer: route.peer.clone(),
        operation: ChannelOperation::File,
        message: serde_json::json!({
            "type": if is_image { "image" } else { "file" },
            "text": caption,
            "name": name,
        }),
        attachment_refs: vec![attachment_id.clone()],
        reply_target: route.reply_target.clone(),
    };
    channel.reserve_outbound(config, &request).await?;
    let encoded = serde_json::to_value(&request).map_err(|_| SEND_FILE_NOT_FOUND)?;
    // 先登记等待者再发：ack 完全可能比这行代码之后的调度先到。
    let ack = channel.watch_delivery(&request.delivery_id).await;
    let chunks = chunks(&attachment_id, &name, mime, &bytes);
    // 这一行是"发出去了没有"的锚点：`delivery_id` 要能和后面那条 ack 日志对上。对不上就说明
    // 回执认领错了人，而那个故障的表象是"对面收到了文件，agent 却报失败"。
    tracing::info!(
        delivery_id = %request.delivery_id,
        bytes = bytes.len(),
        chunks = chunks.len(),
        is_image,
        "channel file delivery started"
    );
    let started = std::time::Instant::now();
    channel
        .lifecycle
        .attach_and_deliver(&chunks, &encoded)
        .await?;
    let outcome = match tokio::time::timeout(ACK_TIMEOUT, ack).await {
        Ok(Ok(outcome)) => outcome,
        // 超时或等待通道被丢弃：连接器没在约定时间内回话。**这不等于没发出去**，见
        // [`SEND_FILE_NOT_ACKED`]。耗时要记：它区分"真的卡在 provider"和"上限设太紧"。
        _ => {
            channel.forget_delivery(&request.delivery_id).await;
            tracing::warn!(
                delivery_id = %request.delivery_id,
                elapsed_ms = started.elapsed().as_millis(),
                "channel file delivery was never acknowledged"
            );
            return Err(SEND_FILE_NOT_ACKED);
        }
    };
    tracing::info!(
        delivery_id = %request.delivery_id,
        elapsed_ms = started.elapsed().as_millis(),
        delivered = outcome.delivered,
        // 连接器的原始码只进日志：静态码是给人看的归类，排查时要的是这个。
        error_code = outcome.error_code.as_deref().unwrap_or_default(),
        "channel file delivery settled"
    );
    if !outcome.delivered {
        // provider 的失败码原样上抛：agent 据此告诉用户"上传被拒（多半缺 im:resource 权限）"，
        // 而不是笼统地说一句发送失败。
        return Err(send_file_failure::provider_failure(
            outcome.error_code.as_deref(),
        ));
    }
    Ok(SentFile {
        name,
        bytes: metadata.len(),
        is_image,
    })
}

/// 一份字节 → 若干分块控制帧载荷；空文件也发一块，否则连接器等不到 `is_final`。
pub fn chunks(
    attachment_id: &str,
    name: &str,
    mime_type: &str,
    bytes: &[u8],
) -> Vec<serde_json::Value> {
    let windows: Vec<&[u8]> = if bytes.is_empty() {
        vec![&[]]
    } else {
        bytes.chunks(CHUNK_BYTES).collect()
    };
    let last = windows.len() - 1;
    windows
        .into_iter()
        .enumerate()
        .map(|(index, window)| {
            serde_json::json!({
                "schema_version": 1,
                "attachment_id": attachment_id,
                "seq": index,
                "is_final": index == last,
                "name": name,
                "mime_type": mime_type,
                "total_bytes": bytes.len(),
                "data_b64": BASE64_STANDARD.encode(window),
            })
        })
        .collect()
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "attachment".to_owned())
}

/// 这个路由对应的账号允许发文件吗。与 [`deliver_file`] 里的判定同一处，供测试直接锁住
/// 「默认关」这条语义——它是这条外流通道唯一的开关，靠一次端到端投递去覆盖太贵。
fn account_allows_files(config: &ChannelConfig, route: &PeerRoute) -> bool {
    config
        .accounts
        .iter()
        .find(|item| item.provider == route.provider.into() && item.account_id == route.account_id)
        .is_some_and(|item| item.enabled && item.allow_send_files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
    use crate::channel::generated_outbound::ChannelProvider;

    fn config(allow_send_files: bool) -> ChannelConfig {
        ChannelConfig {
            enabled: true,
            accounts: vec![ConnectorAccountConfig {
                provider: ConnectorProvider::Lark,
                account_id: "cli_app".into(),
                enabled: true,
                permission: Default::default(),
                allow_send_files,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec!["oc-1".into()],
                model_key: None,
                proxy_url: None,
            }],
        }
    }

    fn route() -> PeerRoute {
        PeerRoute {
            provider: ChannelProvider::Lark,
            account_id: "cli_app".into(),
            peer: serde_json::json!({"type": "dm", "id": "oc-1"}),
            reply_target: serde_json::json!({}),
        }
    }

    #[test]
    fn sending_files_is_off_until_the_account_says_otherwise() {
        // 权限档管不到这件事：只读档也能读遍工作区，外流必须单独放行。
        assert!(!account_allows_files(&config(false), &route()));
        assert!(account_allows_files(&config(true), &route()));
    }

    #[test]
    fn chunks_cover_every_byte_and_only_the_last_is_final() {
        let bytes = vec![7_u8; CHUNK_BYTES + 5];
        let produced = chunks("a1", "big.bin", "application/octet-stream", &bytes);
        assert_eq!(produced.len(), 2);
        assert_eq!(produced[0]["is_final"], false);
        assert_eq!(produced[1]["is_final"], true);
        assert_eq!(produced[0]["total_bytes"], bytes.len());
        let rebuilt: Vec<u8> = produced
            .iter()
            .flat_map(|chunk| {
                BASE64_STANDARD
                    .decode(chunk["data_b64"].as_str().expect("b64"))
                    .expect("decode")
            })
            .collect();
        assert_eq!(rebuilt, bytes);
    }

    #[test]
    fn an_empty_file_still_produces_one_final_chunk() {
        // 不发这一块，连接器会永远等 is_final，那次投递就挂在半路。
        let produced = chunks("a1", "empty.txt", "text/plain", &[]);
        assert_eq!(produced.len(), 1);
        assert_eq!(produced[0]["is_final"], true);
        assert_eq!(produced[0]["data_b64"], "");
    }

    #[test]
    fn the_file_name_survives_but_never_the_directory() {
        assert_eq!(file_name(Path::new("/tmp/out/报告.pdf")), "报告.pdf");
        assert_eq!(file_name(Path::new("shot.png")), "shot.png");
    }
}
