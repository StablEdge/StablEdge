//! 所有 COM 入口和悬停工作线程都从这里过：panic 不能越过 `extern "system"` 边界，
//! 越过就是未定义行为，悬停提示还跑在 explorer.exe 里。

use std::panic::{catch_unwind, AssertUnwindSafe};
use windows::Win32::Foundation::E_FAIL;
use windows_core::{Error, Result, HRESULT};

/// 返回 `Result` 的接口方法用：panic 一律变成 `E_FAIL`。
///
/// `AssertUnwindSafe` 成立：panic 之后这次调用直接失败返回，对象里只可能留下半截的
/// `RefCell` 借用，而 `RefCell` 的借用标记在展开时会被正常释放。
pub fn guard<T>(body: impl FnOnce() -> Result<T>) -> Result<T> {
    catch_unwind(AssertUnwindSafe(body)).unwrap_or_else(|_| Err(Error::from(E_FAIL)))
}

/// 直接返回 `HRESULT` 的导出函数和方法用。
pub fn guard_hresult(body: impl FnOnce() -> HRESULT) -> HRESULT {
    catch_unwind(AssertUnwindSafe(body)).unwrap_or(E_FAIL)
}

/// 工作线程用：panic 当作「没读到」。
pub fn guard_option<T>(body: impl FnOnce() -> Option<T>) -> Option<T> {
    catch_unwind(AssertUnwindSafe(body)).ok().flatten()
}
