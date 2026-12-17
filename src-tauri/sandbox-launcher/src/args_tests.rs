use super::*;

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn parse(items: &[&str]) -> Result<InnerArgs, SbxError> {
    parse_inner(os(items))
}

/// 全部资源上限选项，共用同一套数字校验。
const RLIMIT_OPTIONS: [&str; 4] = [
    "--rlimit-as",
    "--rlimit-data",
    "--rlimit-cpu",
    "--rlimit-nproc",
];

fn assert_invalid(items: &[&str]) {
    match parse(items) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}，参数 {items:?}"),
    }
}

/// 不认识的选项：单独的错误类型，说明里只有选项名。
fn assert_unknown(items: &[&str], option: &str) {
    match parse(items) {
        Err(SbxError::ArgUnknown(name)) => assert_eq!(name, option, "参数 {items:?}"),
        other => panic!("期望 ArgUnknown，实际 {other:?}，参数 {items:?}"),
    }
}

#[test]
fn parses_full_command_line() {
    let parsed = parse(&[
        "--ro",
        "/etc",
        "--rx",
        "/usr",
        "--rx",
        "/lib",
        "--rw",
        "/tmp/x",
        "--net",
        "deny",
        "--rlimit-as",
        "1073741824",
        "--rlimit-data",
        "536870912",
        "--rlimit-cpu",
        "30",
        "--rlimit-nproc",
        "64",
        "--",
        "/usr/bin/python3",
        "-c",
        "print(1)",
    ])
    .expect("应能解析");
    assert_eq!(parsed.ro, vec![PathBuf::from("/etc")]);
    assert_eq!(
        parsed.rx,
        vec![PathBuf::from("/usr"), PathBuf::from("/lib")]
    );
    assert_eq!(parsed.rw, vec![PathBuf::from("/tmp/x")]);
    assert_eq!(parsed.net, NetPolicy::Deny);
    assert_eq!(parsed.rlimit_as, Some(1_073_741_824));
    assert_eq!(parsed.rlimit_data, Some(536_870_912));
    assert_eq!(parsed.rlimit_cpu, Some(30));
    assert_eq!(parsed.rlimit_nproc, Some(64));
    assert_eq!(parsed.program, PathBuf::from("/usr/bin/python3"));
    assert_eq!(parsed.program_args, os(&["-c", "print(1)"]));
}

#[test]
fn minimal_command_line_has_no_rlimits() {
    let parsed = parse(&["--net", "deny", "--", "/usr/bin/true"]).expect("应能解析");
    assert!(parsed.ro.is_empty() && parsed.rx.is_empty() && parsed.rw.is_empty());
    assert_eq!(parsed.rlimit_as, None);
    assert_eq!(parsed.rlimit_data, None);
    assert_eq!(parsed.rlimit_cpu, None);
    assert_eq!(parsed.rlimit_nproc, None);
    assert!(parsed.program_args.is_empty());
}

#[test]
fn arguments_after_separator_are_passed_verbatim() {
    // `--` 之后哪怕长得像选项也原样交给目标程序。
    let parsed = parse(&["--net", "deny", "--", "/bin/echo", "--ro", "--", "x"]).expect("应能解析");
    assert_eq!(parsed.program, PathBuf::from("/bin/echo"));
    assert_eq!(parsed.program_args, os(&["--ro", "--", "x"]));
}

#[test]
fn repeated_net_deny_is_accepted() {
    let parsed =
        parse(&["--net", "deny", "--net", "deny", "--", "/usr/bin/true"]).expect("应能解析");
    assert_eq!(parsed.net, NetPolicy::Deny);
}

#[test]
fn rejects_missing_net() {
    assert_invalid(&["--ro", "/etc", "--", "/usr/bin/true"]);
}

#[test]
fn rejects_unsupported_net_value() {
    assert_invalid(&["--net", "allow", "--", "/usr/bin/true"]);
    assert_invalid(&["--net", "DENY", "--", "/usr/bin/true"]);
    assert_invalid(&["--net", "", "--", "/usr/bin/true"]);
}

#[test]
fn rejects_missing_separator() {
    assert_invalid(&["--net", "deny", "/usr/bin/true"]);
    assert_invalid(&["--net", "deny"]);
    assert_invalid(&[]);
}

