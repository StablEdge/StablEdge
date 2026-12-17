//! WFP helper 进程身份校验：命名管道对端 PID → 映像路径 → Authenticode 与签名者指纹比对。

use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

use super::super::SandboxError;
use super::{resolve_helper_path, wide};

pub(super) fn verify_service_process(stream: &std::fs::File) -> Result<(), SandboxError> {
    use std::os::windows::io::AsRawHandle;
    let mut pid = 0;
    let ok = unsafe { GetNamedPipeServerProcessId(stream.as_raw_handle().cast(), &mut pid) };
    if ok == 0 {
        return Err(SandboxError::Unavailable);
    }
    let actual = process_path(pid).ok_or(SandboxError::Unavailable)?;
    let expected = resolve_helper_path().ok_or(SandboxError::Unavailable)?;
    if actual != expected || !helper_is_trusted(&actual) {
        return Err(SandboxError::Unavailable);
    }
    Ok(())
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
        CloseHandle(process);
    }
    (ok != 0).then(|| PathBuf::from(String::from_utf16_lossy(&buffer[..size as usize])))
}

pub(super) fn helper_is_trusted(path: &Path) -> bool {
    if cfg!(debug_assertions) {
        return true;
    }
    let Ok(host) = std::env::current_exe() else {
        return false;
    };
    let signers_match = matches!(
        (signer_thumbprint(path), signer_thumbprint(&host)),
        (Some(helper), Some(host)) if helper == host
    );
    verify_authenticode(path) && verify_authenticode(&host) && signers_match
}

fn verify_authenticode(path: &Path) -> bool {
    use windows_sys::Win32::Security::WinTrust::{
        WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
        WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOKE_NONE,
        WTD_SAFER_FLAG, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
    };

    let path = wide(path.as_os_str());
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
    // 宿主是 GUI 进程，powershell.exe 不隐藏控制台就会闪一个窗口。
    let output = crate::process::no_window::std_command(powershell)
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
