//! 卸载程序调用的命令行入口（Q-107 甲）。只做薄转发：不建 Tauri 应用、不起 sidecar，
//! 也不走 `data_root::current()`（不受 e2e 覆盖变量影响，只认系统数据根）。
//!
//! - `StablEdgePurgeCredentials`：在 `NSIS_HOOK_PREUNINSTALL` 里、用户勾了「删除应用数据」且不是
//!   升级时执行 `<主程序> --purge-credentials`，按本形态的 keyring 服务名（正式版 `stabedge`，
//!   内部版 `stabedge-internal`）精确删除系统凭据；Windows 上再删掉本形态本机应用目录下的
//!   `credentials/`（无凭据集会话里的文件退路，见 `security::keyring::backend`）。不读写数据根。
//! - `StablEdgeCleanupSandboxGrants`：不是升级就执行 `<主程序> --cleanup-sandbox-grants`（与是否勾选
//!   删除数据无关：留在用户工作区上的 ACE 不属于应用数据，卸掉后再没人能按登记清）。读数据根下
//!   的 `sandbox-grants/` 登记，撤掉脚本沙箱铺在工作区上的持久授权、删 AppContainer profile，
//!   并恢复残留的断开继承；登记文件本身随数据根删除（或保留）。

use crate::storage::data_root::DataRoot;

use crate::security::keyring_purge::{self, CredentialBackend, PurgeError, SystemCredentials};
use crate::storage::data_root::KEYRING_SERVICE;

/// 清凭据参数；与 `uninstall-purge.nsh` 的 `STABLEDGE_PURGE_CREDENTIALS_ARG` 一致
/// （`scripts/check-uninstall-purge.mjs` 校验两边相等）。
pub const PURGE_CREDENTIALS_ARG: &str = "--purge-credentials";

/// 清沙箱持久授权参数；与 `uninstall-purge.nsh` 的 `STABLEDGE_CLEANUP_SANDBOX_GRANTS_ARG` 一致。
pub const CLEANUP_SANDBOX_GRANTS_ARG: &str = "--cleanup-sandbox-grants";

/// 退出码：卸载程序只把非 0 记一行日志，不因此中断卸载。
pub const EXIT_OK: i32 = 0;
/// 没能执行（枚举凭据失败、服务名为空；非 Windows 平台按枚举失败处理）。
pub const EXIT_FAILED: i32 = 2;
/// 有条目没删掉。
pub const EXIT_PARTIAL: i32 = 3;

/// `--purge-credentials` 的实现，返回进程退出码。
pub fn purge_credentials() -> i32 {
    let files = purge_credential_files();
    combine_exit_codes(run_purge(&SystemCredentials, KEYRING_SERVICE), files)
}

/// 文件凭据目录：只报删没删掉，不输出路径（路径里有用户名）。
#[cfg(windows)]
fn purge_credential_files() -> i32 {
    match crate::security::keyring::backend::remove_credential_files(&DataRoot::system()) {
        Ok(_) => EXIT_OK,
        Err(error) => {
            println!("credential files: removal failed: {}", error.kind());
            EXIT_PARTIAL
        }
    }
}

#[cfg(not(windows))]
fn purge_credential_files() -> i32 {
    EXIT_OK
}

/// 系统凭据的结果优先；它成功时再看文件那一半。
fn combine_exit_codes(system: i32, files: i32) -> i32 {
    if system == EXIT_OK {
        files
    } else {
        system
    }
}

/// `--cleanup-sandbox-grants` 的实现，返回进程退出码。
pub fn cleanup_sandbox_grants() -> i32 {
    let (revoked, failed) =
        crate::security::sandbox::cleanup_sandbox_grants(&DataRoot::system().config_dir);
    // 只输出计数，不输出工作区路径。
    println!("sandbox grants: revoked {revoked}, failed {failed}");
    cleanup_exit_code(failed)
}

fn cleanup_exit_code(failed: usize) -> i32 {
    if failed == 0 {
        EXIT_OK
    } else {
        EXIT_PARTIAL
    }
}

