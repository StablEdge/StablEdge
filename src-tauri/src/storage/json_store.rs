//! JSON 文件存储的通用基元：原子写 / 纯读 reader / 持锁 quarantine reader。
//!
//! 任务中心通过 `task_storage::io` 委托到这里，复用统一 helper，
//! 避免重复实现；行为与命名模板由本模块测试守护。
//!
//! - [`atomic_write`]：`tmp + rename` 原子替换，保证并发 reader 要么看到
//!   旧完整文件、要么看到新完整文件；tmp 名携带 `pid + nanos`。
//! - [`write_json_pretty`]：`atomic_write` 的 JSON 包装。
//! - [`read_json_vec`]：纯读 reader，解析失败只上抛 Err、绝不动磁盘
//!   （避免与写侧 atomic_write 产生"搬走健康新文件"的 race）。
//! - [`read_json_vec_or_quarantine`]：持锁 reader，坏 JSON 时 rename 到
//!   `<name>.corrupt.<unix_ms>.bak` 并以空数组继续；签名要求调用方传入
//!   `&MutexGuard`，未持锁调用编译期被拒绝。
//!
//! 语义细节（职责划分与 race 分析）由本模块注释和测试共同约束。

use serde::{de::DeserializeOwned, Serialize};
use std::path::Path;

/// `read_json_vec_or_quarantine` 构造 `.bak` 名时，path 无 file_name 的兜底
/// （逻辑上不应命中；留着是为了不 panic）。
pub const QUARANTINE_FALLBACK_NAME: &str = "index.json";
/// `atomic_write` 构造 tmp 名时，path 无 file_name 的兜底（同上）。
pub const ATOMIC_FALLBACK_NAME: &str = "atomic";

/// 构造 quarantine 备份文件名：`{base}.corrupt.{unix_ms}.bak`。
///
/// 命名模板同时是"grep 取证文件 / 回退脚本模式匹配"的依据——改命名规则
/// 请同步改下游运维脚本。
pub fn corrupt_backup_file_name(base: &str, unix_ms: i64) -> String {
    format!("{}.corrupt.{}.bak", base, unix_ms)
}

/// 构造原子写临时文件名：`.{base}.tmp.{pid}.{ns}`。
///
/// 以 `.` 开头 + pid/ns 携带：本进程崩溃时残留 tmp 不会被误判成合法业务
/// 文件；多进程 / 多调用并发也不会互相踩。
pub fn atomic_tmp_file_name(base: &str, pid: u32, ns: i64) -> String {
    format!(".{}.tmp.{}.{}", base, pid, ns)
}

/// 原子写：`tmp + rename`。
///
/// POSIX 上 rename 是目录项级原子替换；Windows 上 `std::fs::rename` 内部用
/// `MoveFileExW(... MOVEFILE_REPLACE_EXISTING ...)` 对有 ACL 写权限的同卷
/// 目标同样原子。写失败或 rename 失败都尽力 `remove_file(tmp)` 清理残留。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let pid = std::process::id();
    let ts_nanos = chrono::Utc::now()
        .timestamp_nanos_opt()
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis() * 1_000_000);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(ATOMIC_FALLBACK_NAME);
    let tmp = path.with_file_name(atomic_tmp_file_name(file_name, pid, ts_nanos));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("写入临时文件失败: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("原子替换失败: {e}"));
    }
    Ok(())
}

/// [`atomic_write`] 的 JSON pretty 包装。
pub fn write_json_pretty<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    atomic_write(path, json.as_bytes())
}

/// 纯读语义的索引读取：只"读 + 解析"，解析失败直接上抛 Err，不对磁盘做
/// 任何 rename / quarantine（reader 不动磁盘纪律）。
///
/// - 文件不存在 / 内容为空 → `Ok(vec![])`；
/// - I/O 层失败 → `Err("读取失败: ...")`；
/// - JSON 解析失败 → `Err("解析失败: ...")`。
pub fn read_json_vec<T: DeserializeOwned>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取失败: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(vec![]);
    }
    serde_json::from_str(&raw).map_err(|e| format!("解析失败: {e}"))
}

/// 持锁版本的索引读取：解析失败时自愈为空并把坏文件 quarantine。
///
/// 调用方**必须先持有对应域的索引锁**并以 `&MutexGuard` 传入——签名把
/// "未持锁就调 quarantine reader"从注释约束升级为编译期报错。
///
/// - 文件不存在 / 空 → `Ok(vec![])`；
/// - 成功解析 → `Ok(parsed)`；
/// - 解析失败 → rename 到 `<name>.corrupt.<unix_ms>.bak`，warn 后返回
///   `Ok(vec![])`；quarantine 自身失败 → 上抛 Err。
pub fn read_json_vec_or_quarantine<T: DeserializeOwned>(
    _guard: &tokio::sync::MutexGuard<'_, ()>,
    path: &Path,
) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取失败: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(vec![]);
    }
    match serde_json::from_str(&raw) {
        Ok(v) => Ok(v),
        Err(parse_err) => {
            let ts = chrono::Utc::now().timestamp_millis();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(QUARANTINE_FALLBACK_NAME);
            let backup = path.with_file_name(corrupt_backup_file_name(file_name, ts));
            match std::fs::rename(path, &backup) {
                Ok(()) => {
                    tracing::warn!(
                        "JSON 索引解析失败已 quarantine: src={} backup={} reason={}",
                        path.display(),
                        backup.display(),
                        parse_err
                    );
                    Ok(vec![])
                }
                Err(rename_err) => {
                    tracing::warn!(
                        "JSON 索引解析失败且 quarantine 失败: path={} parse_err={} rename_err={}",
                        path.display(),
                        parse_err,
                        rename_err
                    );
                    Err(format!("解析失败: {parse_err}"))
                }
            }
        }
    }
}
