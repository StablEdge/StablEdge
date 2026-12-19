use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::{
    apply, decide, find_ca_bundle, resolve_on_disk, CaBundle, ResolvedFile, CA_BUNDLE_CANDIDATES,
    ENV_SSL_CERT_FILE,
};
use crate::security::sandbox::linux_args::{build_run_args, SystemRoots, OPT_ENV_PASS};
use crate::security::sandbox::{
    LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy,
};

const DEBIAN_BUNDLE: &str = "/etc/ssl/certs/ca-certificates.crt";
const FEDORA_BUNDLE: &str = "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem";
const FEDORA_OLD_LINK: &str = "/etc/pki/tls/certs/ca-bundle.crt";
const BUNDLE_LEN: u64 = 200_000;
const PROXY_PORT: u16 = 18_473;
const PEM_TEXT: &str = "-----BEGIN CERTIFICATE-----\n";

fn networked() -> NetworkPolicy {
    NetworkPolicy::HttpsProxyAllowlist {
        proxy_port: PROXY_PORT,
        proxy_token: "token".to_owned(),
        on_lease_unavailable: LeaseUnavailable::Fail,
    }
}

fn regular(real_path: &str) -> ResolvedFile {
    ResolvedFile {
        real_path: PathBuf::from(real_path),
        is_regular_file: true,
        len: BUNDLE_LEN,
    }
}

