#[cfg(windows)]
mod windows_impl {
    use crate::{HelperError, PROFILE_PREFIX};
    use rappct::{net::LoopbackExemptionGuard, AppContainerSid};
    use std::ptr::{null, null_mut};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Foundation::{
        CloseHandle, LocalFree, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::*;
    use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
    use windows_sys::Win32::Security::SID;
    use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_WINNT;
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, ReleaseMutex, WaitForSingleObject, INFINITE,
    };

    const LOOPBACK_MUTEX: &str = "Global\\StablEdge.SkillSandbox.Loopback";
    const TCP_PROTOCOL: u8 = 6;

    pub struct NetworkLease {
        session: WfpSession,
        profile_name: String,
        sid: AppContainerSid,
        loopback_active: bool,
    }

    impl NetworkLease {
        pub fn new(
            profile_name: &str,
            sid_sddl: &str,
            proxy_port: u16,
        ) -> Result<Self, HelperError> {
            if !sid_sddl.starts_with(PROFILE_PREFIX) || proxy_port == 0 {
                return Err(HelperError::InvalidRequest);
            }
            let sid = AppContainerSid::from_sddl(sid_sddl);
            let session = WfpSession::new(sid_sddl)?;
            let _disabled_guard = with_loopback_lock(|| {
                crate::ledger::add(profile_name, sid_sddl)?;
                match LoopbackExemptionGuard::new(&sid) {
                    Ok(guard) => Ok(guard.disable()),
                    Err(_) => {
                        let _ = crate::ledger::remove(profile_name, sid_sddl);
                        Err(HelperError::Loopback)
                    }
                }
            })?;
            Ok(Self {
                session,
                profile_name: profile_name.into(),
                sid,
                loopback_active: true,
            })
        }
    }

    impl Drop for NetworkLease {
        fn drop(&mut self) {
            if self.loopback_active {
                let sid = self.sid.clone();
                let _ = with_loopback_lock(|| {
                    let result = rappct::net::remove_loopback_exemption(&sid)
                        .map_err(|_| HelperError::Loopback);
                    if result.is_ok() {
                        let _ = crate::ledger::remove(&self.profile_name, sid.as_string());
                    }
                    result
                });
                self.loopback_active = false;
            }
            let _ = &self.session;
        }
    }

    struct WfpSession {
        handle: HANDLE,
    }

    unsafe impl Send for WfpSession {}

    impl WfpSession {
        fn new(sid_sddl: &str) -> Result<Self, HelperError> {
            let session = FWPM_SESSION0 {
                flags: FWPM_SESSION_FLAG_DYNAMIC,
                txnWaitTimeoutInMSec: 5_000,
                ..Default::default()
            };
            let mut handle = null_mut();
            let code = unsafe {
                FwpmEngineOpen0(null(), RPC_C_AUTHN_WINNT, null(), &session, &mut handle)
            };
            check("engine_open", code)?;
            let provider_key = GUID::from_u128(uuid::Uuid::new_v4().as_u128());
            let sublayer_key = GUID::from_u128(uuid::Uuid::new_v4().as_u128());
            let result = unsafe { install_policy(handle, sid_sddl, provider_key, sublayer_key) };
            if let Err(error) = result {
                unsafe {
                    FwpmEngineClose0(handle);
                }
                return Err(error);
            }
            Ok(Self { handle })
        }
    }

    impl Drop for WfpSession {
        fn drop(&mut self) {
            unsafe {
                FwpmEngineClose0(self.handle);
            }
        }
    }

    unsafe fn install_policy(
        handle: HANDLE,
        sid_sddl: &str,
        provider_key: GUID,
        sublayer_key: GUID,
    ) -> Result<(), HelperError> {
        check("transaction_begin", unsafe {
            FwpmTransactionBegin0(handle, 0)
        })?;
        let result =
            unsafe { install_policy_in_transaction(handle, sid_sddl, provider_key, sublayer_key) };
        match result {
            Ok(()) => check("transaction_commit", unsafe {
                FwpmTransactionCommit0(handle)
            }),
            Err(error) => {
                unsafe {
                    FwpmTransactionAbort0(handle);
                }
                Err(error)
            }
        }
    }

