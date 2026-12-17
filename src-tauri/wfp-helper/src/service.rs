use crate::HelperError;
use std::ffi::OsString;
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::time::Duration;
use windows_service::service::{
    ServiceAccess, ServiceControl, ServiceControlAccept, ServiceErrorControl, ServiceExitCode,
    ServiceInfo, ServiceStartType, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_service::{define_windows_service, service_dispatcher};
use windows_sys::Win32::Foundation::{
    GetLastError, LocalFree, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

pub const SERVICE_NAME: &str = "StablEdgeSkillSandbox";
pub const PIPE_NAME: &str = r"\\.\pipe\stabledge-wfp-service-v1";
const SERVICE_TYPE: ServiceType = ServiceType::OWN_PROCESS;
const PIPE_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)";
const SERVICE_SDDL: &str =
    "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;LCRPLO;;;AU)";

define_windows_service!(ffi_service_main, service_main);

pub fn run_dispatcher() -> Result<(), HelperError> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main).map_err(|_| HelperError::Service)
}

fn service_main(_arguments: Vec<OsString>) {
    let _ = run_service();
}

fn run_service() -> Result<(), HelperError> {
    crate::ledger::cleanup()?;
    let (shutdown_tx, shutdown_rx) = std::sync::mpsc::channel();
    let status_handle = service_control_handler::register(SERVICE_NAME, move |event| match event {
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        ServiceControl::Stop => {
            let _ = shutdown_tx.send(());
            ServiceControlHandlerResult::NoError
        }
        _ => ServiceControlHandlerResult::NotImplemented,
    })
    .map_err(|_| HelperError::Service)?;
    status_handle
        .set_service_status(status(ServiceState::Running, ServiceControlAccept::STOP))
        .map_err(|_| HelperError::Service)?;

    let stopping = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let active = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let last_activity = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(now_millis()));
    let listener_stopping = stopping.clone();
    let listener_active = active.clone();
    let listener_activity = last_activity.clone();
    let listener = std::thread::spawn(move || {
        while !listener_stopping.load(std::sync::atomic::Ordering::SeqCst) {
            let Ok(stream) = create_pipe() else {
                break;
            };
            if listener_stopping.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            listener_active.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            listener_activity.store(now_millis(), std::sync::atomic::Ordering::SeqCst);
            let worker_active = listener_active.clone();
            let worker_activity = listener_activity.clone();
            std::thread::spawn(move || {
                let _ = crate::serve_service(stream, authorize_host);
                worker_activity.store(now_millis(), std::sync::atomic::Ordering::SeqCst);
                worker_active.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            });
        }
    });
    let mut stop_requested = false;
    loop {
        if shutdown_rx.try_recv().is_ok() {
            stop_requested = true;
            stopping.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(PIPE_NAME);
        }
        if stop_requested && active.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            break;
        }
        let idle =
            now_millis().saturating_sub(last_activity.load(std::sync::atomic::Ordering::SeqCst));
        if !stop_requested
            && active.load(std::sync::atomic::Ordering::SeqCst) == 0
            && idle >= 30_000
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    stopping.store(true, std::sync::atomic::Ordering::SeqCst);
    let _ = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(PIPE_NAME);
    let _ = listener.join();

    status_handle
        .set_service_status(status(ServiceState::Stopped, ServiceControlAccept::empty()))
        .map_err(|_| HelperError::Service)
}

pub fn install() -> Result<(), HelperError> {
    let _ = crate::ledger::cleanup();
    let manager = ServiceManager::local_computer(
        None::<&str>,
        ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE,
    )
    .map_err(|_| HelperError::Service)?;
    let executable_path = std::env::current_exe()?;
    let info = ServiceInfo {
        name: SERVICE_NAME.into(),
        display_name: "StablEdge Skill Sandbox Network Helper".into(),
        service_type: SERVICE_TYPE,
        start_type: ServiceStartType::OnDemand,
        error_control: ServiceErrorControl::Normal,
        executable_path,
        launch_arguments: vec!["--service".into()],
        dependencies: vec![],
        account_name: None,
        account_password: None,
    };
    let service = manager
        .create_service(
            &info,
            ServiceAccess::CHANGE_CONFIG | ServiceAccess::QUERY_STATUS,
        )
        .map_err(|_| HelperError::Service)?;
    service
        .set_description("Constrained WFP lease broker for StablEdge Skill scripts")
        .map_err(|_| HelperError::Service)?;
    drop(service);
    set_service_dacl()
}

