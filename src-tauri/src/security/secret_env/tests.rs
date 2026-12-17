use super::*;
use crate::security::exec_live::{read_live, LiveSink, LiveStream};
use crate::security::principal::{
    stable_principal, PrincipalKind, StorageScopeKey, PRINCIPAL_HASH_VERSION_V2,
};
use std::path::Path;
use std::sync::Arc;

fn scope(root: &Path, subject: &str) -> AccountScopeSnapshot {
    let principal =
        stable_principal("issuer-secret-env", subject, PrincipalKind::Personal).unwrap();
    let storage = StorageScopeKey::for_new_v2(&principal, "tenant-secret-env").unwrap();
    AccountScopeSnapshot {
        auth_tenant_id: storage.auth_tenant_id.clone(),
        tenant_id: storage.auth_tenant_id,
        principal_key: storage.principal_key.clone(),
        storage_tenant_key: storage.storage_tenant_key,
        storage_user_key: storage.storage_user_key.clone(),
        hash_version: PRINCIPAL_HASH_VERSION_V2,
        user_id: "compat".to_owned(),
        user_hash: storage.storage_user_key,
        user_root: root.to_path_buf(),
    }
}

fn keyring() -> ApiKeyStore {
    ApiKeyStore::in_memory()
}

fn pair(name: &str, value: &str) -> (String, String) {
    (name.to_owned(), value.to_owned())
}

fn secret(name: &str, value: &str) -> SecretValue {
    SecretValue {
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

#[test]
fn names_must_be_upper_snake_case_and_not_reserved() {
    for ok in ["OPENAI_API_KEY", "_TOKEN", "A1"] {
        assert!(validate_name(ok).is_ok(), "{ok}");
    }
    for bad in [
        "",
        "lower",
        "1ABC",
        "A-B",
        "A B",
        "PATH",
        "PYTHONPATH",
        &"A".repeat(65),
    ] {
        assert!(validate_name(bad).is_err(), "{bad}");
    }
}

#[test]
fn injection_is_only_allowed_for_oneshot_commands() {
    let names = vec!["API_KEY".to_owned()];
    assert!(inject::check_mode(&names, false, true).is_ok());
    assert!(inject::check_mode(&names, false, false).is_err());
    assert!(inject::check_mode(&names, true, true).is_ok());
    assert!(inject::check_mode(&names, true, false).is_err());
    assert!(inject::check_mode(&[], true, false).is_ok());
}

#[test]
fn masker_replaces_longest_values_first_and_skips_short_ones() {
    let masker = Masker::new(&[
        secret("SHORT", "abc"),
        secret("ID", "key-1"),
        secret("SECRET", "key-1-long-secret"),
    ]);
    let out = masker.apply("id=key-1 secret=key-1-long-secret abc");
    assert_eq!(out, "id=***ID*** secret=***SECRET*** abc");
    assert!(Masker::new(&[secret("SHORT", "abc")]).is_empty());
}

/// V3-6：代码托管令牌（由 cicd::token_env 取出、作为 extra 传入）注入子进程环境，输出里打码。
#[test]
fn forge_token_extra_is_injected_and_masked_in_output() {
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = tokio::process::Command::new("cmd");
    let injection = inject::Injection::prepare(
        &keyring(),
        &scope(dir.path(), "forge-token"),
        &[],
        vec![secret("GH_TOKEN", "ghp_v36_secret_value")],
        &mut cmd,
    )
    .unwrap();
    let injected = cmd
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == "GH_TOKEN")
        .and_then(|(_, value)| value)
        .map(|value| value.to_string_lossy().into_owned());
    assert_eq!(injected.as_deref(), Some("ghp_v36_secret_value"));

    let mut out = crate::security::exec::OneshotOutput {
        stdout: "token=ghp_v36_secret_value".into(),
        stderr: "auth ghp_v36_secret_value failed".into(),
        exit_code: 0,
        truncated: false,
    };
    injection.finish(&mut out);
    assert_eq!(out.stdout, "token=***GH_TOKEN***");
    assert_eq!(out.stderr, "auth ***GH_TOKEN*** failed");
}

#[test]
fn secret_value_debug_hides_the_value() {
    assert_eq!(
        format!("{:?}", secret("TOKEN", "hunter22")),
        "SecretValue(TOKEN, <redacted>)"
    );
}

#[tokio::test]
async fn live_buffer_is_masked_before_the_frontend_reads_it() {
    let masker = Arc::new(Masker::new(&[secret("TOKEN", "sk-live-123")]));
    let sink = LiveSink::open("secret-env-live-test")
        .unwrap()
        .with_masker(masker);
    sink.push(LiveStream::Stdout, b"token is sk-live-123\n");
    drop(sink);
    let chunk = read_live("secret-env-live-test", 0, 0).await;
    let text: String = chunk.segments.iter().map(|s| s.text.as_str()).collect();
    assert_eq!(text, "token is ***TOKEN***\n");
}

#[test]
fn store_round_trip_groups_pairs_and_deletes() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "round-trip");
    let keyring = keyring();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();

    let listed = store
        .set_in_group(
            &[
                pair("SE_TEST_ID", "id-value-1"),
                pair("SE_TEST_SECRET", "secret-value-1"),
            ],
            "OSS 访问密钥",
            Some("OSS"),
            group::GROUP_SOURCE_REQUEST,
        )
        .unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed.iter().all(|entry| entry.available));
    assert!(listed
        .iter()
        .all(|entry| entry.group.as_deref() == Some("OSS") && entry.group_id.is_some()));

    let values = store
        .resolve(&["SE_TEST_SECRET".to_owned(), "SE_TEST_ID".to_owned()])
        .unwrap();
    assert_eq!(values[0].value, "secret-value-1");
    assert_eq!(values[1].value, "id-value-1");

    store.set(&[pair("SE_TEST_ID", "id-value-2")], "").unwrap();
    let entry = &store.list().unwrap()[0];
    assert_eq!(entry.description, "OSS 访问密钥");
    assert_eq!(
        store.resolve(&["SE_TEST_ID".to_owned()]).unwrap()[0].value,
        "id-value-2"
    );
    assert_eq!(store.reveal("SE_TEST_ID").unwrap(), "id-value-2");
    assert!(store.reveal("SE_TEST_UNKNOWN").is_err());
    assert!(store.reveal("lower").is_err());

    assert_eq!(
        store
            .delete(&["SE_TEST_ID".to_owned(), "SE_TEST_SECRET".to_owned()])
            .unwrap(),
        2
    );
    assert!(store.list().unwrap().is_empty());
    assert!(store.resolve(&["SE_TEST_ID".to_owned()]).is_err());
}

