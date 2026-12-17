//! 一建出来就只给本用户和 SYSTEM 的目录与文件：安全描述符在创建调用里直接带上，
//! 不存在「先按默认权限建好、再收紧」的空档。

use std::fs::File;
use std::io;
use std::mem::size_of;
use std::os::windows::io::FromRawHandle;
use std::path::Path;

use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Security::{
    ACE_FLAGS, CONTAINER_INHERIT_ACE, OBJECT_INHERIT_ACE, SECURITY_ATTRIBUTES,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateDirectoryW, CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ,
    FILE_GENERIC_WRITE,
};

use super::check::verify_dir;
use super::descriptor::{Descriptor, Grant, Sid};
use super::wide_path;

/// 目录上的允许项要传给里面新建的文件和子目录。
const DIR_ACE_FLAGS: ACE_FLAGS = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
/// 文件上的允许项不需要继承标志。
const FILE_ACE_FLAGS: ACE_FLAGS = 0;
/// 新建文件时要的权限：读写，外加 `READ_CONTROL`（已含在 FILE_GENERIC_READ 里）供核对。
const FILE_ACCESS: u32 = FILE_GENERIC_READ | FILE_GENERIC_WRITE;
/// 写临时文件期间不让别的句柄打开它。
const EXCLUSIVE_SHARE: u32 = 0;
/// 新句柄不传给子进程。
const NOT_INHERITABLE: i32 = 0;

/// 只给本用户和 SYSTEM 的描述符；`flags` 决定允许项要不要往下传。
fn owner_only(flags: ACE_FLAGS) -> io::Result<Descriptor> {
    let user = Sid::current_user()?;
    let system = Sid::local_system()?;
    let grants = [
        Grant { sid: &user, flags },
        Grant {
            sid: &system,
            flags,
        },
    ];
    Descriptor::build(&user, &grants)
}

fn attributes(descriptor: &Descriptor) -> SECURITY_ATTRIBUTES {
    SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.as_ptr(),
        bInheritHandle: NOT_INHERITABLE,
    }
}

/// 建凭据目录（上层目录按默认权限补齐）。已经存在时不改它，只核对；核对不过就报错。
pub(crate) fn create_private_dir(path: &Path) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let descriptor = owner_only(DIR_ACE_FLAGS)?;
    let security = attributes(&descriptor);
    let wide = wide_path(path);
    // SAFETY: `wide` 以 NUL 结尾；`security` 及其指向的描述符在调用期间存活。
    if unsafe { CreateDirectoryW(wide.as_ptr(), &security) } != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == i32::try_from(ERROR_ALREADY_EXISTS).ok() {
        return verify_dir(path);
    }
    Err(error)
}

/// 新建一个文件（已存在就失败，同 `create_new`），返回可读写的句柄。
pub(crate) fn create_private_file(path: &Path) -> io::Result<File> {
    let descriptor = owner_only(FILE_ACE_FLAGS)?;
    let security = attributes(&descriptor);
    let wide = wide_path(path);
    // SAFETY: `wide` 以 NUL 结尾；`security` 及其指向的描述符在调用期间存活；不用模板文件。
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_ACCESS,
            EXCLUSIVE_SHARE,
            &security,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `handle` 是刚打开的有效文件句柄，所有权交给 `File`，由它负责关闭。
    Ok(unsafe { File::from_raw_handle(handle) })
}