#[test]
fn rejects_missing_program() {
    assert_invalid(&["--net", "deny", "--"]);
}

#[test]
fn rejects_relative_program() {
    assert_invalid(&["--net", "deny", "--", "python3"]);
    assert_invalid(&["--net", "deny", "--", "./a.out"]);
}

#[test]
fn rejects_relative_or_empty_rule_paths() {
    for option in ["--ro", "--rx", "--rw"] {
        assert_invalid(&[option, "etc", "--net", "deny", "--", "/usr/bin/true"]);
        assert_invalid(&[option, "", "--net", "deny", "--", "/usr/bin/true"]);
    }
}

#[test]
fn rejects_missing_option_values() {
    for option in [
        "--ro",
        "--rx",
        "--rw",
        "--net",
        "--rlimit-as",
        "--rlimit-data",
        "--rlimit-cpu",
        "--rlimit-nproc",
    ] {
        assert_invalid(&["--net", "deny", option]);
    }
}

#[test]
fn option_value_is_never_mistaken_for_separator() {
    // `--ro --` 里的 `--` 是 --ro 的值（相对路径），不是分隔符。
    assert_invalid(&["--net", "deny", "--ro", "--", "/usr/bin/true"]);
}

#[test]
fn rejects_unknown_options() {
    let tail = ["--net", "deny", "--", "/usr/bin/true"];
    for option in ["--bogus", "--future-flag-2", "--x", "---"] {
        let mut items = vec![option];
        items.extend(tail);
        assert_unknown(&items, option);
        // 排在认识的选项后面也一样。
        assert_unknown(&["--net", "deny", option, "--", "/usr/bin/true"], option);
    }
}

#[test]
fn unrecognized_arguments_that_are_not_option_names_stay_args_errors() {
    // 这些写法可能带着路径或任意文字，不当成选项名报出去。
    for argument in [
        "--ro=/etc",
        "-r",
        "/usr/bin/true",
        "--Bogus",
        "--bo gus",
        "--bogus\n",
        "--选项",
        "bogus",
        "",
    ] {
        assert_invalid(&[argument, "--net", "deny", "--", "/usr/bin/true"]);
    }
}

#[test]
fn unknown_option_is_reported_before_later_errors() {
    // 解析到不认识的选项就停：后面缺 `--net`、缺程序都不再报。
    assert_unknown(&["--bogus"], "--bogus");
}

#[test]
fn rejects_bad_rlimit_numbers() {
    for option in RLIMIT_OPTIONS {
        for value in [
            "",
            "0",
            "-1",
            "+5",
            "1.5",
            "10k",
            "abc",
            "99999999999999999999999",
        ] {
            assert_invalid(&[option, value, "--net", "deny", "--", "/usr/bin/true"]);
        }
    }
}

#[test]
fn rejects_cpu_limit_without_room_for_hard_limit() {
    let max = u64::MAX.to_string();
    assert_invalid(&["--rlimit-cpu", &max, "--net", "deny", "--", "/usr/bin/true"]);
}

#[test]
fn rejects_duplicate_rlimits() {
    for option in RLIMIT_OPTIONS {
        assert_invalid(&[
            option,
            "10",
            option,
            "10",
            "--net",
            "deny",
            "--",
            "/usr/bin/true",
        ]);
    }
}

#[test]
fn inner_does_not_accept_cwd() {
    // --cwd 只属于 run；inner 的工作目录由外层 bwrap 的 --chdir 决定。
    let items = ["--cwd", "/tmp", "--net", "deny", "--", "/usr/bin/true"];
    assert_unknown(&items, "--cwd");
}

#[test]
fn inner_does_not_accept_env_pass() {
    // --env-pass 只属于 run：环境由外层定好，内层不再挑选。
    let items = ["--env-pass", "HOME", "--net", "deny", "--", "/usr/bin/true"];
    assert_unknown(&items, "--env-pass");
}

#[test]
fn inner_does_not_accept_shm_dir() {
    // --shm-dir 只属于 run：目录由外层绑到 /dev/shm，内层收到的是一条普通的 --rw /dev/shm。
    let items = [
        "--shm-dir",
        "/var/x",
        "--net",
        "deny",
        "--",
        "/usr/bin/true",
    ];
    assert_unknown(&items, "--shm-dir");
}

