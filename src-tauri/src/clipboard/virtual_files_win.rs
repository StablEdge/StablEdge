//! Windows：经 OLE 剪贴板的 `IDataObject` 读虚拟文件。
//!
//! 只有 `OleGetClipboard` 拿到的数据对象能按索引（`lindex`）取 `FileContents`；Win32
//! `GetClipboardData` 只能拿到第一项，也拿不到 IStream 介质。OLE 要求调用线程先
//! `OleInitialize`（STA），所以每次读取单开一条短命线程，读完配对 `OleUninitialize`，
//! 不改动 tokio 阻塞线程池里线程的 COM 状态。

use super::constants::DESCRIPTOR_MAX_BYTES;
use super::types::{VirtualPasteSkipReason, VirtualRead};
use super::virtual_files::{
    parse_file_group_descriptor, plan_virtual_files, read_capped, trim_to_declared,
    DescriptorEntry, PlannedFile, VirtualPasteLimits,
};
use std::io::{self, Read};
use std::time::Duration;
use windows::core::PCWSTR;
use windows::Win32::Foundation::S_OK;
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    IDataObject, IStream, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STREAM_SEEK_SET, TYMED_HGLOBAL,
    TYMED_ISTREAM,
};
use windows::Win32::System::Ole::{
    OleGetClipboard, OleInitialize, OleUninitialize, ReleaseStgMedium,
};
use windows::Win32::UI::Shell::{CFSTR_FILECONTENTS, CFSTR_FILEDESCRIPTORW};

const READER_THREAD_NAME: &str = "clipboard-virtual-files";
/// 剪贴板可能正被别的进程占着：短暂重试几次（与 CF_HDROP 读取同一口径）。
const OPEN_RETRIES: usize = 5;
const OPEN_RETRY_DELAY: Duration = Duration::from_millis(20);
/// `lindex = -1`：描述本身不分项。
const WHOLE_ITEM_INDEX: i32 = -1;

pub(super) fn read_virtual_files<T, F>(sink: F) -> io::Result<VirtualRead<T>>
where
    T: Send + 'static,
    F: FnMut(&str, Vec<u8>) -> Result<T, ()> + Send + 'static,
{
    std::thread::Builder::new()
        .name(READER_THREAD_NAME.to_owned())
        .spawn(move || read_on_ole_thread(sink))?
        .join()
        .map_err(|_| io::Error::other("clipboard reader thread panicked"))?
}

fn read_on_ole_thread<T, F>(sink: F) -> io::Result<VirtualRead<T>>
where
    F: FnMut(&str, Vec<u8>) -> Result<T, ()>,
{
    // SAFETY: 本线程是新建的，只在这里初始化一次 OLE（STA），读完即配对 OleUninitialize。
    unsafe { OleInitialize(None) }.map_err(|error| win_err("OleInitialize", &error))?;
    // 所有 COM 对象都在 read_with_ole 内创建并释放，返回值里只有 sink 产出的记录。
    let result = read_with_ole(sink);
    // SAFETY: 与上面成功的 OleInitialize 配对。
    unsafe { OleUninitialize() };
    result
}

fn read_with_ole<T, F>(mut sink: F) -> io::Result<VirtualRead<T>>
where
    F: FnMut(&str, Vec<u8>) -> Result<T, ()>,
{
    let descriptor_cf = register_format(CFSTR_FILEDESCRIPTORW)?;
    let contents_cf = register_format(CFSTR_FILECONTENTS)?;
    let data = open_clipboard()?;
    let descriptor_fmt = format_etc(descriptor_cf, WHOLE_ITEM_INDEX, TYMED_HGLOBAL.0 as u32);
    // SAFETY: data 是本线程拿到的有效 IDataObject，descriptor_fmt 在调用期间有效。
    if unsafe { data.QueryGetData(&descriptor_fmt) } != S_OK {
        return Ok(VirtualRead::absent());
    }
    let mut read = VirtualRead {
        found: true,
        items: Vec::new(),
        skipped: Vec::new(),
    };
    let Some(entries) = read_descriptor(&data, &descriptor_fmt) else {
        read.skipped.push(VirtualPasteSkipReason::Unreadable);
        return Ok(read);
    };
    let limits = VirtualPasteLimits::DEFAULT;
    let plan = plan_virtual_files(&entries, &limits);
    read.skipped.extend(plan.skipped);
    let mut used = 0u64;
    for file in plan.accepted {
        let Some(cap) = limits.next_read_cap(used) else {
            read.skipped.push(VirtualPasteSkipReason::TooLarge);
            continue;
        };
        match read_contents(&data, contents_cf, &file, cap) {
            Ok(MediumRead::Bytes(bytes)) => {
                used = used.saturating_add(bytes.len() as u64);
                match sink(&file.name, bytes) {
                    Ok(item) => read.items.push(item),
                    Err(()) => read.skipped.push(VirtualPasteSkipReason::Unreadable),
                }
            }
            Ok(MediumRead::TooLarge) => read.skipped.push(VirtualPasteSkipReason::TooLarge),
            Ok(MediumRead::Unsupported) => read.skipped.push(VirtualPasteSkipReason::Unsupported),
            Err(error) => {
                // 只记索引与系统错误，不记文件名。
                tracing::warn!(index = file.index, %error, "virtual clipboard file unreadable");
                read.skipped.push(VirtualPasteSkipReason::Unreadable);
            }
        }
    }
    Ok(read)
}