#[test]
fn entries_whose_value_is_gone_are_unavailable_and_block_injection() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "missing-value");
    let keyring = keyring();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    store
        .set(&[pair("SE_TEST_GONE", "value-gone")], "")
        .unwrap();
    let locator = store.locator("SE_TEST_GONE").unwrap();
    store
        .registry
        .delete_secret(&keyring, &locator, &[])
        .unwrap();

    assert!(!store.list().unwrap()[0].available);
    let error = store.resolve(&["SE_TEST_GONE".to_owned()]).unwrap_err();
    assert!(error.to_string().contains("SE_TEST_GONE"));
    assert!(store.reveal("SE_TEST_GONE").is_err());
    store.delete(&["SE_TEST_GONE".to_owned()]).unwrap();
}

fn batch_names(count: usize) -> Vec<String> {
    (0..count)
        .map(|index| format!("SE_BATCH_{index}"))
        .collect()
}

#[test]
fn request_batch_accepts_up_to_the_limit_and_rejects_more() {
    assert!(validate_names(&batch_names(SECRET_ENV_REQUEST_MAX), SECRET_ENV_REQUEST_MAX).is_ok());
    let error = validate_names(
        &batch_names(SECRET_ENV_REQUEST_MAX + 1),
        SECRET_ENV_REQUEST_MAX,
    )
    .unwrap_err();
    assert!(error.to_string().contains("SECRET_ENV_BATCH"));
}

#[test]
fn full_batch_is_stored_as_one_group() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "full-batch");
    let keyring = keyring();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let names = batch_names(SECRET_ENV_REQUEST_MAX);
    let items: Vec<(String, String)> = names.iter().map(|name| pair(name, "batch-value")).collect();

    let listed = store
        .set_in_group(
            &items,
            "服务器登录",
            Some("服务器"),
            group::GROUP_SOURCE_REQUEST,
        )
        .unwrap();
    assert_eq!(listed.len(), SECRET_ENV_REQUEST_MAX);
    assert!(listed
        .iter()
        .all(|entry| entry.group.as_deref() == Some("服务器")));
    assert_eq!(store.delete(&names).unwrap(), SECRET_ENV_REQUEST_MAX);
    assert!(store.groups().unwrap().is_empty(), "删光成员后空组自动删除");
}

#[test]
fn set_rejects_bad_batches_and_values() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "validation");
    let keyring = keyring();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    assert!(store.set(&[], "").is_err());
    let over_limit: Vec<(String, String)> = (0..=SECRET_ENV_REQUEST_MAX)
        .map(|index| pair(&format!("SE_OVER_{index}"), "value"))
        .collect();
    assert!(store.set(&over_limit, "").is_err());
    assert!(store.set(&[pair("A_KEY", "")], "").is_err());
    assert!(store
        .set(&[pair("A_KEY", &"x".repeat(MAX_VALUE_BYTES + 1))], "")
        .is_err());
    assert!(store
        .set(&[pair("A_KEY", "v1"), pair("A_KEY", "v2")], "")
        .is_err());
    assert!(store.set(&[pair("PATH", "C:\\evil")], "").is_err());
    assert!(store.list().unwrap().is_empty());
}

#[cfg(target_os = "windows")]
#[tokio::test]
async fn injected_values_reach_the_child_and_are_masked_in_its_output() {
    let secrets = [secret("SE_TEST_CHILD", "child-secret-42")];
    let mut cmd = tokio::process::Command::new("cmd");
    cmd.args(["/D", "/C", "echo value=%SE_TEST_CHILD%"]);
    cmd.envs(secrets.iter().map(|s| (s.name.as_str(), s.value.as_str())));
    let out = crate::security::exec::run_oneshot(cmd, 30, usize::MAX)
        .await
        .unwrap_or_else(|_| panic!("cmd failed"));
    assert!(out.stdout.contains("child-secret-42"));
    let masked = Masker::new(&secrets).apply(&out.stdout);
    assert_eq!(masked.trim(), "value=***SE_TEST_CHILD***");
}
