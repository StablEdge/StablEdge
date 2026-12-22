//! `keyring_purge` 的 macOS 实现：清钥匙串里本形态的通用密码（保护清单 §93）。
//!
//! keyring-rs 3.x 的 apple-native 后端把 `Entry::new(service, user)` 存成登录钥匙串里的
//! **通用密码**：`kSecAttrService = service`、`kSecAttrAccount = user`（keyring-3.6.3
//! `src/macos.rs` 的 `set_generic_password(&self.service, &self.account, ..)`）。
//!
//! 与 Windows 不同，这里**按服务名查询**而不是枚举全部条目：查询条件只放
//! [`KEYRING_SERVICE`]（本形态的服务名：正式版 `stabedge`，内部版经 `flavor` 为
//! `stabedge-internal`），只取属性（账号名）不取密码，别的服务名、别的程序的条目不会进结果。
//! 为了复用平台无关的 [`purge_service`](super::purge_service) 判定，记录按 Windows 同形拼成
//! `TargetName = "{account}.{service}"`；删除时剥掉 `.{service}` 还原账号，再按
//! 「通用密码 + 服务名 + 账号」精确 `SecItemDelete`，同样不读密码内容。
//!
//! 由于查询只认 [`KEYRING_SERVICE`]，`purge_service` 传入别的服务名时 `list()` 拼出的
//! TargetName 都对不上，什么也不会删。

use super::{CredentialBackend, CredentialRecord, PurgeError, SystemCredentials, TARGET_SEPARATOR};
use crate::storage::data_root::KEYRING_SERVICE;
use core::ffi::c_void;
use objc2_core_foundation::{CFArray, CFBoolean, CFDictionary, CFRetained, CFString, CFType};
use std::ptr::NonNull;

/// `errSecSuccess`。
const ERR_SEC_SUCCESS: i32 = 0;
/// `errSecItemNotFound`：查询无结果 / 要删的条目已不在。
const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

#[link(name = "Security", kind = "framework")]
extern "C" {
    static kSecClass: &'static CFString;
    static kSecClassGenericPassword: &'static CFString;
    static kSecAttrService: &'static CFString;
    static kSecAttrAccount: &'static CFString;
    static kSecReturnAttributes: &'static CFString;
    static kSecMatchLimit: &'static CFString;
    static kSecMatchLimitAll: &'static CFString;

    fn SecItemCopyMatching(query: *const c_void, result: *mut *const c_void) -> i32;
    fn SecItemDelete(query: *const c_void) -> i32;
}

/// keyring-rs 同形的 TargetName：`{account}.{service}`。
pub fn compose_target(account: &str, service: &str) -> String {
    format!("{account}{TARGET_SEPARATOR}{service}")
}

/// 从 TargetName 还原账号；尾巴不是 `.{service}` 时返回 `None`（不删）。
pub fn account_from_target<'a>(target_name: &'a str, service: &str) -> Option<&'a str> {
    if service.is_empty() {
        return None;
    }
    target_name
        .strip_suffix(service)
        .and_then(|rest| rest.strip_suffix(TARGET_SEPARATOR))
}

fn dict_ptr(dict: &CFDictionary<CFString, CFType>) -> *const c_void {
    (dict as *const CFDictionary<CFString, CFType>).cast::<c_void>()
}

/// 从一条属性字典里取账号名。
fn account_of(item: &CFType) -> Option<String> {
    let dict = item.downcast_ref::<CFDictionary>()?;
    // SAFETY: 系统框架导出的常量键，进程生命周期内有效。
    let key = unsafe { kSecAttrAccount };
    // SAFETY: 键是有效 CFString；值按 Get 规则借用，item 在本函数内存活。
    let value = unsafe { dict.value(key as *const CFString as *const c_void) };
    // SAFETY: 非空时是 CF 对象；按类型 id 确认是 CFString 再用。
    let value = unsafe { value.cast::<CFType>().as_ref() }?;
    value.downcast_ref::<CFString>().map(|s| s.to_string())
}