fn run_purge(backend: &dyn CredentialBackend, service: &str) -> i32 {
    match keyring_purge::purge_service(backend, service) {
        Ok(outcome) => {
            // 只输出计数，不输出条目名（条目名里有账号哈希）。
            println!(
                "keyring service {service}: matched {}, deleted {}, failed {}",
                outcome.matched, outcome.deleted, outcome.failed
            );
            if outcome.failed == 0 {
                EXIT_OK
            } else {
                EXIT_PARTIAL
            }
        }
        Err(PurgeError::EmptyService) => {
            println!("keyring service name is empty; nothing purged");
            EXIT_FAILED
        }
        Err(PurgeError::List(reason)) => {
            println!("keyring service {service}: listing credentials failed: {reason}");
            EXIT_FAILED
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::keyring_purge::CredentialRecord;

    const SERVICE: &str = "stabedge";

    struct Fixed {
        list: Result<Vec<CredentialRecord>, PurgeError>,
        delete_fails: bool,
    }

    impl CredentialBackend for Fixed {
        fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError> {
            self.list.clone()
        }

        fn delete_generic(&self, _target_name: &str) -> Result<(), String> {
            if self.delete_fails {
                Err(String::from("in use"))
            } else {
                Ok(())
            }
        }
    }

    fn ours() -> CredentialRecord {
        CredentialRecord {
            target_name: format!("u.{SERVICE}"),
            user_name: String::from("u"),
            generic: true,
        }
    }

    #[test]
    fn purge_arg_is_pinned() {
        assert_eq!(PURGE_CREDENTIALS_ARG, "--purge-credentials");
        assert_eq!(CLEANUP_SANDBOX_GRANTS_ARG, "--cleanup-sandbox-grants");
    }

    #[test]
    fn sandbox_cleanup_reports_partial_failures() {
        assert_eq!(cleanup_exit_code(0), EXIT_OK);
        assert_eq!(cleanup_exit_code(1), EXIT_PARTIAL);
    }

    #[test]
    fn file_purge_failure_only_shows_when_the_system_purge_succeeded() {
        assert_eq!(combine_exit_codes(EXIT_OK, EXIT_OK), EXIT_OK);
        assert_eq!(combine_exit_codes(EXIT_OK, EXIT_PARTIAL), EXIT_PARTIAL);
        assert_eq!(combine_exit_codes(EXIT_FAILED, EXIT_PARTIAL), EXIT_FAILED);
        assert_eq!(combine_exit_codes(EXIT_PARTIAL, EXIT_OK), EXIT_PARTIAL);
    }

    #[test]
    fn exit_codes_are_distinct() {
        let codes = [EXIT_OK, EXIT_FAILED, EXIT_PARTIAL];
        for (index, code) in codes.iter().enumerate() {
            assert!(!codes[index + 1..].contains(code));
        }
    }

    #[test]
    fn success_and_nothing_to_delete_exit_ok() {
        let some = Fixed {
            list: Ok(vec![ours()]),
            delete_fails: false,
        };
        assert_eq!(run_purge(&some, SERVICE), EXIT_OK);
        let none = Fixed {
            list: Ok(Vec::new()),
            delete_fails: false,
        };
        assert_eq!(run_purge(&none, SERVICE), EXIT_OK);
    }

    #[test]
    fn failures_map_to_their_exit_codes() {
        let partial = Fixed {
            list: Ok(vec![ours()]),
            delete_fails: true,
        };
        assert_eq!(run_purge(&partial, SERVICE), EXIT_PARTIAL);
        let list_failed = Fixed {
            list: Err(PurgeError::List(String::from("denied"))),
            delete_fails: false,
        };
        assert_eq!(run_purge(&list_failed, SERVICE), EXIT_FAILED);
        // 非 Windows 桩以枚举失败上报，退出码与枚举失败相同。
        let unsupported = Fixed {
            list: Err(PurgeError::List(String::from("unsupported platform"))),
            delete_fails: false,
        };
        assert_eq!(run_purge(&unsupported, SERVICE), EXIT_FAILED);
        assert_eq!(run_purge(&unsupported, ""), EXIT_FAILED);
    }
}
