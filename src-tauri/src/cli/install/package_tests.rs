//! `package.rs` 的用例：安装方式的合成、各方式的包名规则、本地包文件一律拒绝。

use super::*;

#[test]
fn npm_mode_is_only_for_npm() {
    assert_eq!(
        mode_of(InstallSource::Npm, None).ok(),
        Some(InstallMode::NpmGlobal)
    );
    assert_eq!(
        mode_of(InstallSource::Npm, Some(NpmMode::Npx)).ok(),
        Some(InstallMode::Npx)
    );
    assert_eq!(
        mode_of(InstallSource::System, None).ok(),
        Some(InstallMode::System)
    );
    for source in [
        InstallSource::Winget,
        InstallSource::Pip,
        InstallSource::System,
    ] {
        for npm_mode in [NpmMode::Global, NpmMode::Npx] {
            let error = mode_of(source, Some(npm_mode)).expect_err("invalid");
            assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));
        }
    }
}

#[test]
fn npm_global_accepts_plain_and_scoped_names() {
    for ok in [
        "typescript",
        "typescript@5.4.2",
        "@scope/tool",
        "@scope/tool@1.0.0",
        "pnpm@latest",
        "a.b_c-d",
    ] {
        assert!(package(InstallMode::NpmGlobal, ok).is_ok(), "{ok}");
    }
}

#[test]
fn npm_global_rejects_repos_paths_urls_and_switches() {
    for bad in [
        "",
        "user/repo",
        "@scope",
        "@scope/",
        "@/x",
        "@scope/a/b",
        "./pkg",
        "../pkg",
        ".hidden",
        "_x",
        "/abs/pkg",
        "C:\\pkg",
        "git+https://x/y.git",
        "github:a/b",
        "https://x.test/a.tgz",
        "file:../pkg",
        "-g",
        "--registry=x",
        "a@-x",
        "a@1@2",
        "a b",
        "a;b",
        "a&b",
        "a\"b",
        "a%b",
        "a!b",
    ] {
        assert!(package(InstallMode::NpmGlobal, bad).is_err(), "{bad:?}");
    }
}

#[test]
fn pip_and_winget_reject_slash_and_at() {
    for mode in [InstallMode::Pip, InstallMode::Winget] {
        for ok in ["httpie", "GitHub.cli", "Microsoft.PowerShell", "ruff"] {
            assert!(package(mode, ok).is_ok(), "{ok}");
        }
        for bad in [
            "a/b", "a@1", "@x", "-x", "", "a==1", "a b", ".x", "x\n", "git+x",
        ] {
            assert!(package(mode, bad).is_err(), "{bad:?}");
        }
    }
}

const ALL_MODES: [InstallMode; 5] = [
    InstallMode::Winget,
    InstallMode::NpmGlobal,
    InstallMode::Npx,
    InstallMode::Pip,
    InstallMode::System,
];

fn assert_local_rejected(mode: InstallMode, bad: &str) {
    let error = package(mode, bad).expect_err(bad);
    assert_eq!(
        error.code,
        Some(LOCAL_CLI_INSTALL_FAILED),
        "{mode:?} {bad:?}"
    );
    assert!(error.message.contains("不接受本地包文件"), "{bad:?}");
}

#[test]
fn every_local_package_suffix_is_rejected_in_every_mode() {
    for suffix in LOCAL_PACKAGE_SUFFIXES {
        let upper = suffix.to_ascii_uppercase();
        let mixed: String = suffix
            .chars()
            .enumerate()
            .map(|(i, c)| {
                if i % 2 == 0 {
                    c.to_ascii_uppercase()
                } else {
                    c
                }
            })
            .collect();
        for written in [suffix.to_string(), upper, mixed] {
            for bad in [
                format!("foo{written}"),
                format!("foo{written}@1.0"),
                format!("foo{written}@1.0.0"),
                format!("@scope/foo{written}"),
                format!("@scope/foo{written}@1.0.0"),
                format!("pkg{written}==1"),
                format!("pkg{written}[extra]"),
            ] {
                for mode in ALL_MODES {
                    assert_local_rejected(mode, &bad);
                }
            }
        }
    }
}

#[test]
fn local_package_examples_are_rejected() {
    for bad in [
        "foo.tgz",
        "x.tar",
        "Foo.TGZ@1.0",
        "a.Tar.Gz",
        "b.whl",
        "c.ZIP",
        "d.egg",
    ] {
        assert_local_rejected(InstallMode::NpmGlobal, bad);
        assert_local_rejected(InstallMode::Pip, bad);
        assert_local_rejected(InstallMode::Winget, bad);
    }
    assert_local_rejected(InstallMode::Pip, "pkg.whl==1");
    assert_local_rejected(InstallMode::NpmGlobal, "foo.tgz@1.0");
}

#[test]
fn registry_names_still_pass_local_file_check() {
    for ok in [
        "typescript",
        "@scope/pkg",
        "@scope/pkg@1.0.0",
        "tar",
        "zip-cli",
        "whl.tools",
    ] {
        assert!(package(InstallMode::NpmGlobal, ok).is_ok(), "{ok}");
    }
    for ok in ["black==24.1.0", "black", "tarfile-x", "egg"] {
        assert!(!looks_like_local_file(ok), "{ok}");
    }
    assert!(package(InstallMode::Pip, "black").is_ok());
    assert!(package(InstallMode::Npx, "cowsay@1.6.0").is_ok());
}

#[test]
fn npx_uses_the_npx_spec_rule() {
    assert!(package(InstallMode::Npx, "cowsay@1.6.0").is_ok());
    for bad in ["cowsay", "cowsay@latest", "", "user/repo@1.0.0"] {
        let error = package(InstallMode::Npx, bad).expect_err("invalid");
        assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED), "{bad:?}");
    }
}
