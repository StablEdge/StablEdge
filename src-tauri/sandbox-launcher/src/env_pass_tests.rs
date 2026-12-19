use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStringExt;

use super::*;

fn os(text: &str) -> OsString {
    OsString::from(text)
}

/// 用一张表模拟环境，免得测试读写真实的进程环境（并行测试会互相干扰）。
fn fake_env(pairs: &[(&str, &str)]) -> BTreeMap<OsString, OsString> {
    pairs.iter().map(|(k, v)| (os(k), os(v))).collect()
}

fn resolve_in(
    env: &BTreeMap<OsString, OsString>,
    names: &[OsString],
) -> Result<Vec<(OsString, OsString)>, SbxError> {
    resolve(names, |name: &OsStr| env.get(name).cloned())
}

fn assert_invalid(result: Result<Vec<(OsString, OsString)>, SbxError>, needle: &str) {
    match result {
        Err(SbxError::ArgsInvalid(msg)) => {
            assert!(msg.contains(needle), "说明里应有「{needle}」：{msg}")
        }
        other => panic!("应报 ArgsInvalid，实际 {other:?}"),
    }
}

#[test]
fn empty_list_gives_empty_environment() {
    let env = fake_env(&[("HOME", "/home/u")]);
    assert_eq!(resolve_in(&env, &[]).expect("ok"), Vec::new());
}

#[test]
fn named_variables_keep_command_line_order() {
    let env = fake_env(&[("B", "2"), ("A", "1"), ("C", "3")]);
    let got = resolve_in(&env, &[os("C"), os("A")]).expect("ok");
    assert_eq!(got, vec![(os("C"), os("3")), (os("A"), os("1"))]);
}

#[test]
fn non_utf8_value_is_passed_verbatim() {
    let raw = vec![0xff, b'x', 0xfe];
    let mut env = BTreeMap::new();
    env.insert(os("BIN"), OsString::from_vec(raw.clone()));
    let got = resolve_in(&env, &[os("BIN")]).expect("ok");
    assert_eq!(got, vec![(os("BIN"), OsString::from_vec(raw))]);
}

#[test]
fn loader_variables_are_rejected() {
    let env = fake_env(&[("LD_PRELOAD", "/x.so"), ("LD_LIBRARY_PATH", "/x")]);
    assert_invalid(resolve_in(&env, &[os("LD_PRELOAD")]), LOADER_VAR_PREFIX);
    assert_invalid(
        resolve_in(&env, &[os("LD_LIBRARY_PATH")]),
        LOADER_VAR_PREFIX,
    );
    // 只看前缀，没设置的 LD_ 变量也按名字拒绝，而不是报「没有设置」。
    assert_invalid(resolve_in(&env, &[os("LD_AUDIT")]), LOADER_VAR_PREFIX);
}

#[test]
fn prefix_check_is_case_sensitive_and_exact() {
    // 环境变量名区分大小写，动态链接器只认大写的 LD_。
    let env = fake_env(&[("ld_x", "1"), ("OLD_X", "2")]);
    assert!(resolve_in(&env, &[os("ld_x"), os("OLD_X")]).is_ok());
}

#[test]
fn glibc_tunables_is_rejected() {
    let env = fake_env(&[(GLIBC_TUNABLES, "glibc.malloc.check=3")]);
    assert_invalid(resolve_in(&env, &[os(GLIBC_TUNABLES)]), GLIBC_TUNABLES);
}

#[test]
fn every_glibc_unsecure_name_is_rejected() {
    // 都没设置：按名字拒绝，而不是报「没有设置」。
    let env = fake_env(&[]);
    for name in GLIBC_UNSECURE_NAMES {
        assert_invalid(resolve_in(&env, &[os(name)]), name);
    }
}

#[test]
fn glibc_unsecure_list_is_sorted_and_has_no_loader_names() {
    // 严格递增同时保证没有重复项。LD_ 开头的归前缀管，不该出现在表里。
    for pair in GLIBC_UNSECURE_NAMES.windows(2) {
        assert!(pair[0] < pair[1], "{} 应排在 {} 前面", pair[0], pair[1]);
    }
    for name in GLIBC_UNSECURE_NAMES {
        assert!(!name.starts_with(LOADER_VAR_PREFIX), "{name}");
    }
}

#[test]
fn tmpdir_is_allowed_on_purpose() {
    // glibc 的名单里有它，这里故意放行（理由见 GLIBC_UNSECURE_NAMES 的注释）。
    assert!(!GLIBC_UNSECURE_NAMES.contains(&"TMPDIR"));
    let env = fake_env(&[("TMPDIR", "/tmp/call-1")]);
    assert_eq!(
        resolve_in(&env, &[os("TMPDIR")]).expect("ok"),
        vec![(os("TMPDIR"), os("/tmp/call-1"))]
    );
}

#[test]
fn names_the_host_gives_networked_scripts_are_allowed() {
    // 宿主给联网的 Skill 脚本点名的变量：代理地址三个（宿主 `skill_script/service.rs`）和系统的
    // 根证书文件（宿主 `sandbox/linux_ca_bundle.rs`）。这里拒掉任何一个，联网的调用就起不来。
    // `NODE_USE_ENV_PROXY` 现在还没有调用方给：主分支定了以后和代理地址一起给（让 Node 自带的
    // fetch 读代理变量）。名字是宿主从命令的环境里取的，到时不改启动器，所以先在这里占住。
    let names = [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
        "NODE_USE_ENV_PROXY",
    ];
    let env = fake_env(&names.map(|name| (name, "value")));
    let got = resolve_in(&env, &names.map(os)).expect("ok");
    assert_eq!(got, names.map(|name| (os(name), os("value"))));
}

#[test]
fn glibc_unsecure_names_match_exactly() {
    // 精确比对：多一个字符、少一个字符、大小写不同都不算。
    let env = fake_env(&[("TZDIR2", "a"), ("tzdir", "b"), ("MALLOC_PERTURB", "c")]);
    let names = [os("TZDIR2"), os("tzdir"), os("MALLOC_PERTURB")];
    assert!(resolve_in(&env, &names).is_ok());
}

#[test]
fn bad_names_are_rejected() {
    let env = fake_env(&[]);
    assert_invalid(resolve_in(&env, &[os("")]), "不能为空");
    assert_invalid(resolve_in(&env, &[os("A=B")]), "不能含 =");
    assert_invalid(
        resolve_in(&env, &[OsString::from_vec(vec![b'A', 0, b'B'])]),
        "不能含 =",
    );
}

#[test]
fn duplicates_are_rejected() {
    let env = fake_env(&[("A", "1")]);
    assert_invalid(resolve_in(&env, &[os("A"), os("A")]), "重复");
}

#[test]
fn unset_variable_is_rejected() {
    let env = fake_env(&[("A", "1")]);
    assert_invalid(resolve_in(&env, &[os("A"), os("MISSING")]), "没有设置");
}

#[test]
fn names_are_checked_before_any_lookup() {
    // 第一个变量没设置、第二个名字非法：应报名字非法，而不是「没有设置」。
    let env = fake_env(&[]);
    assert_invalid(
        resolve_in(&env, &[os("MISSING"), os("LD_PRELOAD")]),
        LOADER_VAR_PREFIX,
    );
}

#[test]
fn empty_value_is_allowed() {
    // 设置为空串和没设置是两回事，空串照传。
    let env = fake_env(&[("EMPTY", "")]);
    assert_eq!(
        resolve_in(&env, &[os("EMPTY")]).expect("ok"),
        vec![(os("EMPTY"), os(""))]
    );
}
