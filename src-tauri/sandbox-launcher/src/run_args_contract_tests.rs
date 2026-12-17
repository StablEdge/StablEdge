//! 命令行契约按代数钉住：每一代里宿主可能传的选项，这一版启动器都必须还认。
//!
//! 规矩是「启动器不删参数、不改已有参数的意思」（宿主那边
//! `src-tauri/src/security/sandbox/NOTES.md` 的「启动器契约代数」）：软件包升级之后、应用重启
//! 之前，是旧的宿主进程在调新启动器。删掉或改名一个选项，这里先红。加一代时在表里加行，
//! 并把 `LAUNCHER_PROTO` 提到那一代；表里的行只增不删。

use std::ffi::OsString;

use crate::args::{parse_common, Dialect};
use crate::probe::LAUNCHER_PROTO;

const NET: &str = "--net";
const NET_DENY: &str = "deny";
const SEPARATOR: &str = "--";
const PROGRAM: &str = "/usr/bin/true";

/// （哪一代加的，选项，一个合法的值）。第 0 代是还不报 `proto` 的启动器认的那些。
const CONTRACT_OPTIONS: [(u32, &str, &str); 12] = [
    (0, "--ro", "/etc"),
    (0, "--rx", "/usr"),
    (0, "--rw", "/var/work"),
    (0, NET, NET_DENY),
    (0, "--rlimit-as", "1073741824"),
    (0, "--rlimit-data", "536870912"),
    (0, "--rlimit-cpu", "30"),
    (0, "--rlimit-nproc", "64"),
    (0, "--cwd", "/var/work"),
    (0, "--env-pass", "LANG"),
    (1, "--shm-dir", "/var/work/shm"),
    // 这里只查「还认不认」；它的其余规则在 run_args_mask_tests.rs。
    (2, "--mask", "/var/work/cache"),
];

/// （哪一代加的，`--net` 的取值）。选项表里每个选项只列一次，给的是它最早的那个值；以后给已有
/// 选项加的新取值列在这里。同样只增不删。
const CONTRACT_NET_VALUES: [(u32, &str); 2] = [(0, NET_DENY), (2, "host")];

/// 只带这一个选项的 `run` 命令行（`--net` 每次都要有，所以补上）。
fn run_line(option: &str, value: &str) -> Vec<OsString> {
    let mut line = vec![option, value];
    if option != NET {
        line.extend([NET, NET_DENY]);
    }
    line.extend([SEPARATOR, PROGRAM]);
    line.into_iter().map(OsString::from).collect()
}

#[test]
fn every_option_of_every_generation_is_still_accepted() {
    for (generation, option, value) in CONTRACT_OPTIONS {
        if let Err(error) = parse_common(run_line(option, value), Dialect::Run) {
            panic!("第 {generation} 代的 {option} 不再被接受：{error:?}");
        }
    }
}

#[test]
fn table_has_no_generation_this_launcher_does_not_report() {
    // 表里出现比 LAUNCHER_PROTO 高的代数，说明加了选项却忘了提代数。
    for (generation, option, _) in CONTRACT_OPTIONS {
        assert!(
            generation <= LAUNCHER_PROTO,
            "{option} 记在第 {generation} 代，启动器报的是 {LAUNCHER_PROTO}"
        );
    }
}

#[test]
fn every_net_value_of_every_generation_is_still_accepted() {
    for (generation, value) in CONTRACT_NET_VALUES {
        // 两种方言都要认：宿主传给 `run`，`run` 再原样传给 `inner`。
        for dialect in [Dialect::Run, Dialect::Inner] {
            if let Err(error) = parse_common(run_line(NET, value), dialect) {
                panic!("第 {generation} 代的 --net {value} 不再被接受：{error:?}");
            }
        }
    }
}

#[test]
fn net_value_table_matches_the_reported_generation() {
    // 和选项表同理：表里出现比 LAUNCHER_PROTO 高的代数，说明加了取值却忘了提代数。
    for (generation, value) in CONTRACT_NET_VALUES {
        assert!(
            generation <= LAUNCHER_PROTO,
            "--net {value} 记在第 {generation} 代，启动器报的是 {LAUNCHER_PROTO}"
        );
    }
}

#[test]
fn table_lists_each_option_once() {
    for (index, (_, option, _)) in CONTRACT_OPTIONS.iter().enumerate() {
        let earlier = &CONTRACT_OPTIONS[..index];
        assert!(
            earlier.iter().all(|(_, other, _)| other != option),
            "{option} 在表里出现了两次"
        );
    }
}
