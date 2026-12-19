//! `probe` 子命令的集成测试。
//!
//! 前两个用例用 cargo 编出的二进制直接跑。这份二进制在 Ubuntu 24.04 上没有被放行创建
//! user namespace，在别的系统上又可能是可用的，所以只核对报告的格式和前后是否一致，
//! 不要求结论是哪一种。
//!
//! 第三个用例要求结论是「可用」，需要已放行的启动器，默认忽略，运行方式同 run_e2e.rs：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test probe -- --ignored
//! ```

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::process::{Command, Output};

use support::e2e::*;
use support::*;

/// 报告里的键，顺序就是输出顺序（契约见 src/probe.rs 文件头）。
const KEYS: [&str; 16] = [
    "probe_version",
    "launcher_version",
    "proto",
    "usable",
    "reason",
    "landlock_abi",
    "bwrap_state",
    "bwrap_path",
    "bwrap_version",
    "bwrap_setuid",
    "apparmor_restrict_userns",
    "apparmor_label",
    "max_user_namespaces",
    "unprivileged_userns_clone",
    "selftest",
    "detail",
];

/// 解析后的报告：按输出顺序保存的 (键, 值)。
struct Report(Vec<(String, String)>);

impl Report {
    fn parse(out: &Output) -> Self {
        let text = stdout_text(out);
        let items = text
            .lines()
            .map(|line| {
                let (key, value) = line
                    .split_once('=')
                    .unwrap_or_else(|| panic!("报告的每一行都应是 键=值：{line:?}"));
                (key.to_string(), value.to_string())
            })
            .collect();
        Report(items)
    }

    fn keys(&self) -> Vec<&str> {
        self.0.iter().map(|(key, _)| key.as_str()).collect()
    }

    fn get(&self, key: &str) -> &str {
        self.0
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
            .unwrap_or_else(|| panic!("报告里没有 {key}"))
    }
}

#[test]
fn probe_takes_no_arguments() {
    let out = run_raw(&["probe", "--json"]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
    assert_eq!(stdout_text(&out), "", "参数错误时不应输出报告");
}

#[test]
fn report_is_complete_and_consistent() {
    let out = run_raw(&["probe"]);
    let code = out.status.code();
    assert!(
        code == Some(0) || code == Some(1),
        "probe 出了报告就只该以 0 或 1 退出，实际 {:?}，stderr: {}",
        out.status,
        stderr_text(&out)
    );
    assert_eq!(stderr_text(&out), "", "出报告时 stderr 应为空");

    let report = Report::parse(&out);
    assert_eq!(report.keys(), KEYS);
    assert_eq!(report.get("probe_version"), "1");
    assert_eq!(report.get("launcher_version"), env!("CARGO_PKG_VERSION"));
    // 契约代数（src/probe.rs 的 LAUNCHER_PROTO）。加了宿主会依赖的参数就要加一，这里跟着改。
    assert_eq!(report.get("proto"), "2");

    // 结论三处说法一致：退出码、usable、reason。
    let usable = report.get("usable") == "yes";
    let reason = report.get("reason");
    let selftest = report.get("selftest");
    assert_eq!(usable, code == Some(0), "usable 和退出码不一致");
    assert_eq!(usable, reason == "OK", "usable 和 reason 不一致");
    assert_eq!(usable, selftest == "ok", "只有自检通过才算可用");
    assert_eq!(usable, report.get("detail").is_empty(), "不可用时才有说明");

    // 集成测试本来就要求内核支持 Landlock（见 inner_state.rs）。
    let abi: u32 = report
        .get("landlock_abi")
        .parse()
        .expect("landlock_abi 应是数字");
    assert!(abi >= 1, "Landlock 代数应不小于 1，实际 {abi}");

    match report.get("bwrap_state") {
        "ok" => {
            assert_eq!(report.get("bwrap_path"), BWRAP);
            assert!(!report.get("bwrap_version").is_empty(), "应取到版本号");
            assert_ne!(selftest, "skipped", "Landlock 和 bwrap 都在就应自检");
        }
        "missing" => {
            assert_eq!(reason, "SBX_BWRAP_NOT_FOUND");
            assert_eq!(report.get("bwrap_path"), "");
            assert_eq!(selftest, "skipped");
        }
        "untrusted" => {
            assert_eq!(reason, "SBX_BWRAP_UNTRUSTED");
            assert_eq!(selftest, "skipped");
        }
        other => panic!("bwrap_state 的值不在契约里：{other}"),
    }

    // Ubuntu 23.10 起的情形：AppArmor 限制开着，这份二进制没有被放行。
    if report.get("apparmor_restrict_userns") == "1" {
        let label = report.get("apparmor_label");
        assert_ne!(label, "absent", "AppArmor 开着就应读得到标签");
        let disabled_by_sysctl = report.get("max_user_namespaces") == "0"
            || report.get("unprivileged_userns_clone") == "0";
        if selftest == "failed" && label == "unconfined" && !disabled_by_sysctl {
            assert_eq!(reason, "SBX_USERNS_APPARMOR");
        }
    }
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn allowed_launcher_reports_usable() {
    require(BWRAP);
    let out = Command::new(e2e_bin())
        .arg("probe")
        .output()
        .expect("启动被测 stabledge-sandbox 失败");
    assert_success(&out, "已放行的启动器 probe");
    assert_eq!(stderr_text(&out), "", "出报告时 stderr 应为空");

    let report = Report::parse(&out);
    assert_eq!(report.keys(), KEYS);
    let expected = [
        ("usable", "yes"),
        ("reason", "OK"),
        ("bwrap_state", "ok"),
        ("bwrap_path", BWRAP),
        ("selftest", "ok"),
        ("detail", ""),
    ];
    for (key, value) in expected {
        assert_eq!(report.get(key), value, "键 {key}");
    }
    // AppArmor 限制开着还能用，说明启动器带着被单独放行的标签，而不是 unconfined。
    if report.get("apparmor_restrict_userns") == "1" {
        let label = report.get("apparmor_label");
        assert_ne!(label, "absent");
        assert_ne!(label, "unconfined");
    }
}
