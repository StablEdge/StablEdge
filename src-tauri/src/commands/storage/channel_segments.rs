//! 渠道对话落库前的形状：segment 怎么长、轮次怎么并（历史怎么摘见 [`super::channel_history`]）。
//!
//! 和 [`super::channel_threads`] 分开是因为这一层**不需要库**：id 与 turn 的约定、"同轮重写
//! 不重复"、"历史只取说过的话"这些不变式全都是纯函数性质，能直接断言。它们同时也是与前端
//! 渲染耦合最紧的部分（形状就是前端的 `ChatSegment`），值得单独放一处。

use super::channel_midround;

const ROLE_ASSISTANT: &str = "assistant";
/// 用户段的 role 与 segType 同值（前端 `ChatSegment`）。
pub(crate) const ROLE_USER: &str = "user";
/// 压缩摘要段（前端 `streamCompact.handleCompact`）。
pub(crate) const SEG_SUMMARY: &str = "summary";
/// 前端 `CompactSummaryMetadata.coversThroughSeqNo`：后台压缩换入的摘要盖到哪个序号。
pub(crate) const META_COVERS_THROUGH_SEQ_NO: &str = "coversThroughSeqNo";
/// 前端 `CompactSummaryMetadata.cacheEpoch`：压缩后这条对话的缓存阶段。
pub(crate) const META_CACHE_EPOCH: &str = "cacheEpoch";

/// 后台压缩换入的摘要段要写的切点。切在本轮时要等落库编号（[`turn_values`]）才算得出序号。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SummaryCut {
    /// 切点在之前的轮次：被覆盖的最后一个序号已知。
    Through(i64),
    /// 切点是本轮某次模型迭代：覆盖到该迭代第一段之前。
    BeforeIteration(String),
}

/// 远端一轮里的一段过程：一段思考、一次工具调用、一次工具结果，或最终回复。
///
/// 存在的理由是"桌面端要完整记录、渠道对面只要结论"这条不对称：渠道那边发的是最终文本，
/// 而桌面端打开同一条对话时该看到与本机跑一轮一样的东西——思考、工具卡片、结果。形状照
/// 抄前端 `ChatSegment` 的可选字段（`toolName` / `toolCallId`），因为工具卡片是靠
/// `toolCallId` 把调用与结果配对渲染的，缺了它两者会各显示成一张孤卡。
///
/// 轮中送达是唯一的用户段（`role = "user"`，带 `metadata`），见 [`super::channel_midround`]。
#[derive(Clone)]
pub(crate) struct TurnSegment {
    pub(crate) seg_type: &'static str,
    pub(crate) role: &'static str,
    pub(crate) content: String,
    pub(crate) tool_name: Option<String>,
    pub(crate) tool_call_id: Option<String>,
    /// 前端 `ChatSegment.metadata`；轮中送达段、方案段、摘要段带。
    pub(crate) metadata: Option<serde_json::Value>,
    /// 前端 `ChatSegment.modelIterationId`：后台压缩的切点可能指向本轮的某次迭代。
    pub(crate) model_iteration_id: Option<String>,
    /// 只有后台换入的摘要段带，落库时写成 `metadata.coversThroughSeqNo`。
    pub(crate) summary_cut: Option<SummaryCut>,
    /// 这段**首次出现**的时刻。整轮反复重写，落库时取"现在"会让已有的段一直往后跳。
    created_at: i64,
}

impl TurnSegment {
    pub(crate) fn text(seg_type: &'static str, content: String) -> Self {
        Self {
            seg_type,
            role: ROLE_ASSISTANT,
            content,
            tool_name: None,
            tool_call_id: None,
            metadata: None,
            model_iteration_id: None,
            summary_cut: None,
            created_at: chrono::Utc::now().timestamp_millis(),
        }
    }

    /// 一条系统轮用户段（轮中送达）：在整轮里自成一个用户回合，见 [`merge_turn`]。
    pub(crate) fn user(content: String, metadata: serde_json::Value) -> Self {
        Self {
            seg_type: ROLE_USER,
            role: ROLE_USER,
            metadata: Some(metadata),
            ..Self::text(ROLE_USER, content)
        }
    }

    pub(crate) fn tool(
        seg_type: &'static str,
        content: String,
        tool_name: String,
        tool_call_id: String,
    ) -> Self {
        Self {
            tool_name: Some(tool_name),
            tool_call_id: Some(tool_call_id),
            ..Self::text(seg_type, content)
        }
    }

    fn to_json(
        &self,
        thread_id: &str,
        turn_id: &str,
        seq_no: i64,
        covers: Option<i64>,
    ) -> serde_json::Value {
        let mut value = serde_json::json!({
            "id": format!("seg-{thread_id}-{seq_no}"),
            "threadId": thread_id,
            "turnId": turn_id,
            "seqNo": seq_no,
            "createdAt": self.created_at,
            "role": self.role,
            "segType": self.seg_type,
            "content": self.content,
        });
        let map = value.as_object_mut().expect("json! 构造的是 object");
        if let Some(name) = &self.tool_name {
            map.insert("toolName".to_owned(), serde_json::json!(name));
        }
        if let Some(call_id) = &self.tool_call_id {
            map.insert("toolCallId".to_owned(), serde_json::json!(call_id));
        }
        if let Some(metadata) = &self.metadata {
            map.insert("metadata".to_owned(), metadata.clone());
        }
        if let Some(iteration) = &self.model_iteration_id {
            map.insert("modelIterationId".to_owned(), serde_json::json!(iteration));
        }
        if let Some(covers) = covers {
            let metadata = map
                .entry("metadata")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(metadata) = metadata.as_object_mut() {
                metadata.insert(META_COVERS_THROUGH_SEQ_NO.to_owned(), covers.into());
            }
        }
        value
    }
}

