//! `--shm-dir`：把调用方给的目录绑到沙箱里的 `/dev/shm`，并让内层放行。
//! 这里只测命令行怎么拼；目录本身的检查在 shm_dir_tests.rs，真跑在 tests/run_e2e_shm.rs。

use super::test_support::*;
use super::*;

const WORK: [&str; 2] = ["--rw", "/tmp/work"];

fn with_shm(features: BwrapFeatures) -> Vec<String> {
    argv_with_features(&["--rw", "/tmp/work", "--shm-dir", SHM_DIR], features)
}

#[test]
fn full_command_line_with_shm_dir_is_exact() {
    let argv = argv_for(&[
        "--rx",
        "/usr",
        "--rw",
        "/tmp/work",
        "--shm-dir",
        SHM_DIR,
        "--net",
        "deny",
        "--cwd",
        "/tmp/work",
        "--",
        "/usr/bin/python3",
    ]);
    let expected = [
        "bwrap",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--unshare-net",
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
        "--bind",
        SHM_DIR,
        "/dev/shm",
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
        "--rw",
        "/dev/shm",
        "--net",
        "deny",
        "--",
        "/usr/bin/python3",
    ];
    assert_eq!(argv, expected);
}

#[test]
fn shm_dir_is_bound_writable_right_after_dev() {
    let argv = with_shm(BwrapFeatures::BASELINE);
    let part = bwrap_part(&argv);
    assert_eq!(shm_binds(&argv), [bind("--bind", SHM_DIR)]);

    // 要盖在 --dev 建出的 /dev/shm 上面，所以紧跟在 --dev /dev 后面；又在 --remount-ro 之前。
    let dev = pair_index(part, "--dev", "/dev").expect("--dev /dev");
    assert_eq!(part[dev + 2..dev + 5], ["--bind", SHM_DIR, SHM_PATH]);
    let n = part.len();
    assert_eq!(part[n - 4..], ["--remount-ro", "/", "--chdir", "/tmp/work"]);

    // 宿主上的那个目录不会原路出现在沙箱里（除非调用方另外用 --rw 给了它的上级）。
    assert!(binds(&argv).iter().all(|(_, path)| path != SHM_DIR));
    // 不用 tmpfs，也不用设大小的选项。
    for absent in ["--tmpfs", "--size"] {
        assert!(!part.iter().any(|a| a == absent), "不应使用 {absent}");
    }
}

#[test]
fn shm_dir_adds_one_bind_and_one_inner_rule_and_nothing_else() {
    let baseline = argv_with(&WORK);
    let argv = with_shm(BwrapFeatures::BASELINE);

    // 内层：固定规则之后、--net 之前多一条 --rw /dev/shm；只能读写，不给执行。
    let inner = after_separator(&argv);
    let last_fixed = pair_index(inner, "--ro", "/dev/urandom").expect("固定规则");
    let shm = pair_index(inner, "--rw", SHM_PATH).expect("应放行 /dev/shm");
    let net = pair_index(inner, "--net", "deny").expect("--net deny");
    assert!(last_fixed < shm && shm < net, "--rw /dev/shm 的位置不对");
    assert!(!has_pair(inner, "--rx", SHM_PATH));
    assert_eq!(inner.iter().filter(|a| *a == SHM_PATH).count(), 1);
    // 内层不认 --shm-dir，也不需要知道宿主上的路径。
    for absent in ["--shm-dir", SHM_DIR] {
        assert!(!inner.iter().any(|a| a == absent), "内层不应出现 {absent}");
    }

    // 去掉外层那一条绑定和内层那一条规则以后，和不给 --shm-dir 时一字不差。
    let mut without = argv.clone();
    let source = without.iter().position(|a| a == SHM_DIR);
    let at = source.expect("应有绑定的源") - 1;
    let removed: Vec<String> = without.drain(at..at + 3).collect();
    assert_eq!(removed, ["--bind", SHM_DIR, SHM_PATH]);
    let rule = without.iter().position(|a| a == SHM_PATH);
    let at = rule.expect("应有内层规则") - 1;
    let removed: Vec<String> = without.drain(at..at + 2).collect();
    assert_eq!(removed, ["--rw", SHM_PATH]);
    assert_eq!(without, baseline);

    // 终端设备照样不放行。
    for absent in ["/dev/pts", "/dev/tty"] {
        assert!(!argv.iter().any(|a| a == absent), "{absent} 不应放行");
    }
}

#[test]
fn without_shm_dir_nothing_touches_dev_shm() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let argv = argv_with_features(&WORK, features);
        assert!(shm_binds(&argv).is_empty());
        assert!(!argv.iter().any(|a| a == SHM_PATH), "/dev/shm 不应出现");
    }
}

#[test]
fn shm_dir_is_independent_of_bwrap_features() {
    // 各版本做法相同：有没有 --disable-userns，/dev/shm 这部分都一样。
    let old = with_shm(BwrapFeatures::BASELINE);
    let mut new = with_shm(WITH_DISABLE_USERNS);
    new.retain(|a| a != "--disable-userns");
    assert_eq!(new, old);
}

#[test]
fn shm_dir_may_sit_inside_a_writable_directory() {
    // 宿主的常见放法：每次调用一个临时目录，shm 是它的子目录。两处都可写，互不影响。
    let argv = argv_with(&["--rw", "/var/cache/app/call-1", "--shm-dir", SHM_DIR]);
    assert_eq!(shm_binds(&argv), [bind("--bind", SHM_DIR)]);
    assert!(binds(&argv).contains(&bind("--bind", "/var/cache/app/call-1")));
}

#[test]
fn shm_dir_never_weakens_the_invariants() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let argv = with_shm(features);
        let part = bwrap_part(&argv);
        assert!(!argv.iter().any(|a| a == "--cap-add"));
        assert!(has_pair(part, "--cap-drop", "ALL"));
        for required in ["--unshare-user", "--unshare-ipc", "--die-with-parent"] {
            assert!(part.iter().any(|a| a == required), "缺 {required}");
        }
        assert_eq!(after_separator(&argv)[1], "inner", "run 必须经过 inner");
        // /dev/shm 上只会是 --shm-dir 给的那个目录，只有一条。
        assert_eq!(shm_binds(&argv).len(), 1);
    }
}
