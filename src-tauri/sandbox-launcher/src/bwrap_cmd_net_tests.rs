//! `--net host`（不隔离网络）下的 bwrap 命令行。`--net deny` 的情形在 bwrap_cmd_tests.rs。
//!
//! 要钉住的只有一件事：和断网相比，少的只是 `--unshare-net`，改的只是传给内层的那个值，
//! 别的一个字不变。

use super::test_support::*;
use super::*;

/// 外层按网络策略才加的那一个 bwrap 选项。
const UNSHARE_NET: &str = "--unshare-net";

/// 同一组规则，只换 `--net` 的值。
fn argv_for_net(net: &str, features: BwrapFeatures) -> Vec<String> {
    argv_for_features(
        &[
            "--ro",
            "/etc",
            "--rx",
            "/usr",
            "--rw",
            "/tmp/work",
            "--net",
            net,
            "--cwd",
            "/tmp/work",
            "--rlimit-as",
            "1073741824",
            "--",
            "/usr/bin/python3",
            "-c",
            "print(1)",
        ],
        features,
    )
}

fn count(seq: &[String], item: &str) -> usize {
    seq.iter().filter(|a| *a == item).count()
}

#[test]
fn full_command_line_with_host_net_is_exact() {
    let argv = argv_for_net("host", BwrapFeatures::BASELINE);
    let expected = [
        "bwrap",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--hostname",
        "stabledge-sandbox",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--ro-bind",
        "/etc",
        "/etc",
        "--ro-bind",
        "/usr",
        "/usr",
        "--bind",
        "/tmp/work",
        "/tmp/work",
        "--ro-bind",
        SELF,
        SELF,
        "--remount-ro",
        "/",
        "--chdir",
        "/tmp/work",
        "--",
        SELF,
        "inner",
        "--ro",
        "/etc",
        "--rx",
        "/usr",
        "--rw",
        "/tmp/work",
        "--ro",
        "/proc",
        "--rw",
        "/dev/null",
        "--rw",
        "/dev/zero",
        "--rw",
        "/dev/full",
        "--ro",
        "/dev/random",
        "--ro",
        "/dev/urandom",
        "--net",
        "host",
        "--rlimit-as",
        "1073741824",
        "--",
        "/usr/bin/python3",
        "-c",
        "print(1)",
    ];
    assert_eq!(argv, expected);
}

#[test]
fn host_differs_from_deny_only_in_unshare_net_and_the_inner_value() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let deny = argv_for_net("deny", features);
        let host = argv_for_net("host", features);

        // 断网的命令行去掉 --unshare-net、把内层的 deny 换成 host，就该和不隔离网络的一字不差。
        assert_eq!(count(&deny, UNSHARE_NET), 1);
        let net_at = pair_index(&deny, "--net", "deny").expect("应有 --net");
        let mut rewritten = deny.clone();
        rewritten[net_at + 1] = "host".to_string();
        rewritten.retain(|a| a != UNSHARE_NET);
        assert_eq!(rewritten, host);
    }
}

#[test]
fn host_net_has_no_network_namespace_and_tells_inner_once() {
    let argv = argv_for_net("host", BwrapFeatures::BASELINE);
    assert_eq!(count(&argv, UNSHARE_NET), 0);
    // bwrap 另有一个连网络一起全隔离的写法，也不能出现。
    assert_eq!(count(&argv, "--unshare-all"), 0);
    // 内层只收到一次 --net，值是 host；bwrap 自己的选项部分里没有 --net。
    assert_eq!(count(bwrap_part(&argv), "--net"), 0);
    let inner = after_separator(&argv);
    assert_eq!(count(inner, "--net"), 1);
    assert!(has_pair(inner, "--net", "host"));
    assert!(!has_pair(inner, "--net", "deny"));
}

#[test]
fn host_net_keeps_every_other_isolation_option() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let argv = argv_for_net("host", features);
        let part = bwrap_part(&argv);
        for required in [
            "--unshare-user",
            "--unshare-pid",
            "--unshare-ipc",
            "--unshare-uts",
            "--unshare-cgroup-try",
            "--die-with-parent",
            "--new-session",
        ] {
            assert_eq!(count(part, required), 1, "缺 {required}");
        }
        assert!(has_pair(part, "--cap-drop", "ALL"));
        assert!(has_pair(part, "--hostname", SANDBOX_HOSTNAME));
        assert!(has_pair(part, "--remount-ro", "/"));
        assert!(
            !argv.iter().any(|a| a == "--cap-add"),
            "永远不能出现 --cap-add"
        );
        assert!(
            !argv.iter().any(|a| a == "--share-net"),
            "不用 --share-net：不加 --unshare-net 就已经是共用网络"
        );
        assert_eq!(after_separator(&argv)[1], "inner", "run 必须经过 inner");
        assert_eq!(
            count(part, "--disable-userns"),
            usize::from(features.disable_userns),
            "--disable-userns 只看 bwrap 的版本，不看网络策略"
        );
    }
}

#[test]
fn host_net_binds_exactly_what_deny_binds() {
    // 不隔离网络不多绑任何东西：要不要把域名解析的配置文件绑进来由宿主点名，启动器不自作主张。
    let deny = argv_for_net("deny", BwrapFeatures::BASELINE);
    let host = argv_for_net("host", BwrapFeatures::BASELINE);
    assert_eq!(binds(&host), binds(&deny));
    assert_eq!(shm_binds(&host), shm_binds(&deny));
}