/// 摘要切点落成序号：本轮第 `index` 段的序号是 `base_seq + 1 + index`，盖到它之前就是
/// `base_seq + index`。本轮找不到那次迭代（段被撤回）时按「本轮全部保留」算：多带几段
/// 上下文只是多花 token，少带才会让模型丢上文。
fn covers_through(cut: &SummaryCut, base_seq: i64, segments: &[TurnSegment]) -> i64 {
    match cut {
        SummaryCut::Through(seq) => *seq,
        SummaryCut::BeforeIteration(id) => segments
            .iter()
            .position(|segment| segment.model_iteration_id.as_deref() == Some(id.as_str()))
            .map_or(base_seq, |index| base_seq + index as i64),
    }
}

/// 同一会话下"第 N 条对话"的分隔符。
///
/// 用双横线是为了让 `base` 可判定地切回来：基名是 `channel-<provider>-<十六进制摘要>`，
/// provider slug 与摘要里都不会出现 `--`。靠"末段是不是数字"来切会在摘要恰好全是
/// 数字时切错人。
const THREAD_SERIAL_SEPARATOR: &str = "--";

/// 会话基名：同一个渠道对话人的全部对话共享它，`latest_thread` 就按它前缀匹配。
pub(crate) fn thread_base(thread_id: &str) -> &str {
    thread_id
        .split(THREAD_SERIAL_SEPARATOR)
        .next()
        .unwrap_or(thread_id)
}

/// 同一会话下的下一条对话 id。
///
/// 带毫秒是为了让 `latest_thread`（按 `created_at DESC, id DESC` 取）稳定选到它；
/// 再缀一小段随机是防同一毫秒内两次新建撞成同一行。
pub(crate) fn next_thread_id(current_thread_id: &str) -> String {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    format!(
        "{}{}{}-{}",
        thread_base(current_thread_id),
        THREAD_SERIAL_SEPARATOR,
        chrono::Utc::now().timestamp_millis(),
        &suffix[..8]
    )
}

/// 把这一轮的最新形态并回整条对话：同 turn 的旧段整体让位，其余原样保留。
///
/// 纯函数，因为它的不变式（重写不重复、其余轮次不动、序号仍单调）正是"过程边跑边写"能不
/// 能看的全部依据。轮中送达段把本轮切成 `turn_id` → `-steer-N` → `-run-N`（与前端同样的回合约定），
/// 重写时这些派生回合一并让位。
pub(crate) fn merge_turn(
    existing: Vec<serde_json::Value>,
    thread_id: &str,
    turn_id: &str,
    segments: &[TurnSegment],
) -> Vec<serde_json::Value> {
    let mut kept: Vec<serde_json::Value> = existing
        .into_iter()
        .filter(|item| {
            let id = item.get("turnId").and_then(serde_json::Value::as_str);
            !id.is_some_and(|id| channel_midround::belongs_to_turn(id, turn_id))
        })
        .collect();
    let base_seq = kept
        .iter()
        .filter_map(|item| item.get("seqNo").and_then(serde_json::Value::as_i64))
        .max()
        .unwrap_or(0);
    kept.extend(turn_values(thread_id, turn_id, base_seq, segments));
    kept
}

/// 本轮最新形态的各段：序号接在 `base_seq`（其余轮次的最大序号）之后，回合 id 按轮中送达
/// 切分。[`merge_turn`] 与按段写入（`channel_turn_write`）共用，两边生成的段逐字段相同。
pub(crate) fn turn_values(
    thread_id: &str,
    turn_id: &str,
    base_seq: i64,
    segments: &[TurnSegment],
) -> Vec<serde_json::Value> {
    let turn_ids = channel_midround::turn_ids(turn_id, segments);
    segments
        .iter()
        .zip(&turn_ids)
        .enumerate()
        .map(|(index, (item, item_turn))| {
            let covers = item
                .summary_cut
                .as_ref()
                .map(|cut| covers_through(cut, base_seq, segments));
            item.to_json(thread_id, item_turn, base_seq + 1 + index as i64, covers)
        })
        .collect()
}

/// 一条 segment，turn id 按角色分开生成。
///
/// **同一轮的问与答必须落在不同的 turn id 上。** 前端 `buildRenderTurns` 按 turn id
/// 归并，一个 turn 的角色取该 turn 里第一条 segment 的角色——问答共用一个 id 时整轮
/// 被判成 user turn，回复正文虽在库里却渲染不出来（桌面端只看到自己的提问）。桌面端
/// 侧的约定同样是 `turn-user-*` / `turn-assistant-*` 两条，这里照抄。
pub(crate) fn segment(
    thread_id: &str,
    seq_no: i64,
    role: &str,
    seg_type: &str,
    content: &str,
) -> serde_json::Value {
    serde_json::json!({
        "id": format!("seg-{thread_id}-{seq_no}"),
        "threadId": thread_id,
        "turnId": format!("turn-{role}-{}", uuid::Uuid::new_v4()),
        "seqNo": seq_no,
        "createdAt": chrono::Utc::now().timestamp_millis(),
        "role": role,
        "segType": seg_type,
        "content": content,
    })
}

#[cfg(test)]
#[path = "channel_segments_tests.rs"]
mod tests;
