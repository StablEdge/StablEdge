//! 把资源管理器给的 `IStream` 接成 `Read + Seek`，好交给 theme-peek（外面再包 `BudgetReader`）。

use std::io::{self, Read, Seek, SeekFrom};
use windows::Win32::System::Com::{IStream, STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET};

pub struct ComStream {
    stream: IStream,
}

impl ComStream {
    pub fn new(stream: IStream) -> Self {
        Self { stream }
    }
}

fn stream_error(error: windows_core::Error) -> io::Error {
    io::Error::other(error.message())
}

impl Read for ComStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let requested = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let mut read: u32 = 0;
        // SAFETY: `buf` 可写且至少有 `requested` 字节；`read` 是本地变量，调用期间有效。
        let status = unsafe {
            self.stream.Read(
                buf.as_mut_ptr().cast(),
                requested,
                Some(&mut read as *mut u32),
            )
        };
        // S_FALSE 表示读到末尾、字节数少于请求，属于成功。
        status.ok().map_err(stream_error)?;
        let read = usize::try_from(read).unwrap_or(usize::MAX);
        Ok(read.min(buf.len()))
    }
}

impl Seek for ComStream {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let (offset, origin) = match pos {
            SeekFrom::Start(offset) => (
                i64::try_from(offset).map_err(|_| io::Error::other("seek offset overflow"))?,
                STREAM_SEEK_SET,
            ),
            SeekFrom::Current(offset) => (offset, STREAM_SEEK_CUR),
            SeekFrom::End(offset) => (offset, STREAM_SEEK_END),
        };
        let mut position: u64 = 0;
        // SAFETY: `position` 是本地变量，调用期间有效；流对象由 COM 引用持有。
        unsafe {
            self.stream
                .Seek(offset, origin, Some(&mut position as *mut u64))
        }
        .map_err(stream_error)?;
        Ok(position)
    }
}
