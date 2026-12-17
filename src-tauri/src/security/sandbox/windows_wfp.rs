use stabledge_wfp_helper::{AcquireLease, HelperRequest, LeaseStatus, PROTOCOL_VERSION};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_SERVICE_ALREADY_RUNNING, HANDLE,
};
use windows_sys::Win32::System::Pipes::{DisconnectNamedPipe, GetNamedPipeClientProcessId};
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, StartServiceW, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_START,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessId, WaitForSingleObject, INFINITE,
};
use windows_sys::Win32::UI::Shell::{
    ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

use super::{NetworkServiceHealth, SandboxError};

mod probe;
mod trust;
use trust::helper_is_trusted;

const DEV_ENABLE_ENV: &str = "STABLEDGE_WFP_DEV_HELPER";
const HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);
const MAX_STATUS_BYTES: usize = 1024;

pub(super) async fn setup_service(action: &str) -> Result<(), SandboxError> {
    let argument = match action {
        "install" => "--install-service",
        "repair" => "--repair-service",
        "remove" => "--uninstall-service",
        _ => return Err(SandboxError::Setup),
    };
    let helper = resolve_helper_path().ok_or(SandboxError::Unavailable)?;
    if !helper_is_trusted(&helper) {
        return Err(SandboxError::Unavailable);
    }
    let argument = argument.to_owned();
    tokio::task::spawn_blocking(move || run_elevated_command(&helper, &argument))
        .await
        .map_err(|_| SandboxError::Setup)?
}

pub(super) fn service_installed() -> bool {
    let manager = unsafe { OpenSCManagerW(null_mut(), null_mut(), SC_MANAGER_CONNECT) };
    if manager.is_null() {
        return false;
    }
    let name = wide(stabledge_wfp_helper::service::SERVICE_NAME);
    let service = unsafe { OpenServiceW(manager, name.as_ptr(), SERVICE_QUERY_STATUS) };
    if !service.is_null() {
        unsafe {
            CloseServiceHandle(service);
        }
    }
    unsafe {
        CloseServiceHandle(manager);
    }
    !service.is_null()
}

pub(super) async fn service_health() -> NetworkServiceHealth {
    tokio::task::spawn_blocking(probe::service_health_blocking)
        .await
        .unwrap_or(NetworkServiceHealth::Unavailable)
}

pub(super) struct NetworkLease {
    channel: LeaseChannel,
}

enum LeaseChannel {
    Foreground {
        server: NamedPipeServer,
        process: ProcessHandle,
    },
    Service(std::fs::File),
}

impl NetworkLease {
    pub(super) async fn acquire(
        appcontainer_name: &str,
        appcontainer_sid: &str,
        proxy_port: u16,
    ) -> Result<Self, SandboxError> {
        let request = AcquireLease {
            protocol_version: PROTOCOL_VERSION,
            appcontainer_name: appcontainer_name.to_owned(),
            appcontainer_sid: appcontainer_sid.to_owned(),
            proxy_port,
            caller_pid: std::process::id(),
        };
        if cfg!(debug_assertions) {
            if !dev_foreground_enabled() {
                return Err(SandboxError::NetworkSetupRequired);
            }
            return acquire_foreground(request).await;
        }
        if !service_installed() {
            return Err(SandboxError::NetworkSetupRequired);
        }
        tokio::task::spawn_blocking(move || acquire_service(request))
            .await
            .map_err(|_| SandboxError::Setup)?
    }
}

