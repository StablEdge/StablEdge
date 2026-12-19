//! `--mask`：遮住落在可见目录里面的目录。这里只测命令行怎么拼（先后见 bwrap_cmd.rs 文件头）；
//! 钉上级的细则在 bwrap_cmd_mask_pin_tests.rs，写法校验在 run_args_mask_tests.rs，目录本身的
//! 检查在 mask_tests.rs，真跑在 tests/run_e2e_mask.rs。

use super::test_support::*;
use super::*;

const HOME: &str = "/home/u";
const CONFIG: &str = "/home/u/.config";
const APP_CONFIG: &str = "/home/u/.config/app";
const LOCAL: &str = "/home/u/.local";
const SHARE: &str = "/home/u/.local/share";
const APP_DATA: &str = "/home/u/.local/share/app";
/// 本次调用的临时目录：在被遮的应用数据目录里面，单独用 `--rw` 交进来。
const CALL_TEMP: &str = "/home/u/.local/share/app/sandbox-tmp/call-1";

/// 宿主的典型情形：工作区是主目录，应用的两处数据在里面，调用临时目录在其中一处里面。
const WORKSPACE: [&str; 4] = ["--rw", HOME, "--rw", CALL_TEMP];
const MASKS: [&str; 4] = ["--mask", APP_CONFIG, "--mask", APP_DATA];

const TMPFS: &str = "--tmpfs";
const REMOUNT_RO: &str = "--remount-ro";

fn home_argv(masks: &[&str], features: BwrapFeatures) -> Vec<String> {
    let mut extra = WORKSPACE.to_vec();
    extra.extend_from_slice(masks);
    argv_with_features(&extra, features)
}

fn masked() -> Vec<String> {
    home_argv(&MASKS, BwrapFeatures::BASELINE)
}

fn unmasked() -> Vec<String> {
    home_argv(&[], BwrapFeatures::BASELINE)
}

fn count(seq: &[String], item: &str) -> usize {
    seq.iter().filter(|a| *a == item).count()
}

fn option_index(argv: &[String], option: &str, path: &str) -> usize {
    let found = pair_index(bwrap_part(argv), option, path);
    found.unwrap_or_else(|| panic!("应有 {option} {path}"))
}

/// 某个路径的绑定（源和目标相同）在 bwrap 选项部分里的位置。
fn bind_index(argv: &[String], path: &str) -> usize {
    let found = bwrap_part(argv)
        .windows(3)
        .position(|w| w[0].ends_with("bind") && w[1] == path && w[2] == path);
    found.unwrap_or_else(|| panic!("应有 {path} 的绑定"))
}

/// 从命令行里去掉一段连续的参数（必须正好出现一次）。
fn remove(argv: &mut Vec<String>, piece: &[&str]) {
    let hits: Vec<usize> = argv
        .windows(piece.len())
        .enumerate()
        .filter(|(_, window)| window[..] == *piece)
        .map(|(at, _)| at)
        .collect();
    assert_eq!(hits.len(), 1, "{piece:?} 应正好出现一次");
    argv.drain(hits[0]..hits[0] + piece.len());
}

#[test]
fn full_command_line_with_masks_is_exact() {
    let argv = argv_for(&[
        "--rx",
        "/usr",
        "--rw",
        HOME,
        "--rw",
        CALL_TEMP,
        "--mask",
        APP_CONFIG,
        "--mask",
        APP_DATA,
        "--net",
        "deny",
        "--cwd",
        "/home/u/projects/a",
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
        "--ro-bind",
        "/usr",
        "/usr",
        "--bind",
        HOME,
        HOME,
        "--bind",
        CONFIG,
        CONFIG,
        "--bind",
        LOCAL,
        LOCAL,
        "--ro-bind",
        SELF,
        SELF,
        "--tmpfs",
        APP_CONFIG,
        "--bind",
        SHARE,
        SHARE,
        "--tmpfs",
        APP_DATA,
        "--bind",
        CALL_TEMP,
        CALL_TEMP,
        "--remount-ro",
        APP_CONFIG,
        "--remount-ro",
        APP_DATA,
        "--remount-ro",
        "/",
        "--chdir",
        "/home/u/projects/a",
        "--",
        SELF,
        "inner",
        "--rx",
        "/usr",
        "--rw",
        HOME,
        "--rw",
        CALL_TEMP,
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
        "deny",
        "--",
        "/usr/bin/python3",
    ];
    assert_eq!(argv, expected);
}

#[test]
fn without_mask_nothing_is_hidden_or_pinned() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let argv = home_argv(&[], features);
        assert_eq!(count(&argv, TMPFS), 0);
        // 只有根的那一次。
        assert_eq!(paths_after(&argv, REMOUNT_RO), ["/"]);
        let expected = [
            bind("--bind", HOME),
            bind("--ro-bind", SELF),
            bind("--bind", CALL_TEMP),
        ];
        assert_eq!(binds(&argv), expected);
    }
}