pub fn uninstall() -> Result<(), HelperError> {
    let _ = crate::ledger::cleanup();
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .map_err(|_| HelperError::Service)?;
    let service = manager
        .open_service(
            SERVICE_NAME,
            ServiceAccess::QUERY_STATUS | ServiceAccess::STOP | ServiceAccess::DELETE,
        )
        .map_err(|_| HelperError::Service)?;
    service.delete().map_err(|_| HelperError::Service)?;
    if service
        .query_status()
        .map_err(|_| HelperError::Service)?
        .current_state
        != ServiceState::Stopped
    {
        let _ = service.stop();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while std::time::Instant::now() < deadline {
            if service
                .query_status()
                .is_ok_and(|status| status.current_state == ServiceState::Stopped)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    Ok(())
}

pub fn repair() -> Result<(), HelperError> {
    let _ = uninstall();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match install() {
            Ok(()) => return Ok(()),
            Err(_) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(250));
            }
            Err(error) => return Err(error),
        }
    }
}

fn create_pipe() -> Result<std::fs::File, HelperError> {
    let mut descriptor = null_mut();
    let sddl = wide(PIPE_SDDL);
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    };
    if ok == 0 {
        return Err(HelperError::Service);
    }
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let pipe_name = wide(PIPE_NAME);
    let handle = unsafe {
        CreateNamedPipeW(
            pipe_name.as_ptr(),
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            16,
            4096,
            4096,
            30_000,
            &attributes,
        )
    };
    unsafe {
        LocalFree(descriptor);
    }
    if handle == INVALID_HANDLE_VALUE {
        return Err(HelperError::Service);
    }
    let connected = unsafe { ConnectNamedPipe(handle, null_mut()) };
    if connected == 0 && unsafe { GetLastError() } != ERROR_PIPE_CONNECTED {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
        return Err(HelperError::Service);
    }
    Ok(unsafe { std::fs::File::from_raw_handle(handle) })
}

fn authorize_host(pid: u32) -> bool {
    let Some(path) = process_path(pid) else {
        return false;
    };
    let Ok(helper) = std::env::current_exe() else {
        return false;
    };
    let Some(install_dir) = helper.parent() else {
        return false;
    };
    let expected_location = path.parent() == Some(install_dir)
        && path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("agent-desktop.exe"));
    if cfg!(debug_assertions) {
        return expected_location;
    }
    let signers_match = matches!(
        (signer_thumbprint(&path), signer_thumbprint(&helper)),
        (Some(host), Some(helper)) if host == helper
    );
    expected_location && verify_authenticode(&path) && verify_authenticode(&helper) && signers_match
}

fn process_path(pid: u32) -> Option<PathBuf> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut buffer = vec![0_u16; 32_768];
    let mut size = buffer.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size) };
    unsafe {
        windows_sys::Win32::Foundation::CloseHandle(process);
    }
    (ok != 0).then(|| PathBuf::from(String::from_utf16_lossy(&buffer[..size as usize])))
}

fn verify_authenticode(path: &Path) -> bool {
    use windows_sys::Win32::Security::WinTrust::{
        WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
        WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOKE_NONE,
        WTD_SAFER_FLAG, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
    };

    let path = wide(&path.to_string_lossy());
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: path.as_ptr(),
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_SAFER_FLAG | WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let result = unsafe {
        WinVerifyTrust(
            null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        )
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    unsafe {
        WinVerifyTrust(
            null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
    }
    result == 0
}

fn signer_thumbprint(path: &Path) -> Option<String> {
    let system_root = std::env::var_os("SystemRoot")?;
    let powershell = Path::new(&system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let output = std::process::Command::new(powershell)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(Get-AuthenticodeSignature -LiteralPath $args[0]).SignerCertificate.Thumbprint",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!value.is_empty()).then_some(value)
}

fn set_service_dacl() -> Result<(), HelperError> {
    let system_root = std::env::var_os("SystemRoot").ok_or(HelperError::Service)?;
    let sc = Path::new(&system_root).join("System32").join("sc.exe");
    let status = std::process::Command::new(sc)
        .args(["sdset", SERVICE_NAME, SERVICE_SDDL])
        .status()?;
    status.success().then_some(()).ok_or(HelperError::Service)
}

fn status(state: ServiceState, accepted: ServiceControlAccept) -> ServiceStatus {
    ServiceStatus {
        service_type: SERVICE_TYPE,
        current_state: state,
        controls_accepted: accepted,
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::default(),
        process_id: None,
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_protocol_names_are_fixed() {
        assert_eq!(SERVICE_NAME, "StablEdgeSkillSandbox");
        assert_eq!(PIPE_NAME, r"\\.\pipe\stabledge-wfp-service-v1");
        assert!(!SERVICE_SDDL.contains(";;;WD"));
    }
}
