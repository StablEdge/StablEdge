//! 内核 VT 的两个只读 ioctl（只在 Linux 上编）：`KDGETMODE` 认 VT，`GIO_UNIMAP` 读字体的
//! Unicode 映射表。都不需要特权：在自己的控制终端上调就行。见 `term::vt`。

use std::io::{self, IsTerminal};
use std::os::fd::AsRawFd;

use super::vt::UniPair;

/// `<linux/kd.h>`：取控制台模式（文字 / 图形）。只有内核 VT 认，伪终端返回 ENOTTY。
const KDGETMODE: u32 = 0x4B3B;
/// `<linux/kd.h>`：读当前字体的 Unicode → 字形映射表。
const GIO_UNIMAP: u32 = 0x4B66;

/// 内核 `struct unimapdesc`。
#[repr(C)]
struct UniMapDesc {
    entry_ct: u16,
    entries: *mut UniPair,
}

/// `None` 不是 VT；`Some(None)` 是 VT 但映射表没读到（按只有 ASCII 算）。
pub(super) fn probe() -> Option<Option<Vec<UniPair>>> {
    let out = io::stdout();
    if !out.is_terminal() {
        return None;
    }
    let fd = out.as_raw_fd();
    is_vt(fd).then(|| read_unimap(fd))
}

fn is_vt(fd: libc::c_int) -> bool {
    let mut mode: libc::c_int = 0;
    // SAFETY: KDGETMODE 往第三个参数指向的 int 里写当前模式；`mode` 活到调用结束。
    unsafe { libc::ioctl(fd, KDGETMODE as _, &mut mode as *mut libc::c_int) == 0 }
}

/// 一次 GIO_UNIMAP：内核把总条数写回 `entry_ct`，最多拷 `capacity` 条进 `entries`；
/// 总条数比 `capacity` 多时返回 -1 / ENOMEM。返回（调用是否成功，总条数）。
fn get_unimap(fd: libc::c_int, entries: &mut [UniPair]) -> (bool, Option<u16>) {
    let capacity = u16::try_from(entries.len()).unwrap_or(u16::MAX);
    let mut desc = UniMapDesc {
        entry_ct: capacity,
        entries: if entries.is_empty() {
            std::ptr::null_mut()
        } else {
            entries.as_mut_ptr()
        },
    };
    // SAFETY: `desc.entries` 指向至少 `capacity` 个 `UniPair` 的缓冲（为 0 时内核一条也不拷）；
    // 内核只写这么多条并回写 `entry_ct`。`desc` 和缓冲都活到调用结束。
    let rc = unsafe { libc::ioctl(fd, GIO_UNIMAP as _, &mut desc as *mut UniMapDesc) };
    if rc == 0 {
        return (true, Some(desc.entry_ct));
    }
    let too_small = io::Error::last_os_error().raw_os_error() == Some(libc::ENOMEM);
    (false, too_small.then_some(desc.entry_ct))
}

/// 先传 0 条探出总条数，再按条数分配去读。中途字体被换（条数又变多）或任何一步失败都返回
/// `None`，调用方按只有 ASCII 处理。
fn read_unimap(fd: libc::c_int) -> Option<Vec<UniPair>> {
    let count = match get_unimap(fd, &mut []) {
        (true, _) => return None,
        (false, Some(count)) if count > 0 => count,
        _ => return None,
    };
    let mut entries = vec![UniPair::default(); usize::from(count)];
    let (ok, got) = get_unimap(fd, &mut entries);
    if !ok {
        return None;
    }
    entries.truncate(usize::from(got.unwrap_or(0).min(count)));
    Some(entries)
}
