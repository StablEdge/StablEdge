use super::*;
use crate::security::sandbox::{LeaseUnavailable, NetworkPolicy, RuntimeKind};
use std::path::PathBuf;

#[tokio::test]
async fn appcontainer_smoke_writes_workspace_and_blocks_outside_read() {
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let python = crate::runtime_bin::python_exe(&resource_dir);
    if !python.is_file() {
        return;
    }
    let runtime_root = python.parent().unwrap().to_path_buf();
    let workspace = tempfile::tempdir().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(outside.path(), b"secret").unwrap();
    let outside_literal = serde_json::to_string(&outside.path().to_string_lossy()).unwrap();
    let code = format!(
        "from pathlib import Path\nPath('sandbox-ok.txt').write_text('ok')\n\
         try:\n Path({outside_literal}).read_text()\n print('OUTSIDE_READ_ALLOWED')\n\
         except Exception:\n print('OUTSIDE_READ_BLOCKED •')"
    );
    let output = execute(
        SandboxCommand {
            program: python,
            args: vec![
                "-I".into(),
                "-X".into(),
                "utf8".into(),
                "-u".into(),
                "-c".into(),
                code.into(),
            ],
            cwd: workspace.path().to_path_buf(),
            env: vec![
                ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
                ("PYTHONUTF8".into(), "1".into()),
                ("HOME".into(), temp.path().as_os_str().to_owned()),
                ("PATH".into(), runtime_root.as_os_str().to_owned()),
            ],
        },
        &SandboxPolicy {
            readonly_roots: vec![runtime_root.clone()],
            executable_roots: vec![runtime_root],
            writable_roots: vec![workspace.path().to_path_buf()],
            temp_root: temp.path().to_path_buf(),
            network: NetworkPolicy::Deny,
            runtime: RuntimeKind::Python,
            timeout_secs: 30,
            max_output_bytes: 4096,
            memory_bytes: 256 * 1024 * 1024,
            cpu_percent: 50,
        },
    )
    .await
    .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert!(output.stdout.contains("OUTSIDE_READ_BLOCKED •"));
    assert!(!output.stdout.contains("OUTSIDE_READ_ALLOWED"));
    assert_eq!(
        std::fs::read_to_string(workspace.path().join("sandbox-ok.txt")).unwrap(),
        "ok"
    );
}

#[tokio::test]
#[ignore = "requires an interactive UAC consent and STABLEDGE_WFP_DEV_HELPER=1"]
async fn wfp_allows_any_loopback_port_and_blocks_direct_egress() {
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let python = crate::runtime_bin::python_exe(&resource_dir);
    if !python.is_file() {
        return;
    }
    let runtime_root = python.parent().unwrap().to_path_buf();
    let workspace = tempfile::tempdir().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let allowed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let allowed_port = allowed.local_addr().unwrap().port();
    let allowed_v6 = std::net::TcpListener::bind(("::1", allowed_port)).ok();
    let v6_enabled = allowed_v6.is_some();
    std::thread::spawn(move || {
        let _ = allowed.accept();
    });
    if let Some(listener) = allowed_v6 {
        std::thread::spawn(move || {
            let _ = listener.accept();
        });
    }
    let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let other_port = other.local_addr().unwrap().port();
    let code = format!(
        r#"import json, socket, subprocess, sys
def can_connect(host, port):
    try:
        connection = socket.create_connection((host, port), timeout=2)
        connection.close()
        return True
    except OSError:
        return False
def can_udp():
    try:
        connection = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        connection.settimeout(2)
        query = (
            b"\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00"
            b"\x07example\x03com\x00\x00\x01\x00\x01"
        )
        connection.sendto(query, ("8.8.8.8", 53))
        connection.recvfrom(512)
        connection.close()
        return True
    except OSError:
        return False
child = subprocess.run(
    [sys.executable, "-I", "-c", "import socket; print(bool(socket.create_connection(('1.1.1.1', 443), timeout=2)))"],
    capture_output=True,
    timeout=5
)
print(json.dumps({{
    "proxy": can_connect("127.0.0.1", {allowed_port}),
    "proxy_v6": can_connect("::1", {allowed_port}),
    "other_loopback": can_connect("127.0.0.1", {other_port}),
    "direct_public": can_connect("1.1.1.1", 443),
    "udp_dns": can_udp(),
    "child_direct": child.stdout.strip() == b"True"
}}))"#
    );
    let output = execute(
        SandboxCommand {
            program: python,
            args: vec![
                "-I".into(),
                "-X".into(),
                "utf8".into(),
                "-u".into(),
                "-c".into(),
                code.into(),
            ],
            cwd: workspace.path().to_path_buf(),
            env: vec![
                ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
                ("PYTHONUTF8".into(), "1".into()),
                ("HOME".into(), temp.path().as_os_str().to_owned()),
                ("PATH".into(), runtime_root.as_os_str().to_owned()),
            ],
        },
        &SandboxPolicy {
            readonly_roots: vec![runtime_root.clone()],
            executable_roots: vec![runtime_root],
            writable_roots: vec![workspace.path().to_path_buf()],
            temp_root: temp.path().to_path_buf(),
            network: NetworkPolicy::HttpsProxyAllowlist {
                on_lease_unavailable: LeaseUnavailable::Fail,
                proxy_port: allowed_port,
                proxy_token: "test-token".into(),
            },
            runtime: RuntimeKind::Python,
            timeout_secs: 30,
            max_output_bytes: 4096,
            memory_bytes: 256 * 1024 * 1024,
            cpu_percent: 50,
        },
    )
    .await
    .unwrap();
    drop(other);
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    let result: serde_json::Value = serde_json::from_str(output.stdout.trim()).unwrap();
    assert_eq!(result["proxy"], true);
    if v6_enabled {
        assert_eq!(result["proxy_v6"], true);
    }
    assert_eq!(result["other_loopback"], true);
    assert_eq!(result["direct_public"], false);
    assert_eq!(result["udp_dns"], false);
    assert_eq!(result["child_direct"], false);
}