fn win_err(context: &str, error: &windows::core::Error) -> io::Error {
    io::Error::other(format!("{context}: {:?}", error.code()))
}

fn register_format(name: PCWSTR) -> io::Result<u16> {
    // SAFETY: name 是 windows crate 提供的静态、以 NUL 结尾的宽字符串常量。
    let id = unsafe { windows_sys::Win32::System::DataExchange::RegisterClipboardFormatW(name.0) };
    u16::try_from(id)
        .ok()
        .filter(|id| *id != 0)
        .ok_or_else(|| io::Error::other("RegisterClipboardFormatW failed"))
}

fn open_clipboard() -> io::Result<IDataObject> {
    let mut attempt = 1;
    loop {
        // SAFETY: 本线程已 OleInitialize。
        match unsafe { OleGetClipboard() } {
            Ok(data) => return Ok(data),
            Err(error) if attempt >= OPEN_RETRIES => {
                return Err(win_err("OleGetClipboard", &error))
            }
            Err(_) => attempt += 1,
        }
        std::thread::sleep(OPEN_RETRY_DELAY);
    }
}

fn format_etc(cf: u16, lindex: i32, tymed: u32) -> FORMATETC {
    FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex,
        tymed,
    }
}

/// 拿到的介质；离开作用域时 `ReleaseStgMedium`（按 `pUnkForRelease` 决定谁来释放）。
struct Medium(STGMEDIUM);

impl Drop for Medium {
    fn drop(&mut self) {
        // SAFETY: self.0 来自成功的 IDataObject::GetData，且只在这里释放一次。
        unsafe { ReleaseStgMedium(&mut self.0) };
    }
}

fn get_data(data: &IDataObject, fmt: &FORMATETC) -> io::Result<Medium> {
    // SAFETY: data 是有效 IDataObject，fmt 在调用期间有效；返回的介质交给 Medium 管理。
    unsafe { data.GetData(fmt) }
        .map(Medium)
        .map_err(|error| win_err("IDataObject::GetData", &error))
}

enum MediumRead {
    Bytes(Vec<u8>),
    TooLarge,
    Unsupported,
}

fn read_descriptor(data: &IDataObject, fmt: &FORMATETC) -> Option<Vec<DescriptorEntry>> {
    let raw = match get_data(data, fmt)
        .and_then(|medium| read_medium(&medium, DESCRIPTOR_MAX_BYTES, None))
    {
        Ok(MediumRead::Bytes(raw)) => raw,
        Ok(_) => return None,
        Err(error) => {
            tracing::warn!(%error, "virtual clipboard descriptor unreadable");
            return None;
        }
    };
    parse_file_group_descriptor(&raw).ok()
}

fn read_contents(
    data: &IDataObject,
    contents_cf: u16,
    file: &PlannedFile,
    cap: u64,
) -> io::Result<MediumRead> {
    let lindex = i32::try_from(file.index).map_err(io::Error::other)?;
    let tymed = (TYMED_ISTREAM.0 | TYMED_HGLOBAL.0) as u32;
    let medium = get_data(data, &format_etc(contents_cf, lindex, tymed))?;
    read_medium(&medium, cap, file.declared_size)
}

fn read_medium(medium: &Medium, cap: u64, declared_size: Option<u64>) -> io::Result<MediumRead> {
    let tymed = medium.0.tymed;
    let bytes = if tymed == TYMED_ISTREAM.0 as u32 {
        // SAFETY: tymed 指明联合体里放的是 pstm；只借用，释放仍归 Medium。
        let slot: &Option<IStream> = unsafe { &medium.0.u.pstm };
        let stream = slot
            .as_ref()
            .ok_or_else(|| io::Error::other("FileContents IStream is null"))?;
        // 有的来源给的流指针不在开头；不可寻址的流 Seek 会失败，从当前位置读即可。
        // SAFETY: stream 是有效 IStream。
        let _ = unsafe { stream.Seek(0, STREAM_SEEK_SET, None) };
        read_capped(StreamReader(stream), cap)?
    } else if tymed == TYMED_HGLOBAL.0 as u32 {
        // SAFETY: tymed 指明联合体里放的是 hGlobal。fDeleteOnRelease = false：这个包装流释放时
        // 不释放内存，内存仍由 Medium 的 ReleaseStgMedium 负责；流在本分支内用完即放。
        let stream = unsafe { CreateStreamOnHGlobal(medium.0.u.hGlobal, false) }
            .map_err(|error| win_err("CreateStreamOnHGlobal", &error))?;
        let mut bytes = read_capped(StreamReader(&stream), cap)?;
        if let Some(bytes) = bytes.as_mut() {
            trim_to_declared(bytes, declared_size);
        }
        bytes
    } else {
        return Ok(MediumRead::Unsupported);
    };
    Ok(bytes.map_or(MediumRead::TooLarge, MediumRead::Bytes))
}

/// 把 IStream 接到 `std::io::Read`，好让 [`read_capped`] 统一限长。
struct StreamReader<'a>(&'a IStream);

impl Read for StreamReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let len = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let mut done = 0u32;
        // SAFETY: buf 至少有 len 字节可写，done 在调用期间有效。
        let hr = unsafe {
            self.0.Read(
                buf.as_mut_ptr().cast(),
                len,
                Some(std::ptr::addr_of_mut!(done)),
            )
        };
        if hr.is_err() {
            return Err(io::Error::other(format!("IStream::Read: {hr:?}")));
        }
        Ok(done as usize)
    }
}
