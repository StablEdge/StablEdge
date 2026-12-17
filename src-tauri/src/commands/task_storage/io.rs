//! task 域 JSON 读写基元：全部委托跨域共享的
//! [`crate::storage::json_store`]（设计 §6.1："复用既有 helper，不重复
//! 实现"）；语义包括原子写、reader 不动磁盘和持锁 quarantine。
//!
//! 补充一个 task 域特有的单对象 reader：[`read_json_file`]（definition /
//! run 记录不是 Vec 索引，`read_json_vec` 不适用）。

use serde::de::DeserializeOwned;
use std::path::Path;

pub(super) use crate::storage::json_store::{
    read_json_vec, read_json_vec_or_quarantine, write_json_pretty,
};

/// 读取单个 JSON 对象文件（definition.json / `{run_id}.json`）。
///
/// - 文件不存在 → `Ok(None)`（由调用方决定是否算"不存在"错误）；
/// - I/O 失败 → `Err("读取失败: ...")`；
/// - 解析失败 → `Err("解析失败: ...")`（纯读语义，不动磁盘）。
pub(crate) fn read_json_file<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取失败: {e}"))?;
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|e| format!("解析失败: {e}"))
}