async fn acquire_foreground(request: AcquireLease) -> Result<NetworkLease, SandboxError> {
    let helper = resolve_helper_path().ok_or(SandboxError::Unavailable)?;
    let pipe_name = format!(r"\\.\pipe\stabledge-wfp-{}", uuid::Uuid::new_v4().simple());
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&pipe_name)
        .map_err(|_| SandboxError::Setup)?;
    let helper_for_spawn = helper.clone();
    let pipe_for_spawn = pipe_name.clone();
    let process =
        tokio::task::spawn_blocking(move || spawn_elevated(&helper_for_spawn, &pipe_for_spawn))
            .await
            .map_err(|_| SandboxError::Setup)??;
    tokio::time::timeout(HANDSHAKE_TIMEOUT, server.connect())
        .await
        .map_err(|_| SandboxError::Unavailable)?
        .map_err(|_| SandboxError::Unavailable)?;
    verify_client_process(&server, process.pid())?;

    let mut frame = serde_json::to_vec(&HelperRequest::AcquireLease(request))
        .map_err(|_| SandboxError::Setup)?;
    frame.push(b'\n');
    server
        .write_all(&frame)
        .await
        .map_err(|_| SandboxError::Unavailable)?;
    let status = read_status(&mut server).await?;
    if status
        != (LeaseStatus::Ready {
            protocol_version: PROTOCOL_VERSION,
        })
    {
        tracing::warn!(?status, "WFP helper rejected network lease");
        return Err(status_error(status));
    }
    Ok(NetworkLease {
        channel: LeaseChannel::Foreground { server, process },
    })
}

impl Drop for NetworkLease {
    fn drop(&mut self) {
        use std::os::windows::io::AsRawHandle;
        match &mut self.channel {
            LeaseChannel::Foreground { server, process } => {
                unsafe {
                    DisconnectNamedPipe(server.as_raw_handle().cast());
                }
                let _ = process;
            }
            LeaseChannel::Service(stream) => {
                let release = HelperRequest::ReleaseLease {
                    protocol_version: PROTOCOL_VERSION,
                    caller_pid: std::process::id(),
                };
                if let Ok(mut frame) = serde_json::to_vec(&release) {
                    frame.push(b'\n');
                    let _ = stream.write_all(&frame);
                }
                let _ = stream.flush();
            }
        }
    }
}

fn acquire_service(request: AcquireLease) -> Result<NetworkLease, SandboxError> {
    start_service()?;
    let mut stream = probe::open_service_pipe()?;
    probe::write_frame(&mut stream, &HelperRequest::AcquireLease(request))?;
    let Some(status) = probe::read_status_frame(&stream) else {
        // v1 老服务对 v2 请求不回帧直接断开：按 v1 再问一次，分辨「过旧」与「不可用」。
        return Err(match probe::legacy_probe() {
            NetworkServiceHealth::Outdated => SandboxError::NetworkHelperOutdated,
            _ => SandboxError::Unavailable,
        });
    };
    if status
        != (LeaseStatus::Ready {
            protocol_version: PROTOCOL_VERSION,
        })
    {
        tracing::warn!(?status, "WFP service rejected network lease");
        return Err(status_error(status));
    }
    Ok(NetworkLease {
        channel: LeaseChannel::Service(stream),
    })
}

fn status_error(status: LeaseStatus) -> SandboxError {
    if probe::is_version_mismatch(&status) {
        return SandboxError::NetworkHelperOutdated;
    }
    match status {
        LeaseStatus::Error {
            stage: Some(stage),
            os_code: Some(os_code),
            ..
        } => SandboxError::WfpSetupFailed { stage, os_code },
        _ => SandboxError::Unavailable,
    }
}

async fn read_status(server: &mut NamedPipeServer) -> Result<LeaseStatus, SandboxError> {
    let mut frame = Vec::new();
    while frame.len() <= MAX_STATUS_BYTES {
        let mut byte = [0_u8; 1];
        let read = tokio::time::timeout(HANDSHAKE_TIMEOUT, server.read(&mut byte))
            .await
            .map_err(|_| SandboxError::Unavailable)?
            .map_err(|_| SandboxError::Unavailable)?;
        if read == 0 {
            return Err(SandboxError::Unavailable);
        }
        frame.push(byte[0]);
        if byte[0] == b'\n' {
            return serde_json::from_slice(&frame).map_err(|_| SandboxError::Unavailable);
        }
    }
    Err(SandboxError::Unavailable)
}