    unsafe fn install_policy_in_transaction(
        handle: HANDLE,
        sid_sddl: &str,
        provider_key: GUID,
        sublayer_key: GUID,
    ) -> Result<(), HelperError> {
        let mut provider_name = wide("StablEdge Skill Sandbox");
        let provider = FWPM_PROVIDER0 {
            providerKey: provider_key,
            displayData: display(&mut provider_name),
            ..Default::default()
        };
        check("provider_add", unsafe {
            FwpmProviderAdd0(handle, &provider, null_mut())
        })?;

        let mut sublayer_name = wide("StablEdge Skill Sandbox");
        let mut provider_key = provider_key;
        let sublayer = FWPM_SUBLAYER0 {
            subLayerKey: sublayer_key,
            displayData: display(&mut sublayer_name),
            providerKey: &mut provider_key,
            weight: u16::MAX - 16,
            ..Default::default()
        };
        check("sublayer_add", unsafe {
            FwpmSubLayerAdd0(handle, &sublayer, null_mut())
        })?;

        // 只装出站 CONNECT 层：脚本可主动连本机任意 TCP 端口；LISTEN / RECV_ACCEPT 层
        // 不加 permit，入站仍由 AppContainer 网络隔离挡住，脚本抢占宿主预留端口也收不到宿主连接。
        let sid = OwnedSid::new(sid_sddl)?;
        unsafe {
            add_layer_filters(
                handle,
                FWPM_LAYER_ALE_AUTH_CONNECT_V4,
                sid.as_ptr(),
                Address::V4(0x7f00_0001),
                provider_key,
                sublayer_key,
            )?;
            add_layer_filters(
                handle,
                FWPM_LAYER_ALE_AUTH_CONNECT_V6,
                sid.as_ptr(),
                Address::V6(FWP_BYTE_ARRAY16 {
                    byteArray16: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                }),
                provider_key,
                sublayer_key,
            )
        }
    }

    enum Address {
        V4(u32),
        V6(FWP_BYTE_ARRAY16),
    }

    unsafe fn add_layer_filters(
        handle: HANDLE,
        layer: GUID,
        sid: *mut SID,
        mut address: Address,
        provider_key: GUID,
        sublayer_key: GUID,
    ) -> Result<(), HelperError> {
        let sid_condition = condition_sid(sid);
        let protocol_condition = condition_u8(FWPM_CONDITION_IP_PROTOCOL, TCP_PROTOCOL);
        let address_condition = match &mut address {
            Address::V4(value) => condition_u32(FWPM_CONDITION_IP_REMOTE_ADDRESS, *value),
            Address::V6(value) => condition_v6(FWPM_CONDITION_IP_REMOTE_ADDRESS, value),
        };
        let mut permit_conditions = [sid_condition, protocol_condition, address_condition];
        unsafe {
            add_filter(
                handle,
                layer,
                &mut permit_conditions,
                FWP_ACTION_PERMIT,
                15,
                provider_key,
                sublayer_key,
            )?
        };
        let mut block_conditions = [sid_condition];
        unsafe {
            add_filter(
                handle,
                layer,
                &mut block_conditions,
                FWP_ACTION_BLOCK,
                10,
                provider_key,
                sublayer_key,
            )
        }
    }

