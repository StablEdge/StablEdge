//! 代码节点 JavaScript 的宿主执行（Q-265 甲）：随包 node 跑内嵌的 worker
//! （`code_run_js_worker.mjs`，经 `include_str!` 编进宿主，不另占资源文件）。
//!
//! 协议、进程树与超时都和 Python 共用 [`super::code_run`]；这里只决定「用哪个 node、带什么参数」：
//! - node 用随包的那份（[`crate::runtime_bin::node_exe`]）；开发构建在随包缺失时回落到源码树
//!   `src-tauri/resources` 下预装的那份；都没有时报 [`super::code_run::CODE_RUN_RUNTIME_MISSING`]，
//!   不回落系统 node（片段的行为不随用户机器上装的 node 版本变）；
//! - cwd 放在系统临时目录，`NODE_OPTIONS` 不传（防止 `--require` 之类的注入改变 worker）。

use super::code_run::{fail, CodeRunError, WorkerCommand, CODE_RUN_RUNTIME_MISSING};
use std::path::{Path, PathBuf};

/// worker 源码。
const WORKER_SOURCE: &str = include_str!("code_run_js_worker.mjs");
/// worker 按 ES module 求值（顶层 `await`、`import`）。
const ARG_INPUT_TYPE_MODULE: &str = "--input-type=module";
const ARG_EVAL: &str = "-e";
/// 不传给 node 的环境变量（与 `std::env::vars_os` 的键比较时按大写）。
const ENV_NODE_OPTIONS: &str = "NODE_OPTIONS";
/// 开发构建的后备：源码树里预装资源相对 `CARGO_MANIFEST_DIR` 的目录。
const SOURCE_RESOURCES_DIR: &str = "resources";

/// node 候选，按优先级：随包、（仅开发构建）源码树。
fn candidates(resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = resource_dir
        .map(crate::runtime_bin::node_exe)
        .into_iter()
        .collect();
    if cfg!(debug_assertions) {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE_RESOURCES_DIR);
        list.push(crate::runtime_bin::node_exe(&source));
    }
    list
}

/// 纯查找：第一个存在的候选。
fn pick(candidates: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    candidates
        .iter()
        .find(|candidate| exists(candidate.as_path()))
        .cloned()
}

fn resource_dir() -> Option<PathBuf> {
    crate::host::context()
        .ok()
        .and_then(|context| context.paths().resource_dir())
}

pub(super) fn worker_command() -> Result<WorkerCommand, CodeRunError> {
    let listed = candidates(resource_dir().as_deref());
    let Some(program) = pick(&listed, Path::is_file) else {
        let tried: Vec<String> = listed.iter().map(|p| p.display().to_string()).collect();
        return Err(fail(
            CODE_RUN_RUNTIME_MISSING,
            format!("找不到随包 node：{}", tried.join(", ")),
        ));
    };
    Ok(WorkerCommand {
        program,
        args: vec![
            ARG_INPUT_TYPE_MODULE.to_owned(),
            ARG_EVAL.to_owned(),
            WORKER_SOURCE.to_owned(),
        ],
        cwd: Some(std::env::temp_dir()),
        envs: Vec::new(),
        env_removed: vec![ENV_NODE_OPTIONS],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_node_wins_and_missing_reports_none() {
        let bundled = crate::runtime_bin::node_exe(Path::new("install"));
        let source = crate::runtime_bin::node_exe(Path::new("src-tree"));
        let both = [bundled.clone(), source.clone()];
        assert_eq!(pick(&both, |_| true), Some(bundled.clone()));
        assert_eq!(pick(&both, |p| p == source.as_path()), Some(source));
        assert_eq!(pick(&both, |_| false), None);
    }

    #[test]
    fn candidates_start_with_bundled_node() {
        let resource = PathBuf::from("res");
        let listed = candidates(Some(resource.as_path()));
        assert_eq!(
            listed.first(),
            Some(&crate::runtime_bin::node_exe(&resource))
        );
        assert_eq!(candidates(None).len(), listed.len() - 1);
    }

    /// worker 协议的关键字段在源码里，改协议时这里先红。
    #[test]
    fn worker_source_speaks_the_nonce_protocol() {
        for needle in ["request.nonce", "request.code", "request.input", "ok: true"] {
            assert!(WORKER_SOURCE.contains(needle), "{needle}");
        }
    }
}
