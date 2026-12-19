//! Linux：装插件包时，清单里哪些入口是按可执行文件启动的。只在 Linux 上编（`plugin/installer.rs`）。
//!
//! 安装时要给这些入口补执行位（为什么补、还补哪些文件见 `security/worker_exec.rs`）。「按可执行
//! 文件启动」用的是启动时那一份规则（`global_worker/manager/spawn.rs`），这里不另写一套。

use crate::global_worker::manager::{is_executable_runtime, runtime_from_entrypoint};
use crate::plugin::manifest::PluginManifest;

/// 清单里按可执行文件启动的入口：插件自己的 `entrypoint` 加每个 Worker 的。
pub(super) fn executable_entries(manifest: &PluginManifest) -> Vec<&str> {
    manifest
        .entrypoint
        .iter()
        .map(|entry| entry.as_str())
        .chain(
            manifest
                .workers
                .iter()
                .map(|worker| worker.entrypoint.as_str()),
        )
        .filter(|entry| is_executable_entry(entry))
        .collect()
}

/// 这个入口是不是按可执行文件启动（不是交给解释器的脚本）。
fn is_executable_entry(entry: &str) -> bool {
    runtime_from_entrypoint(entry).is_ok_and(is_executable_runtime)
}

/// 装完的包目录里执行位对不对（走真安装路径）。
#[cfg(test)]
#[path = "exec_bit_tests.rs"]
mod exec_bit_tests;
