//! 待接入列表行上的外部条目摘要（0.4.7 P8 H5，`IntakeItem.ext`）：读时从快照表 `issue_ext_item`
//! 算，不落库。非外部来源、或外部来源还没有快照行（旧数据、快照被清）时为 `None`，不报错。

use super::types::{IntakeItem, IntakeSource};
use crate::issues::codes::IssueResult;
use crate::issues::platform::codegen_ts::object_kind;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// 列表要用的外部条目字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeExtSummary {
    /// 对象种类（`ObjectKind` 小写，同 `ExtSourceStatus.kind`）。
    pub kind: String,
    /// 平台允许经接口处理、且规格声明了同意 / 拒绝：详情里才出两个按钮。
    pub decidable: bool,
    /// 发起人显示名（同 `actorDisplay`）。
    pub from: Option<String>,
    /// 截止时间（毫秒）。
    pub due_at: Option<i64>,
}

/// 一行的摘要（同一待接入有多行快照时取最近看到的）。
pub fn summary_of(conn: &Connection, item: &IntakeItem) -> IssueResult<Option<IntakeExtSummary>> {
    let IntakeSource::External(source) = item.source else {
        return Ok(None);
    };
    let found: Option<(bool, Option<i64>)> = conn
        .prepare_cached(
            "SELECT decidable, due_at FROM issue_ext_item WHERE intake_id = ?1
             ORDER BY last_seen_at DESC LIMIT 1",
        )?
        .query_row([item.id.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let spec = source.spec();
    Ok(found.map(|(decidable, due_at)| IntakeExtSummary {
        kind: object_kind(spec.object_kind).to_owned(),
        decidable: decidable && spec.caps.writeback.decide,
        from: item.actor_display.clone(),
        due_at,
    }))
}

/// 给一批行填上 `ext`。
pub fn attach(conn: &Connection, items: &mut [IntakeItem]) -> IssueResult<()> {
    for item in items.iter_mut() {
        item.ext = summary_of(conn, item)?;
    }
    Ok(())
}
