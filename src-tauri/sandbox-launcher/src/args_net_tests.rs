//! `--net` 的取值（契约第 2 代加了 `host`）。`--net deny` 的老用例和别的选项在 args_tests.rs。

use super::*;

const PROGRAM: &str = "/usr/bin/true";
/// 两个合法取值，以及各自应解析成什么。
const VALUES: [(&str, NetPolicy); 2] = [("deny", NetPolicy::Deny), ("host", NetPolicy::Host)];
/// 外层把 `--net <值>` 原样传给内层，所以两种方言都要测。
const DIALECTS: [Dialect; 2] = [Dialect::Inner, Dialect::Run];

/// 命令行：每个值一组 `--net <值>`，后面接 `-- <程序>`。
fn line(values: &[&str]) -> Vec<OsString> {
    let mut items = Vec::new();
    for value in values {
        items.push(OsString::from("--net"));
        items.push(OsString::from(*value));
    }
    items.push(OsString::from("--"));
    items.push(OsString::from(PROGRAM));
    items
}

fn parsed_net(values: &[&str], dialect: Dialect) -> NetPolicy {
    match parse_common(line(values), dialect) {
        Ok(parsed) => parsed.inner.net,
        Err(error) => panic!("--net {values:?} 应能解析：{error:?}"),
    }
}

fn assert_invalid(values: &[&str], dialect: Dialect) {
    match parse_common(line(values), dialect) {
        Err(SbxError::ArgsInvalid(_)) => {}
        Err(other) => panic!("期望 ArgsInvalid，实际 {other:?}，--net {values:?}"),
        Ok(_) => panic!("期望 ArgsInvalid，实际解析成功，--net {values:?}"),
    }
}

#[test]
fn both_values_parse_in_both_dialects() {
    for dialect in DIALECTS {
        for (value, policy) in VALUES {
            assert_eq!(parsed_net(&[value], dialect), policy, "--net {value}");
        }
    }
}

#[test]
fn value_text_round_trips() {
    for (value, policy) in VALUES {
        assert_eq!(policy.as_value(), value);
        assert_eq!(NetPolicy::from_value(OsStr::new(value)), Some(policy));
    }
}

#[test]
fn repeating_the_same_value_is_accepted() {
    for dialect in DIALECTS {
        for (value, policy) in VALUES {
            assert_eq!(parsed_net(&[value, value], dialect), policy);
            assert_eq!(parsed_net(&[value, value, value], dialect), policy);
        }
    }
}

#[test]
fn conflicting_values_are_rejected_in_either_order() {
    // 不取第一个也不取最后一个：猜错的一边是放开网络。
    for dialect in DIALECTS {
        assert_invalid(&["deny", "host"], dialect);
        assert_invalid(&["host", "deny"], dialect);
        assert_invalid(&["host", "host", "deny"], dialect);
        assert_invalid(&["deny", "deny", "host"], dialect);
    }
}

#[test]
fn near_misses_of_host_are_rejected() {
    for value in [
        "HOST",
        "Host",
        "host ",
        " host",
        "host\n",
        "hosts",
        "hos",
        "allow",
        "none",
        "all",
        "deny,host",
        "host,deny",
        "deny host",
    ] {
        for dialect in DIALECTS {
            assert_invalid(&[value], dialect);
        }
        let policy = NetPolicy::from_value(OsStr::new(value));
        assert_eq!(policy, None, "{value:?}");
    }
}

#[test]
fn net_is_still_required() {
    // 加了 host 以后仍然没有默认值。
    for dialect in DIALECTS {
        assert_invalid(&[], dialect);
    }
}

#[test]
fn a_bad_value_after_a_good_one_is_rejected() {
    for dialect in DIALECTS {
        assert_invalid(&["deny", "bogus"], dialect);
        assert_invalid(&["host", ""], dialect);
        assert_invalid(&["host", "HOST"], dialect);
    }
}
