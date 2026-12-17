use super::*;

#[test]
fn python_runtime_forces_utf8_even_in_isolated_mode() {
    let resources = tempfile::tempdir().unwrap();
    let python = crate::runtime_bin::python_exe(resources.path());
    std::fs::create_dir_all(python.parent().unwrap()).unwrap();
    std::fs::write(&python, b"fixture").unwrap();
    let work = tempfile::tempdir().unwrap();
    let script = work.path().join("run.py");
    std::fs::write(&script, "print('•')").unwrap();

    let resolved =
        resolve_command(resources.path(), &script, &[], work.path(), work.path()).unwrap();
    assert_eq!(
        &resolved.command.args[..4],
        ["-I", "-X", "utf8", "-u"].map(OsString::from)
    );
}

fn bare_command() -> SandboxCommand {
    SandboxCommand {
        program: PathBuf::from("runtime"),
        args: Vec::new(),
        cwd: PathBuf::from("."),
        env: Vec::new(),
    }
}

fn env_value<'a>(command: &'a SandboxCommand, name: &str) -> Option<&'a str> {
    command
        .env
        .iter()
        .find(|(key, _)| key == name)
        .and_then(|(_, value)| value.to_str())
}

#[tokio::test]
async fn attach_network_injects_proxy_env_even_without_declared_hosts() {
    let mut command = bare_command();
    let (proxy, network) = attach_network(&mut command, &[]).await.unwrap();
    let https_proxy = env_value(&command, "HTTPS_PROXY").unwrap();
    assert!(
        https_proxy.starts_with("http://stabledge:"),
        "{https_proxy}"
    );
    assert_eq!(env_value(&command, "HTTP_PROXY"), Some(https_proxy));
    assert_eq!(
        env_value(&command, "NO_PROXY"),
        Some("localhost,127.0.0.1,::1")
    );
    assert_eq!(env_value(&command, "NODE_USE_ENV_PROXY"), Some("1"));
    match network {
        NetworkPolicy::HttpsProxyAllowlist {
            proxy_port,
            proxy_token,
            on_lease_unavailable,
        } => {
            assert_eq!(proxy_port, proxy.port());
            assert_eq!(proxy_token, proxy.token());
            assert_eq!(on_lease_unavailable, LeaseUnavailable::RunOffline);
        }
        NetworkPolicy::Deny => panic!("undeclared scripts must still get the proxy"),
    }
}

#[tokio::test]
async fn declared_hosts_only_make_a_missing_lease_fatal() {
    let mut command = bare_command();
    let hosts = ["localhost".to_string(), "127.0.0.1".to_string()];
    let (_proxy, network) = attach_network(&mut command, &hosts).await.unwrap();
    assert!(matches!(
        network,
        NetworkPolicy::HttpsProxyAllowlist {
            on_lease_unavailable: LeaseUnavailable::Fail,
            ..
        }
    ));
    assert!(env_value(&command, "HTTPS_PROXY").is_some());
}