    unsafe fn add_filter(
        handle: HANDLE,
        layer: GUID,
        conditions: &mut [FWPM_FILTER_CONDITION0],
        action: FWP_ACTION_TYPE,
        weight: u8,
        provider_key: GUID,
        sublayer_key: GUID,
    ) -> Result<(), HelperError> {
        let mut provider_key = provider_key;
        let mut filter_name = wide(if action == FWP_ACTION_PERMIT {
            "StablEdge Skill Sandbox loopback permit"
        } else {
            "StablEdge Skill Sandbox default block"
        });
        let filter = FWPM_FILTER0 {
            displayData: display(&mut filter_name),
            providerKey: &mut provider_key,
            layerKey: layer,
            subLayerKey: sublayer_key,
            weight: FWP_VALUE0 {
                r#type: FWP_UINT8,
                Anonymous: FWP_VALUE0_0 { uint8: weight },
            },
            numFilterConditions: conditions.len() as u32,
            filterCondition: conditions.as_mut_ptr(),
            action: FWPM_ACTION0 {
                r#type: action,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut id = 0;
        check("filter_add", unsafe {
            FwpmFilterAdd0(handle, &filter, null_mut(), &mut id)
        })
    }

    fn condition_sid(sid: *mut SID) -> FWPM_FILTER_CONDITION0 {
        FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_ALE_PACKAGE_ID,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_SID,
                Anonymous: FWP_CONDITION_VALUE0_0 { sid },
            },
        }
    }

    fn condition_u8(field: GUID, value: u8) -> FWPM_FILTER_CONDITION0 {
        FWPM_FILTER_CONDITION0 {
            fieldKey: field,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT8,
                Anonymous: FWP_CONDITION_VALUE0_0 { uint8: value },
            },
        }
    }

    fn condition_u32(field: GUID, value: u32) -> FWPM_FILTER_CONDITION0 {
        FWPM_FILTER_CONDITION0 {
            fieldKey: field,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT32,
                Anonymous: FWP_CONDITION_VALUE0_0 { uint32: value },
            },
        }
    }

    fn condition_v6(field: GUID, value: &mut FWP_BYTE_ARRAY16) -> FWPM_FILTER_CONDITION0 {
        FWPM_FILTER_CONDITION0 {
            fieldKey: field,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_BYTE_ARRAY16_TYPE,
                Anonymous: FWP_CONDITION_VALUE0_0 { byteArray16: value },
            },
        }
    }

    struct OwnedSid(*mut SID);

    impl OwnedSid {
        fn new(sddl: &str) -> Result<Self, HelperError> {
            let wide = wide(sddl);
            let mut sid = null_mut();
            let ok = unsafe { ConvertStringSidToSidW(wide.as_ptr(), &mut sid) };
            if ok == 0 || sid.is_null() {
                return Err(HelperError::InvalidRequest);
            }
            Ok(Self(sid.cast()))
        }

        fn as_ptr(&self) -> *mut SID {
            self.0
        }
    }

    impl Drop for OwnedSid {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0.cast());
            }
        }
    }

    struct MutexGuard(HANDLE);

    impl Drop for MutexGuard {
        fn drop(&mut self) {
            unsafe {
                ReleaseMutex(self.0);
                CloseHandle(self.0);
            }
        }
    }

    fn with_loopback_lock<T>(
        operation: impl FnOnce() -> Result<T, HelperError>,
    ) -> Result<T, HelperError> {
        let name = wide(LOOPBACK_MUTEX);
        let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(HelperError::Loopback);
        }
        let wait = unsafe { WaitForSingleObject(handle, INFINITE) };
        if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
            unsafe {
                CloseHandle(handle);
            }
            return Err(HelperError::Loopback);
        }
        let _guard = MutexGuard(handle);
        operation()
    }

    fn display(name: &mut [u16]) -> FWPM_DISPLAY_DATA0 {
        FWPM_DISPLAY_DATA0 {
            name: name.as_mut_ptr(),
            description: null_mut(),
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn check(stage: &'static str, code: u32) -> Result<(), HelperError> {
        if code == 0 {
            Ok(())
        } else {
            Err(HelperError::Wfp { stage, code })
        }
    }
}

#[cfg(windows)]
pub use windows_impl::NetworkLease;

#[cfg(not(windows))]
pub struct NetworkLease;

#[cfg(not(windows))]
impl NetworkLease {
    pub fn new(
        _profile_name: &str,
        _sid_sddl: &str,
        _proxy_port: u16,
    ) -> Result<Self, crate::HelperError> {
        Err(crate::HelperError::InvalidRequest)
    }
}
