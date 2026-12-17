use crate::{valid_appcontainer_sid, valid_profile_name, HelperError};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Entry {
    profile_name: String,
    sid: String,
}

pub fn add(profile_name: &str, sid: &str) -> Result<(), HelperError> {
    let mut entries = load()?;
    let entry = Entry {
        profile_name: profile_name.into(),
        sid: sid.into(),
    };
    if !entries.contains(&entry) {
        entries.push(entry);
    }
    save(&entries)
}

pub fn remove(profile_name: &str, sid: &str) -> Result<(), HelperError> {
    let mut entries = load()?;
    entries.retain(|entry| entry.profile_name != profile_name || entry.sid != sid);
    save(&entries)
}

pub fn cleanup() -> Result<(), HelperError> {
    let entries = load()?;
    for entry in &entries {
        if trusted(entry) {
            let sid = rappct::AppContainerSid::from_sddl(&entry.sid);
            let _ = rappct::net::remove_loopback_exemption(&sid);
        }
    }
    save(&[])
}

fn trusted(entry: &Entry) -> bool {
    valid_profile_name(&entry.profile_name)
        && valid_appcontainer_sid(&entry.sid)
        && rappct::derive_sid_from_name(&entry.profile_name)
            .is_ok_and(|derived| derived.as_string() == entry.sid)
}

fn load() -> Result<Vec<Entry>, HelperError> {
    let path = path()?;
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let entries: Vec<Entry> = serde_json::from_slice(&bytes)?;
    Ok(entries.into_iter().filter(trusted).collect())
}

fn save(entries: &[Entry]) -> Result<(), HelperError> {
    let path = path()?;
    let parent = path.parent().ok_or(HelperError::Service)?;
    std::fs::create_dir_all(parent)?;
    #[cfg(windows)]
    secure_parent(parent)?;
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, serde_json::to_vec(entries)?)?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let source: Vec<u16> = temporary
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let destination: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let ok = unsafe {
            MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    {
        if path.exists() {
            std::fs::remove_file(&path)?;
        }
        std::fs::rename(temporary, path)?;
    }
    Ok(())
}

#[cfg(windows)]
fn secure_parent(path: &std::path::Path) -> Result<(), HelperError> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW,
        SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION,
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    if std::fs::symlink_metadata(path)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(HelperError::Service);
    }
    let sddl: Vec<u16> = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut descriptor = std::ptr::null_mut();
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if converted == 0 || descriptor.is_null() {
        return Err(HelperError::Service);
    }
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let extracted =
        unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted) };
    let mut wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = if extracted == 0 || present == 0 || dacl.is_null() {
        1
    } else {
        unsafe {
            SetNamedSecurityInfoW(
                wide_path.as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                dacl,
                std::ptr::null_mut(),
            )
        }
    };
    unsafe {
        LocalFree(descriptor.cast());
    }
    if result == 0 {
        Ok(())
    } else {
        Err(HelperError::Service)
    }
}

fn path() -> Result<PathBuf, HelperError> {
    #[cfg(windows)]
    let root = {
        use std::os::windows::ffi::OsStringExt;
        use windows_sys::Win32::System::Com::CoTaskMemFree;
        use windows_sys::Win32::UI::Shell::{
            FOLDERID_ProgramData, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
        };
        let mut raw = std::ptr::null_mut();
        let result = unsafe {
            SHGetKnownFolderPath(
                &FOLDERID_ProgramData,
                KF_FLAG_DEFAULT as u32,
                std::ptr::null_mut(),
                &mut raw,
            )
        };
        if result != 0 || raw.is_null() {
            return Err(HelperError::Service);
        }
        let len = unsafe {
            let mut len = 0;
            while *raw.add(len) != 0 {
                len += 1;
            }
            len
        };
        let value = std::ffi::OsString::from_wide(unsafe { std::slice::from_raw_parts(raw, len) });
        unsafe {
            CoTaskMemFree(raw.cast());
        }
        PathBuf::from(value)
    };
    #[cfg(not(windows))]
    let root = std::env::temp_dir();
    Ok(root
        .join("StablEdge")
        .join("skill-sandbox-network-leases-v1.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ledger_rejects_sid_not_derived_from_profile() {
        assert!(!trusted(&Entry {
            profile_name: "stabledge.skill-script.00000000000000000000000000000000".into(),
            sid: "S-1-15-2-123".into(),
        }));
    }
}
