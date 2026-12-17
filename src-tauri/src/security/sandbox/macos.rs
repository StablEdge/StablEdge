use super::{NetworkPolicy, SandboxCommand, SandboxError, SandboxPolicy};
use crate::process::output::decode_console_bytes;
use crate::security::exec::{truncate_at_char_boundary, OneshotOutput};
use std::path::Path;
use tokio::io::AsyncReadExt;

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

pub(super) async fn execute(
    command: SandboxCommand,
    policy: &SandboxPolicy,
) -> Result<OneshotOutput, SandboxError> {
    if !Path::new(SANDBOX_EXEC).is_file() {
        return Err(SandboxError::Unavailable);
    }
    let profile = build_profile(policy, &command.program);
    let mut child = crate::process::no_window::tokio_command(SANDBOX_EXEC);
    child
        .arg("-p")
        .arg(profile)
        .arg(&command.program)
        .args(&command.args)
        .current_dir(&command.cwd)
        .env_clear()
        .envs(command.env)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    std::os::unix::process::CommandExt::process_group(child.as_std_mut(), 0);
    apply_resource_limits(&mut child, policy);
    let mut process = child.spawn().map_err(|_| SandboxError::Spawn)?;
    let pid = process.id().ok_or(SandboxError::Spawn)?;
    let stdout = process.stdout.take().ok_or(SandboxError::Spawn)?;
    let stderr = process.stderr.take().ok_or(SandboxError::Spawn)?;
    let max_output = policy.max_output_bytes;
    let stdout_task = tokio::spawn(read_limited(stdout, max_output));
    let stderr_task = tokio::spawn(read_limited(stderr, max_output));
    let status = match tokio::time::timeout(
        std::time::Duration::from_secs(policy.timeout_secs),
        process.wait(),
    )
    .await
    {
        Ok(Ok(status)) => status,
        Ok(Err(_)) => return Err(SandboxError::Wait),
        Err(_) => {
            kill_process_group(pid);
            let _ = process.kill().await;
            let _ = process.wait().await;
            return Err(SandboxError::Timeout);
        }
    };
    // The main process can exit while descendants retain the output pipes.
    // Close the whole process group before joining readers.
    kill_process_group(pid);
    let stdout = stdout_task
        .await
        .map_err(|_| SandboxError::Wait)?
        .map_err(|_| SandboxError::Wait)?;
    let stderr = stderr_task
        .await
        .map_err(|_| SandboxError::Wait)?
        .map_err(|_| SandboxError::Wait)?;
    let mut stdout = decode_console_bytes(&stdout);
    let mut stderr = decode_console_bytes(&stderr);
    let truncated = truncate_at_char_boundary(&mut stdout, max_output, "\n... [output truncated]")
        | truncate_at_char_boundary(&mut stderr, max_output, "\n... [stderr truncated]");
    Ok(OneshotOutput {
        stdout,
        stderr,
        exit_code: status.code().unwrap_or(-1),
        truncated,
    })
}

async fn read_limited<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> std::io::Result<Vec<u8>> {
    let mut retained = Vec::with_capacity(limit.min(8192));
    let mut chunk = [0_u8; 8192];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Ok(retained);
        }
        let remaining = limit.saturating_add(4).saturating_sub(retained.len());
        retained.extend_from_slice(&chunk[..read.min(remaining)]);
    }
}

fn kill_process_group(pid: u32) {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const SIGKILL: i32 = 9;
    if let Ok(pid) = i32::try_from(pid) {
        unsafe {
            let _ = kill(-pid, SIGKILL);
        }
    }
}

fn apply_resource_limits(command: &mut tokio::process::Command, policy: &SandboxPolicy) {
    use std::os::unix::process::CommandExt;

    #[repr(C)]
    struct RLimit {
        current: u64,
        maximum: u64,
    }
    unsafe extern "C" {
        fn setrlimit(resource: i32, limits: *const RLimit) -> i32;
    }
    const RLIMIT_CPU: i32 = 0;
    const RLIMIT_AS: i32 = 5;
    let memory = u64::try_from(policy.memory_bytes).unwrap_or(u64::MAX);
    let cpu_seconds = policy
        .timeout_secs
        .saturating_mul(u64::from(policy.cpu_percent))
        .div_ceil(100)
        .max(1);
    unsafe {
        command.as_std_mut().pre_exec(move || {
            let address_space = RLimit {
                current: memory,
                maximum: memory,
            };
            let cpu = RLimit {
                current: cpu_seconds,
                maximum: cpu_seconds.saturating_add(1),
            };
            if setrlimit(RLIMIT_AS, &address_space) != 0 || setrlimit(RLIMIT_CPU, &cpu) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

fn build_profile(policy: &SandboxPolicy, program: &Path) -> String {
    let mut rules = String::from(
        "(version 1)(deny default)(allow process-fork)(allow process-info*)(allow sysctl-read)\
         (allow file-read* (subpath \"/System\") (subpath \"/usr\")\
         (subpath \"/Library\") (subpath \"/private/etc\") (subpath \"/dev\"))\
         (allow file-write* (literal \"/dev/null\"))",
    );
    rules.push_str(&format!(
        "(allow process-exec (literal \"{}\"))",
        escape(program)
    ));
    for path in &policy.readonly_roots {
        rules.push_str(&format!(
            "(allow file-read* (subpath \"{}\"))",
            escape(path)
        ));
    }
    for path in &policy.executable_roots {
        rules.push_str(&format!(
            "(allow process-exec (subpath \"{}\"))",
            escape(path)
        ));
    }
    for path in &policy.writable_roots {
        rules.push_str(&format!(
            "(allow file-read* file-write* (subpath \"{}\"))",
            escape(path)
        ));
    }
    rules.push_str(&format!(
        "(allow file-read* file-write* (subpath \"{}\"))",
        escape(&policy.temp_root)
    ));
    if let NetworkPolicy::HttpsProxyAllowlist { proxy_port, .. } = &policy.network {
        rules.push_str(&format!(
            "(allow network-outbound (remote ip \"localhost:{proxy_port}\"))"
        ));
    }
    rules
}

fn escape(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}
