//! 文件凭据后端（Linux）的残留临时文件：进程死在写临时文件和改名之间留下的凭据副本，
//! 下次写或删同一个条目时清掉，别的条目的不动。只用临时目录。

use keyring::credential::CredentialBuilderApi;

use super::file_credential::FileCredentialBuilder;
use super::file_vault::{entry_file_name, escape_service};
use super::CREDENTIALS_DIR_NAME;

const SERVICE: &str = "stabedge-test";

fn entry(root: &std::path::Path, user: &str) -> keyring::Entry {
    let builder = FileCredentialBuilder::new(root.to_path_buf());
    keyring::Entry::new_with_credential(builder.build(None, SERVICE, user).expect("build"))
}

#[test]
fn leftover_temp_files_go_on_the_next_write_or_delete() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join(CREDENTIALS_DIR_NAME);
    entry(&root, "k").set_password("v").unwrap();
    let dir = root.join(escape_service(SERVICE));
    let leftover = |key: &str| dir.join(format!(".{}.4242.0.tmp", entry_file_name(key)));
    for key in ["k", "other"] {
        std::fs::write(leftover(key), b"secret").unwrap();
    }
    entry(&root, "k").set_password("w").unwrap();
    assert!(!leftover("k").exists());
    assert!(leftover("other").exists(), "other entries untouched");
    std::fs::write(leftover("k"), b"secret").unwrap();
    entry(&root, "k").delete_credential().unwrap();
    assert!(!leftover("k").exists());
    assert!(leftover("other").exists());
}