#[test]
fn run_dialect_collects_env_pass_in_order() {
    let parsed = parse_common(
        os(&[
            "--env-pass",
            "LANG",
            "--net",
            "deny",
            "--env-pass",
            "HOME",
            "--",
            "/usr/bin/true",
        ]),
        Dialect::Run,
    )
    .unwrap_or_else(|e| panic!("应能解析：{e}"));
    assert_eq!(parsed.env_pass, os(&["LANG", "HOME"]));
}

#[test]
fn rejects_env_pass_without_value() {
    match parse_common(os(&["--net", "deny", "--env-pass"]), Dialect::Run) {
        Err(SbxError::ArgsInvalid(_)) => {}
        Err(other) => panic!("期望 ArgsInvalid，实际 {other:?}"),
        Ok(_) => panic!("缺值应报错"),
    }
}

#[test]
fn rejects_rw_and_rx_nested_either_way() {
    // 两个方向都让嵌套的那一处既可写又可执行，见 check_rw_rx_disjoint 的说明。
    for (rx, rw) in [
        // rw 等于 rx 或在 rx 之下
        ("/opt/tool", "/opt/tool"),
        ("/opt/tool", "/opt/tool/out"),
        ("/opt/tool", "/opt/tool/a/b"),
        ("/opt/tool/", "/opt/tool/out"),
        // rx 在 rw 之下
        ("/opt/tool/bin", "/opt/tool"),
        ("/opt/tool/a/b", "/opt/tool"),
        ("/opt/tool/bin", "/opt/tool/"),
    ] {
        // 选项的先后不影响判断。
        for order in [["--rx", rx, "--rw", rw], ["--rw", rw, "--rx", rx]] {
            let mut args = order.to_vec();
            args.extend(["--net", "deny", "--", "/usr/bin/true"]);
            assert_invalid(&args);
        }
    }
}

#[test]
fn rw_beside_rx_is_accepted() {
    // 按分量比较：/opt/toolbox 不在 /opt/tool 下面，反过来也不在。
    for (rx, rw) in [("/opt/tool", "/opt/toolbox"), ("/opt/toolbox", "/opt/tool")] {
        let parsed = parse(&[
            "--rx",
            rx,
            "--rw",
            rw,
            "--net",
            "deny",
            "--",
            "/usr/bin/true",
        ])
        .expect("应能解析");
        assert_eq!(parsed.rw, vec![PathBuf::from(rw)]);
    }
}

#[test]
fn ro_and_rw_on_same_path_are_accepted() {
    // 取并集，不报错。
    let parsed = parse(&[
        "--ro",
        "/data",
        "--rw",
        "/data",
        "--net",
        "deny",
        "--",
        "/usr/bin/true",
    ])
    .expect("应能解析");
    assert_eq!(parsed.ro, parsed.rw);
}

#[test]
fn inner_keeps_dot_components_and_proc_paths() {
    // run 才有的路径校验不能影响 inner：inner 收到的是 run 传进来的规则，
    // 其中就有 /proc、/dev/null。
    let parsed = parse(&[
        "--ro",
        "/proc",
        "--rw",
        "/dev/null",
        "--ro",
        "/usr/./lib",
        "--net",
        "deny",
        "--",
        "/usr/bin/true",
    ])
    .expect("应能解析");
    assert_eq!(
        parsed.ro,
        vec![PathBuf::from("/proc"), PathBuf::from("/usr/./lib")]
    );
    assert_eq!(parsed.rw, vec![PathBuf::from("/dev/null")]);
}

#[test]
fn error_code_and_exit_code_for_args() {
    let err = parse(&["--net", "allow"]).expect_err("应报错");
    assert_eq!(err.code(), "SBX_ARGS_INVALID");
    assert_eq!(err.exit_code(), 125);
}

#[test]
fn error_code_exit_code_and_message_for_unknown_option() {
    let err = parse(&["--bogus"]).expect_err("应报错");
    assert_eq!(err.code(), "SBX_ARG_UNKNOWN");
    // 退出码不另开：别的值都可能是目标程序自己的退出码。
    assert_eq!(err.exit_code(), 125);
    // 说明只有选项名，宿主按这个写法校验后记进日志。
    assert_eq!(err.message(), "--bogus");
    assert_eq!(err.to_string(), "SBX_ARG_UNKNOWN: --bogus");
}
