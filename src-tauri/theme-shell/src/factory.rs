//! 类厂：两个 CLSID 共用一个实现，按 `ClassKind` 造对应对象。

use crate::constants::{CLSID_INFOTIP, CLSID_THUMBNAIL};
use crate::guard::guard;
use crate::infotip::InfoTip;
use crate::module::{lock_server, ModuleRef};
use crate::thumbnail::ThumbnailProvider;
use std::ffi::c_void;
use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_POINTER};
use windows::Win32::System::Com::{IClassFactory, IClassFactory_Impl};
use windows_core::{implement, IUnknown, Interface, Ref, Result, BOOL, GUID};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClassKind {
    Thumbnail,
    InfoTip,
}

impl ClassKind {
    pub fn from_clsid(clsid: &GUID) -> Option<Self> {
        if *clsid == CLSID_THUMBNAIL {
            Some(Self::Thumbnail)
        } else if *clsid == CLSID_INFOTIP {
            Some(Self::InfoTip)
        } else {
            None
        }
    }
}

// 和它造出来的对象一致，按单元线程模型处理。
#[implement(IClassFactory, Agile = false)]
pub struct ClassFactory {
    kind: ClassKind,
    _module: ModuleRef,
}

impl ClassFactory {
    pub fn new(kind: ClassKind) -> Self {
        Self {
            kind,
            _module: ModuleRef::new(),
        }
    }
}

impl IClassFactory_Impl for ClassFactory_Impl {
    fn CreateInstance(
        &self,
        punkouter: Ref<'_, IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut c_void,
    ) -> Result<()> {
        guard(|| {
            if riid.is_null() || ppvobject.is_null() {
                return Err(E_POINTER.into());
            }
            // SAFETY: 输出指针已判非空；COM 约定失败时输出为空，所以先清零。
            unsafe { ppvobject.write(std::ptr::null_mut()) };
            if !punkouter.is_null() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let object: IUnknown = match self.kind {
                ClassKind::Thumbnail => ThumbnailProvider::new().into(),
                ClassKind::InfoTip => InfoTip::new().into(),
            };
            // SAFETY: `riid` / `ppvobject` 已判非空，由调用方提供；query 只在成功时写入并 AddRef，
            // 局部的 `object` 随后释放，对象寿命由调用方拿到的引用维持。
            unsafe { object.query(riid, ppvobject) }.ok()
        })
    }

    fn LockServer(&self, flock: BOOL) -> Result<()> {
        guard(|| {
            lock_server(flock.as_bool());
            Ok(())
        })
    }
}