impl CredentialBackend for SystemCredentials {
    fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError> {
        let service = CFString::from_str(KEYRING_SERVICE);
        // SAFETY: 系统框架导出的常量，进程生命周期内有效。
        let (class_key, class_value, service_key, return_key, limit_key, limit_all) = unsafe {
            (
                kSecClass,
                kSecClassGenericPassword,
                kSecAttrService,
                kSecReturnAttributes,
                kSecMatchLimit,
                kSecMatchLimitAll,
            )
        };
        let keys: [&CFString; 4] = [class_key, service_key, return_key, limit_key];
        let values: [&CFType; 4] = [class_value, &service, CFBoolean::new(true), limit_all];
        let query = CFDictionary::<CFString, CFType>::from_slices(&keys, &values);

        let mut out: *const c_void = std::ptr::null();
        // SAFETY: query 在调用期间存活；成功时 out 为 Copy 规则的 +1 引用。
        let status = unsafe { SecItemCopyMatching(dict_ptr(&query), &mut out) };
        if status == ERR_SEC_ITEM_NOT_FOUND {
            return Ok(Vec::new());
        }
        if status != ERR_SEC_SUCCESS {
            return Err(PurgeError::List(format!(
                "SecItemCopyMatching failed: {status}"
            )));
        }
        let Some(ptr) = NonNull::new(out.cast_mut().cast::<CFType>()) else {
            return Ok(Vec::new());
        };
        // SAFETY: 上面成功的 Copy 调用把这份引用的所有权交给了我们。
        let result = unsafe { CFRetained::from_raw(ptr) };

        let mut accounts: Vec<String> = Vec::new();
        if let Some(array) = result.downcast_ref::<CFArray>() {
            // SAFETY: 结果数组的元素都是 CF 对象（属性字典），account_of 再按类型 id 确认。
            let array: &CFArray<CFType> = unsafe { array.cast_unchecked() };
            for index in 0..array.len() {
                if let Some(account) = array.get(index).and_then(|item| account_of(&item)) {
                    accounts.push(account);
                }
            }
        } else if let Some(account) = account_of(&result) {
            accounts.push(account);
        }

        Ok(accounts
            .into_iter()
            .map(|account| CredentialRecord {
                target_name: compose_target(&account, KEYRING_SERVICE),
                user_name: account,
                generic: true,
            })
            .collect())
    }

    fn delete_generic(&self, target_name: &str) -> Result<(), String> {
        let Some(account) = account_from_target(target_name, KEYRING_SERVICE) else {
            return Err(String::from("target is not under this keyring service"));
        };
        let service = CFString::from_str(KEYRING_SERVICE);
        let account = CFString::from_str(account);
        // SAFETY: 系统框架导出的常量，进程生命周期内有效。
        let (class_key, class_value, service_key, account_key) = unsafe {
            (
                kSecClass,
                kSecClassGenericPassword,
                kSecAttrService,
                kSecAttrAccount,
            )
        };
        let keys: [&CFString; 3] = [class_key, service_key, account_key];
        let values: [&CFType; 3] = [class_value, &service, &account];
        let query = CFDictionary::<CFString, CFType>::from_slices(&keys, &values);
        // SAFETY: query 在调用期间存活；只删「通用密码 + 本服务名 + 该账号」。
        let status = unsafe { SecItemDelete(dict_ptr(&query)) };
        match status {
            ERR_SEC_SUCCESS | ERR_SEC_ITEM_NOT_FOUND => Ok(()),
            other => Err(format!("SecItemDelete failed: {other}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::keyring_purge::is_service_credential;

    #[test]
    fn composed_target_matches_service_rule() {
        let record = CredentialRecord {
            target_name: compose_target("v2.locator", "stabedge"),
            user_name: String::from("v2.locator"),
            generic: true,
        };
        assert!(is_service_credential(&record, "stabedge"));
        // 别的形态的服务名不认。
        assert!(!is_service_credential(&record, "stabedge-internal"));
    }

    #[test]
    fn account_roundtrips_and_rejects_other_services() {
        let target = compose_target("a.b", "stabedge");
        assert_eq!(account_from_target(&target, "stabedge"), Some("a.b"));
        assert_eq!(account_from_target("a.stabedge-internal", "stabedge"), None);
        assert_eq!(account_from_target("astabedge", "stabedge"), None);
        assert_eq!(account_from_target("a.stabedge", ""), None);
    }
}
