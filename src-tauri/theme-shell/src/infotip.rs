//! 悬停提示类：`IPersistFile::Load` 只记下路径，`IQueryInfo::GetInfoTip` 才去读。
//! 它跑在 explorer.exe 进程内的 UI 线程上，所以读取放到工作线程里限时（见 worker.rs）。

use crate::constants::{CLSID_INFOTIP, DISABLE_INFOTIP_VALUE, INFOTIP_FLAGS};
use crate::guard::{guard, guard_hresult};
use crate::module::ModuleRef;
use crate::settings::is_disabled;
use crate::tip_text::generic;
use crate::wide::{co_task_string, from_pcwstr};
use crate::worker::tip_for;
use std::cell::RefCell;
use windows::Win32::Foundation::{E_FAIL, E_INVALIDARG, E_NOTIMPL, E_UNEXPECTED, S_FALSE};
use windows::Win32::System::Com::{IPersistFile, IPersistFile_Impl, IPersist_Impl, STGM};
use windows::Win32::UI::Shell::{IQueryInfo, IQueryInfo_Impl, QITIPF_FLAGS};
use windows_core::{implement, Error, Result, BOOL, GUID, HRESULT, PCWSTR, PWSTR};

// 不声明 agile：路径存在 RefCell 里，只能在创建它的单元里用（注册的 ThreadingModel 是 Apartment）。
#[implement(IQueryInfo, IPersistFile, Agile = false)]
pub struct InfoTip {
    path: RefCell<Option<String>>,
    _module: ModuleRef,
}

impl InfoTip {
    pub fn new() -> Self {
        Self {
            path: RefCell::new(None),
            _module: ModuleRef::new(),
        }
    }

    fn path(&self) -> Result<String> {
        self.path
            .try_borrow()
            .map_err(|_| Error::from(E_UNEXPECTED))?
            .clone()
            .ok_or_else(|| Error::from(E_UNEXPECTED))
    }
}

impl IQueryInfo_Impl for InfoTip_Impl {
    fn GetInfoTip(&self, _dwflags: &QITIPF_FLAGS) -> Result<PWSTR> {
        guard(|| {
            // 开关打开时连路径都不看，直接让资源管理器用系统默认提示。
            if is_disabled(DISABLE_INFOTIP_VALUE) {
                return Err(E_NOTIMPL.into());
            }
            let path = self.path()?;
            let tip = tip_for(&path)
                .or_else(|| generic(&path))
                .ok_or_else(|| Error::from(E_FAIL))?;
            co_task_string(&tip)
        })
    }

    fn GetInfoFlags(&self) -> Result<u32> {
        guard(|| Ok(INFOTIP_FLAGS))
    }
}

impl IPersist_Impl for InfoTip_Impl {
    fn GetClassID(&self) -> Result<GUID> {
        guard(|| Ok(CLSID_INFOTIP))
    }
}

impl IPersistFile_Impl for InfoTip_Impl {
    fn IsDirty(&self) -> HRESULT {
        guard_hresult(|| S_FALSE)
    }

    fn Load(&self, pszfilename: &PCWSTR, _dwmode: STGM) -> Result<()> {
        guard(|| {
            let path = from_pcwstr(pszfilename).ok_or_else(|| Error::from(E_INVALIDARG))?;
            let mut slot = self
                .path
                .try_borrow_mut()
                .map_err(|_| Error::from(E_UNEXPECTED))?;
            *slot = Some(path);
            Ok(())
        })
    }

    /// 只读扩展，不支持保存。
    fn Save(&self, _pszfilename: &PCWSTR, _fremember: BOOL) -> Result<()> {
        guard(|| Err(E_NOTIMPL.into()))
    }

    fn SaveCompleted(&self, _pszfilename: &PCWSTR) -> Result<()> {
        guard(|| Err(E_NOTIMPL.into()))
    }

    fn GetCurFile(&self) -> Result<PWSTR> {
        guard(|| co_task_string(&self.path()?))
    }
}