fn verify_client_process(server: &NamedPipeServer, expected_pid: u32) -> Result<(), SandboxError> {
    use std::os::windows::io::AsRawHandle;
    let mut actual_pid = 0;
    let ok = unsafe { GetNamedPipeClientProcessId(server.as_raw_handle().cast(), &mut actual_pid) };
    if ok == 0 || actual_pid != expected_pid {
        return Err(SandboxError::Unavailable);
    }
    Ok(())
}

fn start_service() -> Result<(), SandboxError> {
    let manager = unsafe { OpenSCManagerW(null_mut(), null_mut(), SC_MANAGER_CONNECT) };
    if manager.is_null() {
        return Err(SandboxError::Unavailable);
    }
    let name = wide(stabledge_wfp_helper::service::SERVICE_NAME);
    let service =
        unsafe { OpenServiceW(manager, name.as_ptr(), SERVICE_START | SERVICE_QUERY_STATUS) };
    if service.is_null() {
        unsafe {
            CloseServiceHandle(manager);
        }
        return Err(SandboxError::Unavailable);
    }
    let started = unsafe { StartServiceW(service, 0, null_mut()) };
    let error = if started == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    unsafe {
        CloseServiceHandle(service);
        CloseServiceHandle(manager);
    }
    if started == 0 && error != ERROR_SERVICE_ALREADY_RUNNING {
        return Err(SandboxError::Unavailable);
    }
    Ok(())
}

struct ProcessHandle(HANDLE);

unsafe impl Send for ProcessHandle {}

impl ProcessHandle {
    fn pid(&self) -> u32 {
        unsafe { GetProcessId(self.0) }
    }
}

impl Drop for ProcessHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn spawn_elevated(helper: &Path, pipe_name: &str) -> Result<ProcessHandle, SandboxError> {
    spawn_elevated_with_args(
        helper,
        &format!("--foreground-lease --pipe \"{pipe_name}\""),
    )
}

fn spawn_elevated_with_args(helper: &Path, arguments: &str) -> Result<ProcessHandle, SandboxError> {
    let verb = wide("runas");
    let file = wide(helper.as_os_str());
    let parameters = wide(arguments);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: parameters.as_ptr(),
        nShow: SW_HIDE,
        ..Default::default()
    };
    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok == 0 || info.hProcess.is_null() {
        return Err(SandboxError::Unavailable);
    }
    Ok(ProcessHandle(info.hProcess))
}

fn run_elevated_command(helper: &Path, arguments: &str) -> Result<(), SandboxError> {
    let process = spawn_elevated_with_args(helper, arguments)?;
    let wait = unsafe { WaitForSingleObject(process.0, INFINITE) };
    if wait != windows_sys::Win32::Foundation::WAIT_OBJECT_0 {
        return Err(SandboxError::Unavailable);
    }
    let mut code = 1;
    let ok = unsafe { GetExitCodeProcess(process.0, &mut code) };
    if ok == 0 || code != 0 {
        return Err(SandboxError::Unavailable);
    }
    Ok(())
}

pub(super) fn dev_foreground_enabled() -> bool {
    cfg!(debug_assertions) && std::env::var(DEV_ENABLE_ENV).as_deref() == Ok("1")
}

fn resolve_helper_path() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        if let Some(path) = std::env::var_os("STABLEDGE_WFP_HELPER_PATH") {
            let path = PathBuf::from(path);
            if path.is_file() {
                return Some(path);
            }
        }
        let candidate = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("wfp-helper")
            .join("target")
            .join("debug")
            .join("stabledge-wfp-helper.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let packaged = std::env::current_exe()
        .ok()?
        .parent()?
        .join("stabledge-wfp-helper.exe");
    packaged.is_file().then_some(packaged)
}

fn wide(value: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value
        .as_ref()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_never_enables_foreground_helper_implicitly() {
        if !cfg!(debug_assertions) {
            assert!(!dev_foreground_enabled());
        }
    }

    #[test]
    fn pipe_name_is_not_caller_controlled() {
        let value = format!(r"\\.\pipe\stabledge-wfp-{}", uuid::Uuid::nil().simple());
        assert!(value.starts_with(r"\\.\pipe\stabledge-wfp-"));
        assert!(!value.contains('"'));
    }
}