#[tokio::test]
#[ignore = "requires an installed WFP service and interactive administrator setup"]
async fn concurrent_wfp_leases_coexist_and_share_loopback() {
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let python = crate::runtime_bin::python_exe(&resource_dir);
    if !python.is_file() {
        return;
    }
    let runtime_root = python.parent().unwrap().to_path_buf();
    let first_proxy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let first_port = first_proxy.local_addr().unwrap().port();
    let second_proxy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let second_port = second_proxy.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let _ = first_proxy.accept();
    });
    std::thread::spawn(move || {
        let _ = second_proxy.accept();
    });

    let first_workspace = tempfile::tempdir().unwrap();
    let first_temp = tempfile::tempdir().unwrap();
    let second_workspace = tempfile::tempdir().unwrap();
    let second_temp = tempfile::tempdir().unwrap();
    let make_code = |own_port, peer_port| {
        format!(
            r#"import json, socket
def can_connect(port):
    try:
        connection = socket.create_connection(("127.0.0.1", port), timeout=2)
        connection.close()
        return True
    except OSError:
        return False
print(json.dumps({{"own": can_connect({own_port}), "peer": can_connect({peer_port})}}))"#
        )
    };
    let first_command = SandboxCommand {
        program: python.clone(),
        args: vec![
            "-I".into(),
            "-X".into(),
            "utf8".into(),
            "-u".into(),
            "-c".into(),
            make_code(first_port, second_port).into(),
        ],
        cwd: first_workspace.path().to_path_buf(),
        env: vec![
            ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
            ("PYTHONUTF8".into(), "1".into()),
            ("HOME".into(), first_temp.path().as_os_str().to_owned()),
            ("PATH".into(), runtime_root.as_os_str().to_owned()),
        ],
    };
    let second_command = SandboxCommand {
        program: python,
        args: vec![
            "-I".into(),
            "-X".into(),
            "utf8".into(),
            "-u".into(),
            "-c".into(),
            make_code(second_port, first_port).into(),
        ],
        cwd: second_workspace.path().to_path_buf(),
        env: vec![
            ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
            ("PYTHONUTF8".into(), "1".into()),
            ("HOME".into(), second_temp.path().as_os_str().to_owned()),
            ("PATH".into(), runtime_root.as_os_str().to_owned()),
        ],
    };
    let first_policy = SandboxPolicy {
        readonly_roots: vec![runtime_root.clone()],
        executable_roots: vec![runtime_root.clone()],
        writable_roots: vec![first_workspace.path().to_path_buf()],
        temp_root: first_temp.path().to_path_buf(),
        network: NetworkPolicy::HttpsProxyAllowlist {
            on_lease_unavailable: LeaseUnavailable::Fail,
            proxy_port: first_port,
            proxy_token: "first-token".into(),
        },
        runtime: RuntimeKind::Python,
        timeout_secs: 30,
        max_output_bytes: 4096,
        memory_bytes: 256 * 1024 * 1024,
        cpu_percent: 50,
    };
    let second_policy = SandboxPolicy {
        readonly_roots: vec![runtime_root.clone()],
        executable_roots: vec![runtime_root],
        writable_roots: vec![second_workspace.path().to_path_buf()],
        temp_root: second_temp.path().to_path_buf(),
        network: NetworkPolicy::HttpsProxyAllowlist {
            on_lease_unavailable: LeaseUnavailable::Fail,
            proxy_port: second_port,
            proxy_token: "second-token".into(),
        },
        runtime: RuntimeKind::Python,
        timeout_secs: 30,
        max_output_bytes: 4096,
        memory_bytes: 256 * 1024 * 1024,
        cpu_percent: 50,
    };

    let (first, second) = tokio::join!(
        execute(first_command, &first_policy),
        execute(second_command, &second_policy)
    );
    for output in [first.unwrap(), second.unwrap()] {
        assert_eq!(output.exit_code, 0, "{}", output.stderr);
        let result: serde_json::Value = serde_json::from_str(output.stdout.trim()).unwrap();
        assert_eq!(result["own"], true);
        assert_eq!(result["peer"], true);
    }
}
