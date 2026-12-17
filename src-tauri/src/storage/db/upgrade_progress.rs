//! 启动期数据升级的进度，供升级页轮询（`diagnostics_storage_upgrade_get`）。
//!
//! 只有启动流程调用 [`begin`] 后才记录；测试、切换账号等其他开库路径里 [`report`] 是空操作。
//! [`finish`] 之后快照为 `None`，前端据此放行正常启动。

use crate::storage::legacy_debug_log::LegacyLogCleanup;
use serde::Serialize;
use specta::Type;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StorageUpgradePhase {
    /// 后台初始化已开始，但还没开始备份或转换；本次打开的账号可能根本不需要转换。
    Preparing,
    /// 清理旧版本遗留的调试日志，见 [`crate::storage::legacy_debug_log`]；没有遗留文件时不进入。
    Cleanup,
    Backup,
    Convert,
    Starting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageUpgradeProgress {
    pub phase: StorageUpgradePhase,
    /// 当前阶段已完成量；`total` 为 0 表示该阶段没有可计数的进度。
    pub done: u32,
    pub total: u32,
    /// 遗留调试日志的清理结果；本次没做清理为 `None`，做过后在后续阶段一直带着。
    pub legacy_log_cleanup: Option<LegacyLogCleanup>,
}

static STATE: Mutex<Option<StorageUpgradeProgress>> = Mutex::new(None);
static LEGACY_LOG_CLEANUP: Mutex<Option<LegacyLogCleanup>> = Mutex::new(None);

fn update(next: Option<StorageUpgradeProgress>, only_if_active: bool) {
    if let Ok(mut state) = STATE.lock() {
        if only_if_active && state.is_none() {
            return;
        }
        // 没做过备份或转换时，启动收尾仍算准备中，前端不必为此弹出升级页。
        let skipped_upgrade = state.is_some_and(|s| s.phase == StorageUpgradePhase::Preparing)
            && next.is_some_and(|n| n.phase == StorageUpgradePhase::Starting);
        if !skipped_upgrade {
            *state = next;
        }
    }
}

pub fn begin() {
    update(
        Some(StorageUpgradeProgress {
            phase: StorageUpgradePhase::Preparing,
            done: 0,
            total: 0,
            legacy_log_cleanup: None,
        }),
        false,
    );
}

pub fn report(phase: StorageUpgradePhase, done: u64, total: u64) {
    let clamp = |value: u64| u32::try_from(value).unwrap_or(u32::MAX);
    update(
        Some(StorageUpgradeProgress {
            phase,
            done: clamp(done),
            total: clamp(total),
            legacy_log_cleanup: None,
        }),
        true,
    );
}

/// 记下遗留日志清理结果；升级未开始（[`begin`] 之前或 [`finish`] 之后）时是空操作。
pub fn record_legacy_log_cleanup(result: LegacyLogCleanup) {
    let active = STATE.lock().is_ok_and(|state| state.is_some());
    if !active {
        return;
    }
    if let Ok(mut cleanup) = LEGACY_LOG_CLEANUP.lock() {
        *cleanup = Some(result);
    }
}

pub fn finish() {
    update(None, false);
    if let Ok(mut cleanup) = LEGACY_LOG_CLEANUP.lock() {
        *cleanup = None;
    }
}

pub fn snapshot() -> Option<StorageUpgradeProgress> {
    let progress = STATE.lock().ok().and_then(|state| *state)?;
    let legacy_log_cleanup = LEGACY_LOG_CLEANUP.lock().ok().and_then(|cleanup| *cleanup);
    Some(StorageUpgradeProgress {
        legacy_log_cleanup,
        ..progress
    })
}
