//! `no_window` 的取值以 windows-sys 的系统常量为准核对，防止手写的十六进制值漂移。

use super::{windows_creation_flags, CREATE_SUSPENDED};
use windows_sys::Win32::System::Threading::{
    CREATE_NEW_CONSOLE, CREATE_NO_WINDOW, CREATE_SUSPENDED as SYS_CREATE_SUSPENDED,
    DETACHED_PROCESS,
};

#[test]
fn raw_creation_flags_are_create_no_window() {
    assert_eq!(windows_creation_flags(), CREATE_NO_WINDOW);
}

#[test]
fn raw_creation_flags_keep_the_stdio_pipes_attached() {
    // 与 DETACHED_PROCESS / CREATE_NEW_CONSOLE 混用时 CREATE_NO_WINDOW 被忽略，插件的 stdio 管道也会断。
    assert_eq!(
        windows_creation_flags() & (DETACHED_PROCESS | CREATE_NEW_CONSOLE),
        0
    );
}

#[test]
fn suspended_variant_uses_the_system_suspended_flag() {
    assert_eq!(CREATE_SUSPENDED, SYS_CREATE_SUSPENDED);
}
