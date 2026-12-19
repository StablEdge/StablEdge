//! bwrap_cmd 各测试模块共用的辅助函数（只在 cfg(test) 下编译）。

use super::*;

use crate::run_args::parse_run;

pub(super) const SELF: &str = "/opt/stabledge/stabledge-sandbox";

/// 合法命令行的公共尾巴（--cwd 不在任何绑定里也没关系：这里只测拼接）。
const TAIL: [&str; 6] = ["--net", "deny", "--cwd", "/tmp/work", "--", "/usr/bin/true"];

/// 较新的选项能用（bubblewrap 0.8.0 起、非 setuid 安装）。
pub(super) const WITH_DISABLE_USERNS: BwrapFeatures = BwrapFeatures {
    disable_userns: true,
};

/// 测试里用的 `--shm-dir` 目录（只测拼接，不要求它存在）。
pub(super) const SHM_DIR: &str = "/var/cache/app/call-1/shm";

pub(super) fn argv_for_features(items: &[&str], features: BwrapFeatures) -> Vec<String> {
    let run = parse_run(items.iter().map(OsString::from).collect()).expect("测试输入应合法");
    build_bwrap_argv(&run, Path::new(SELF), features)
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

/// 只用基线选项（bubblewrap 0.6.1 的情形）。
pub(super) fn argv_for(items: &[&str]) -> Vec<String> {
    argv_for_features(items, BwrapFeatures::BASELINE)
}

/// `extra` 加上公共尾巴，只用基线选项。
pub(super) fn argv_with(extra: &[&str]) -> Vec<String> {
    argv_with_features(extra, BwrapFeatures::BASELINE)
}

/// `extra` 加上公共尾巴。
pub(super) fn argv_with_features(extra: &[&str], features: BwrapFeatures) -> Vec<String> {
    let mut items: Vec<&str> = extra.to_vec();
    items.extend_from_slice(&TAIL);
    argv_for_features(&items, features)
}

fn separator(argv: &[String]) -> usize {
    argv.iter().position(|a| a == "--").expect("应有 --")
}

/// bwrap 自己的选项部分（第一个 `--` 之前）。
pub(super) fn bwrap_part(argv: &[String]) -> &[String] {
    &argv[..separator(argv)]
}

/// 第一个 `--` 之后：启动器自身路径和内层参数。
pub(super) fn after_separator(argv: &[String]) -> &[String] {
    &argv[separator(argv) + 1..]
}

/// 取出所有绑定：(选项, 源, 目标)。
fn raw_binds(argv: &[String]) -> Vec<(String, String, String)> {
    let part = bwrap_part(argv);
    let mut out = Vec::new();
    let mut i = 0;
    while i < part.len() {
        if part[i] == "--ro-bind" || part[i] == "--bind" {
            out.push((part[i].clone(), part[i + 1].clone(), part[i + 2].clone()));
            i += 3;
        } else {
            i += 1;
        }
    }
    out
}

/// 取出调用方规则和启动器自身的绑定：(选项, 路径)。同时检查源和目标相同。
/// 目标是 `/dev/shm` 的那一条（`--shm-dir`）不在里面，用 `shm_binds` 取。
pub(super) fn binds(argv: &[String]) -> Vec<(String, String)> {
    raw_binds(argv)
        .into_iter()
        .filter(|(_, _, target)| target != SHM_PATH)
        .map(|(option, source, target)| {
            assert_eq!(source, target, "绑定的源和目标应相同");
            (option, source)
        })
        .collect()
}

/// 目标是 `/dev/shm` 的绑定：(选项, 源)。
pub(super) fn shm_binds(argv: &[String]) -> Vec<(String, String)> {
    raw_binds(argv)
        .into_iter()
        .filter(|(_, _, target)| target == SHM_PATH)
        .map(|(option, source, _)| (option, source))
        .collect()
}

pub(super) fn bind(option: &str, path: &str) -> (String, String) {
    (option.to_string(), path.to_string())
}

/// 某个路径的绑定用的是哪个选项；必须正好绑了一次。
pub(super) fn bind_option(argv: &[String], path: &str) -> String {
    let mut found = binds(argv).into_iter().filter(|(_, bound)| bound == path);
    let first = found.next();
    assert!(found.next().is_none(), "{path} 绑了不止一次");
    let (option, _) = first.unwrap_or_else(|| panic!("应有 {path} 的绑定"));
    option
}

/// bwrap 选项部分里，某个只带一个路径的选项（如 `--tmpfs`）后面跟的路径，按出现顺序。
pub(super) fn paths_after(argv: &[String], option: &str) -> Vec<String> {
    let pairs = bwrap_part(argv).windows(2);
    pairs
        .filter(|pair| pair[0] == option)
        .map(|pair| pair[1].clone())
        .collect()
}

pub(super) fn pair_index(seq: &[String], a: &str, b: &str) -> Option<usize> {
    seq.windows(2).position(|w| w[0] == a && w[1] == b)
}

pub(super) fn has_pair(seq: &[String], a: &str, b: &str) -> bool {
    pair_index(seq, a, b).is_some()
}