#[test]
fn masks_add_pins_tmpfs_and_remounts_and_nothing_else() {
    let baseline = unmasked();
    let argv = masked();

    // 多出来的绑定正好是三级上级，都是可写绑定：跟着包住它们的主目录走。
    let before = binds(&baseline);
    let mut added = binds(&argv);
    added.retain(|entry| !before.contains(entry));
    let pins = [
        bind("--bind", CONFIG),
        bind("--bind", LOCAL),
        bind("--bind", SHARE),
    ];
    assert_eq!(added, pins);
    assert_eq!(paths_after(&argv, TMPFS), [APP_CONFIG, APP_DATA]);
    assert_eq!(paths_after(&argv, REMOUNT_RO), [APP_CONFIG, APP_DATA, "/"]);

    // 去掉钉住、遮住、改只读这三样以后，和不遮时一字不差。
    let mut without = argv.clone();
    for path in [CONFIG, LOCAL, SHARE] {
        remove(&mut without, &["--bind", path, path]);
    }
    for path in [APP_CONFIG, APP_DATA] {
        remove(&mut without, &[TMPFS, path]);
        remove(&mut without, &[REMOUNT_RO, path]);
    }
    assert_eq!(without, baseline);
}

#[test]
fn inner_is_told_nothing_about_masks() {
    // 遮住全靠外层的挂载；内层的规则和不遮时一样，也不认 --mask。
    let argv = masked();
    assert_eq!(after_separator(&argv), after_separator(&unmasked()));
    assert_eq!(count(&argv, "--mask"), 0);
    let inner = after_separator(&argv);
    for path in [CONFIG, LOCAL, SHARE, APP_CONFIG, APP_DATA] {
        assert_eq!(count(inner, path), 0, "内层不应出现 {path}");
    }
}

#[test]
fn parents_are_pinned_first_then_masked_then_inner_paths_bound_back() {
    let argv = masked();
    // 上级先钉住（由浅到深），再遮：钉的那一下是把宿主的目录重新绑一遍，排在遮住之后
    // 就把刚遮的又露出来了。
    assert!(bind_index(&argv, HOME) < bind_index(&argv, CONFIG));
    assert!(bind_index(&argv, CONFIG) < option_index(&argv, TMPFS, APP_CONFIG));
    assert!(bind_index(&argv, HOME) < bind_index(&argv, LOCAL));
    assert!(bind_index(&argv, LOCAL) < bind_index(&argv, SHARE));
    assert!(bind_index(&argv, SHARE) < option_index(&argv, TMPFS, APP_DATA));
    // 被遮目录里面单独交进来的路径排在遮住之后，盖在内存文件系统上面。
    let call_temp = bind_index(&argv, CALL_TEMP);
    assert!(option_index(&argv, TMPFS, APP_DATA) < call_temp);

    // 改只读排在全部挂载之后：先各个被遮目录，最后是根。
    let part = bwrap_part(&argv);
    let tail = [
        REMOUNT_RO,
        APP_CONFIG,
        REMOUNT_RO,
        APP_DATA,
        REMOUNT_RO,
        "/",
        "--chdir",
        "/tmp/work",
    ];
    let tail_at = part.len() - tail.len();
    assert_eq!(part[tail_at..], tail);
    // 调用临时目录最深，是最后一处挂载，后面紧接着就是那一串改只读。
    assert_eq!(call_temp + 3, tail_at);
}

#[test]
fn masks_do_not_depend_on_net_policy_or_bwrap_features() {
    let deny = masked();

    let mut newer = home_argv(&MASKS, WITH_DISABLE_USERNS);
    assert_eq!(count(&newer, "--disable-userns"), 1);
    newer.retain(|a| a != "--disable-userns");
    assert_eq!(newer, deny);

    let mut items = WORKSPACE.to_vec();
    items.extend_from_slice(&MASKS);
    items.extend_from_slice(&["--net", "host", "--cwd", "/tmp/work"]);
    items.extend_from_slice(&["--", "/usr/bin/true"]);
    let host = argv_for(&items);
    assert_eq!(count(&host, "--unshare-net"), 0);
    assert_eq!(binds(&host), binds(&deny));
    for option in [TMPFS, REMOUNT_RO] {
        assert_eq!(paths_after(&host, option), paths_after(&deny, option));
    }
}

#[test]
fn masks_never_weaken_the_invariants() {
    for features in [BwrapFeatures::BASELINE, WITH_DISABLE_USERNS] {
        let argv = home_argv(&MASKS, features);
        let part = bwrap_part(&argv);
        assert!(!argv.iter().any(|a| a == "--cap-add"));
        assert!(has_pair(part, "--cap-drop", "ALL"));
        for required in ["--unshare-user", "--unshare-pid", "--die-with-parent"] {
            assert!(part.iter().any(|a| a == required), "缺 {required}");
        }
        assert_eq!(after_separator(&argv)[1], "inner", "run 必须经过 inner");
        // 每个被遮目录正好一个内存文件系统、正好改一次只读；根照旧最后改成只读。
        assert_eq!(count(part, TMPFS), 2);
        assert_eq!(count(part, REMOUNT_RO), 3);
        assert!(has_pair(part, REMOUNT_RO, "/"));
        // 0.6.1 没有的、或者用不着的选项一个都不用。
        for absent in ["--size", "--perms", "--overlay", "--chmod", "--dir"] {
            assert_eq!(count(part, absent), 0, "不应使用 {absent}");
        }
    }
}