/// 一台假的系统：只有表里列出的位置存在，各自解开成给定的结果。
fn system(files: &[(&'static str, ResolvedFile)]) -> impl Fn(&Path) -> Option<ResolvedFile> {
    let files = files.to_vec();
    move |path| {
        files
            .iter()
            .find(|(name, _)| Path::new(name) == path)
            .map(|(_, file)| file.clone())
    }
}

/// 不该查文件系统的情形：查了就让测试失败。
fn must_not_look(_: &Path) -> Option<ResolvedFile> {
    panic!("不联网或调用方已给变量时不该查证书文件");
}

fn command(env: &[(&str, &str)]) -> SandboxCommand {
    SandboxCommand {
        program: PathBuf::from("/usr/bin/true"),
        args: Vec::new(),
        cwd: PathBuf::from("/"),
        env: env
            .iter()
            .map(|(name, value)| (OsString::from(name), OsString::from(value)))
            .collect(),
    }
}

fn policy(network: NetworkPolicy) -> SandboxPolicy {
    SandboxPolicy {
        readonly_roots: Vec::new(),
        executable_roots: Vec::new(),
        writable_roots: Vec::new(),
        temp_root: PathBuf::from("/var/cache/app/call-1"),
        network,
        runtime: RuntimeKind::Python,
        timeout_secs: 30,
        max_output_bytes: 1024,
        memory_bytes: 536_870_912,
        cpu_percent: 50,
    }
}

/// 启动器命令行里点名的变量（`--env-pass` 后面的名字），按出现顺序。
fn env_pass_names(command: &SandboxCommand, network: NetworkPolicy) -> Vec<String> {
    let roots = SystemRoots::detect(|_| false);
    let shm_dir = Path::new("/var/cache/app/call-1/.dev-shm");
    let args = build_run_args(command, &policy(network), &roots, shm_dir, &[]);
    args.windows(2)
        .filter(|pair| pair[0] == OPT_ENV_PASS)
        .map(|pair| pair[1].to_string_lossy().into_owned())
        .collect()
}

#[test]
fn candidates_are_distinct_absolute_paths_under_etc() {
    let unique: HashSet<&str> = CA_BUNDLE_CANDIDATES.iter().copied().collect();
    assert_eq!(unique.len(), CA_BUNDLE_CANDIDATES.len());
    for candidate in CA_BUNDLE_CANDIDATES {
        assert!(Path::new(candidate).starts_with("/etc"), "{candidate}");
    }
    // 顺序是契约：Debian 系的位置在前，Fedora 的新位置先于老链接。
    assert_eq!(
        CA_BUNDLE_CANDIDATES,
        [DEBIAN_BUNDLE, FEDORA_BUNDLE, FEDORA_OLD_LINK]
    );
}

#[test]
fn debian_layout_gives_the_debian_bundle() {
    let resolve = system(&[(DEBIAN_BUNDLE, regular(DEBIAN_BUNDLE))]);
    assert_eq!(find_ca_bundle(resolve), Some(Path::new(DEBIAN_BUNDLE)));
}

#[test]
fn fedora_layout_gives_the_first_fedora_name_not_the_old_link() {
    let resolve = system(&[
        (FEDORA_BUNDLE, regular(FEDORA_BUNDLE)),
        (FEDORA_OLD_LINK, regular(FEDORA_BUNDLE)),
    ]);
    assert_eq!(find_ca_bundle(resolve), Some(Path::new(FEDORA_BUNDLE)));
}

#[test]
fn a_link_is_handed_over_by_its_own_name() {
    // 只有老链接在：交出去的是表里的名字，不是它指向的真实路径。
    let resolve = system(&[(FEDORA_OLD_LINK, regular("/usr/share/pki/bundle.pem"))]);
    assert_eq!(find_ca_bundle(resolve), Some(Path::new(FEDORA_OLD_LINK)));
}

#[test]
fn unusable_candidates_are_skipped() {
    let empty = ResolvedFile {
        len: 0,
        ..regular(DEBIAN_BUNDLE)
    };
    let directory = ResolvedFile {
        is_regular_file: false,
        ..regular(FEDORA_BUNDLE)
    };
    // 真实路径在沙箱看不到的地方：沙箱里按这个名字打不开。
    let outside = regular("/var/lib/ca-certificates/ca-bundle.pem");
    let resolve = system(&[
        (DEBIAN_BUNDLE, empty),
        (FEDORA_BUNDLE, directory),
        (FEDORA_OLD_LINK, outside),
    ]);
    assert_eq!(find_ca_bundle(resolve), None);
}

#[test]
fn a_later_usable_candidate_wins_over_an_earlier_unusable_one() {
    let empty = ResolvedFile {
        len: 0,
        ..regular(DEBIAN_BUNDLE)
    };
    let resolve = system(&[
        (DEBIAN_BUNDLE, empty),
        (FEDORA_BUNDLE, regular(FEDORA_BUNDLE)),
    ]);
    assert_eq!(find_ca_bundle(resolve), Some(Path::new(FEDORA_BUNDLE)));
}

#[test]
fn offline_calls_never_look_and_get_nothing() {
    assert_eq!(
        decide(&NetworkPolicy::Deny, &[], must_not_look),
        CaBundle::NotNeeded
    );
    let mut offline = command(&[("HOME", "/tmp/x")]);
    let before = offline.env.clone();
    assert_eq!(
        apply(&mut offline, &NetworkPolicy::Deny, must_not_look),
        CaBundle::NotNeeded
    );
    assert_eq!(offline.env, before);
}

#[test]
fn a_variable_set_by_the_caller_is_kept() {
    let mut networked_call = command(&[(ENV_SSL_CERT_FILE, "/workspace/my-roots.pem")]);
    let before = networked_call.env.clone();
    assert_eq!(
        apply(&mut networked_call, &networked(), must_not_look),
        CaBundle::NotNeeded
    );
    assert_eq!(networked_call.env, before);
}

#[test]
fn networked_call_gets_exactly_one_variable_with_the_listed_name() {
    let mut call = command(&[("HOME", "/tmp/x"), ("HTTPS_PROXY", "http://proxy")]);
    let before = call.env.clone();
    let resolve = system(&[(DEBIAN_BUNDLE, regular(DEBIAN_BUNDLE))]);
    assert_eq!(
        apply(&mut call, &networked(), resolve),
        CaBundle::Provide(Path::new(DEBIAN_BUNDLE))
    );
    // 只在末尾加这一个：原有的变量不动，不设 SSL_CERT_DIR。
    let mut expected = before;
    expected.push((
        OsString::from(ENV_SSL_CERT_FILE),
        OsString::from(DEBIAN_BUNDLE),
    ));
    assert_eq!(call.env, expected);
}

#[test]
fn launcher_is_told_the_name_only_for_networked_calls() {
    // 启动器只把点了名的变量转给脚本：光加进环境不够，名字还得出现在它的命令行里。
    let mut call = command(&[("HOME", "/tmp/x")]);
    let resolve = system(&[(DEBIAN_BUNDLE, regular(DEBIAN_BUNDLE))]);
    apply(&mut call, &networked(), resolve);
    assert_eq!(
        env_pass_names(&call, networked()),
        ["HOME", ENV_SSL_CERT_FILE]
    );

    let mut offline = command(&[("HOME", "/tmp/x")]);
    apply(&mut offline, &NetworkPolicy::Deny, must_not_look);
    assert_eq!(env_pass_names(&offline, NetworkPolicy::Deny), ["HOME"]);
}

#[test]
fn networked_call_without_any_bundle_still_runs_and_sets_nothing() {
    let mut networked_call = command(&[("HOME", "/tmp/x")]);
    let before = networked_call.env.clone();
    assert_eq!(
        apply(&mut networked_call, &networked(), system(&[])),
        CaBundle::NotFound
    );
    assert_eq!(networked_call.env, before);
}

#[test]
fn resolve_on_disk_follows_links_and_reports_what_is_there() {
    let dir = tempfile::tempdir().expect("tempdir");
    let real_dir = dir.path().canonicalize().expect("canonicalize");
    let file = real_dir.join("bundle.pem");
    std::fs::write(&file, PEM_TEXT).expect("write");
    let link = real_dir.join("link.crt");
    std::os::unix::fs::symlink(&file, &link).expect("symlink");
    let empty = real_dir.join("empty.pem");
    std::fs::write(&empty, "").expect("write");
    let expected_len = u64::try_from(PEM_TEXT.len()).expect("len");

    let through_link = resolve_on_disk(&link).expect("link resolves");
    assert_eq!(through_link.real_path, file);
    assert!(through_link.is_regular_file);
    assert_eq!(through_link.len, expected_len);

    assert_eq!(resolve_on_disk(&empty).expect("empty").len, 0);
    assert!(!resolve_on_disk(&real_dir).expect("dir").is_regular_file);
    assert_eq!(resolve_on_disk(&real_dir.join("missing.pem")), None);
    // 指向不存在的文件的链接算没有。
    let dangling = real_dir.join("dangling.crt");
    std::os::unix::fs::symlink(real_dir.join("gone.pem"), &dangling).expect("symlink");
    assert_eq!(resolve_on_disk(&dangling), None);
}
