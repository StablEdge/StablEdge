//! `--mask`：为被遮目录钉住哪几级上级、用哪种绑定（规则见 bwrap_cmd.rs 的 `collect_pins`）。
//! 整条命令行和先后顺序在 bwrap_cmd_mask_tests.rs。

use super::test_support::*;

const HOME: &str = "/home/u";
const CONFIG: &str = "/home/u/.config";

const TMPFS: &str = "--tmpfs";
const REMOUNT_RO: &str = "--remount-ro";

#[test]
fn pins_take_the_kind_of_the_deepest_bind_around_them() {
    const DATA: &str = "/srv/data";
    const PARENT: &str = "/srv/data/a";
    const MASK: [&str; 2] = ["--mask", "/srv/data/a/b"];

    // 只读的目录里遮一处：上级钉成只读，不会因为钉住变成可写。--rx 同理。
    for option in ["--ro", "--rx"] {
        let argv = argv_with(&[option, DATA, MASK[0], MASK[1]]);
        assert_eq!(bind_option(&argv, PARENT), "--ro-bind");
    }
    // 可写的目录里有一条只读的：那条只读的原样不动，它里面的上级跟它走。
    let argv = argv_with(&["--rw", "/srv", "--ro", DATA, MASK[0], MASK[1]]);
    assert_eq!(bind_option(&argv, DATA), "--ro-bind");
    assert_eq!(bind_option(&argv, PARENT), "--ro-bind");
    // 反过来，只读的目录里有一条可写的。
    let argv = argv_with(&["--ro", "/srv", "--rw", DATA, MASK[0], MASK[1]]);
    assert_eq!(bind_option(&argv, DATA), "--bind");
    assert_eq!(bind_option(&argv, PARENT), "--bind");
    // 被遮目录不在那条更深的绑定里面时，看的是包住它的那一条。
    let extra = ["--rw", "/srv", "--ro", DATA, "--mask", "/srv/x/y"];
    assert_eq!(bind_option(&argv_with(&extra), "/srv/x"), "--bind");
}

#[test]
fn only_parents_inside_a_bind_are_pinned() {
    // 上级就是那条绑定本身：已经是挂载点，不再钉。/home 和 / 不在任何绑定里面，也不钉。
    let argv = argv_with(&["--rw", HOME, "--mask", "/home/u/x"]);
    let expected = [bind("--bind", HOME), bind("--ro-bind", SELF)];
    assert_eq!(binds(&argv), expected);
    assert_eq!(paths_after(&argv, TMPFS), ["/home/u/x"]);

    let argv = argv_with(&["--rw", HOME, "--mask", "/home/u/x/y"]);
    let expected = [
        bind("--bind", HOME),
        bind("--bind", "/home/u/x"),
        bind("--ro-bind", SELF),
    ];
    assert_eq!(binds(&argv), expected);
}

#[test]
fn a_parent_shared_by_two_masks_is_pinned_once() {
    const A: &str = "/home/u/.config/a";
    const B: &str = "/home/u/.config/b";
    let argv = argv_with(&["--rw", HOME, "--mask", B, "--mask", A]);
    // bind_option 里已经断言只绑了一次。
    assert_eq!(bind_option(&argv, CONFIG), "--bind");
    // 遮和改只读都按路径排，不看命令行上谁先谁后。
    assert_eq!(paths_after(&argv, TMPFS), [A, B]);
    assert_eq!(paths_after(&argv, REMOUNT_RO), [A, B, "/"]);
}

#[test]
fn a_pin_never_changes_a_bind_the_caller_gave() {
    // 上级自己就是调用方给的绑定时，方式照调用方的，哪怕包住它的那条是另一种。
    let extra = ["--rw", "/srv", "--ro", "/srv/a", "--ro", "/srv/a/b"];
    let mut with_mask = extra.to_vec();
    with_mask.extend_from_slice(&["--mask", "/srv/a/b/c/d"]);
    let argv = argv_with(&with_mask);

    // 多出来的只有 /srv/a/b/c 这一级（最深，排在最后），跟着包住它的最深那条（只读）走；
    // /srv/a 落在可写的 /srv 里面，但它是调用方给的只读绑定，没有被钉成可写。
    let mut expected = binds(&argv_with(&extra));
    expected.push(bind("--ro-bind", "/srv/a/b/c"));
    assert_eq!(binds(&argv), expected);
    assert_eq!(bind_option(&argv, "/srv/a"), "--ro-bind");
}

#[test]
fn a_mask_on_the_launcher_path_wins_over_the_launcher_bind() {
    // 调用方不会这样给（那是个文件，目录检查过不去）。拼接这一层的取舍是：宁可跑不起来，
    // 不能该遮的没遮。
    let argv = argv_with(&["--ro", "/opt/stabledge", "--mask", SELF]);
    assert_eq!(paths_after(&argv, TMPFS), [SELF]);
    assert!(binds(&argv).iter().all(|(_, path)| path != SELF));
}
