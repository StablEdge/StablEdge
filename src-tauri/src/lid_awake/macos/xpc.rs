//! 与后台助手的 XPC 连接（libxpc 的 C 接口，随 libSystem 链接）。
//!
//! 协议（字典）：`{op: "set", enabled, battery_threshold, thermal_guard}` 设置兼报平安；
//! `{op: "release"}` 让本连接不再要求合盖不睡。回复：
//! `{state, sleep_disabled, has_battery, battery, on_ac, thermal, version}`。
//! 助手只认同一团队签名的 App；进程退出时连接断开，助手自己恢复睡眠。

use std::ffi::{c_char, c_void, CStr, CString};

use block2::RcBlock;

use crate::lid_awake::LidAwakeConfig;

type XpcObject = *mut c_void;

extern "C" {
    fn xpc_connection_create_mach_service(
        name: *const c_char,
        targetq: *mut c_void,
        flags: u64,
    ) -> XpcObject;
    fn xpc_connection_set_event_handler(connection: XpcObject, handler: &block2::Block<dyn Fn(XpcObject)>);
    fn xpc_connection_resume(connection: XpcObject);
    fn xpc_connection_cancel(connection: XpcObject);
    fn xpc_connection_send_message(connection: XpcObject, message: XpcObject);
    fn xpc_connection_send_message_with_reply_sync(connection: XpcObject, message: XpcObject) -> XpcObject;
    fn xpc_dictionary_create(keys: *const *const c_char, values: *const XpcObject, count: usize) -> XpcObject;
    fn xpc_dictionary_set_string(dict: XpcObject, key: *const c_char, value: *const c_char);
    fn xpc_dictionary_set_bool(dict: XpcObject, key: *const c_char, value: bool);
    fn xpc_dictionary_set_int64(dict: XpcObject, key: *const c_char, value: i64);
    fn xpc_dictionary_get_string(dict: XpcObject, key: *const c_char) -> *const c_char;
    fn xpc_dictionary_get_bool(dict: XpcObject, key: *const c_char) -> bool;
    fn xpc_dictionary_get_int64(dict: XpcObject, key: *const c_char) -> i64;
    fn xpc_get_type(object: XpcObject) -> *const c_void;
    fn xpc_release(object: XpcObject);
    static _xpc_type_dictionary: u8;
}

/// 连接到 system 域（LaunchDaemon）的 Mach 服务。
const XPC_CONNECTION_MACH_SERVICE_PRIVILEGED: u64 = 1 << 1;

/// 助手对 `set` 的回复。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperReply {
    pub state: String,
    pub has_battery: bool,
    pub battery: Option<u8>,
    pub on_ac: bool,
}

pub struct Connection {
    raw: XpcObject,
}

// SAFETY: xpc 连接对象线程安全（libxpc 文档：可在任意线程收发）。本类型只在 lid-awake 线程里用。
unsafe impl Send for Connection {}

fn dictionary() -> XpcObject {
    // SAFETY: 创建空字典；返回 +1 引用，由调用方 xpc_release。
    unsafe { xpc_dictionary_create(std::ptr::null(), std::ptr::null(), 0) }
}

impl Connection {
    pub fn open(service: &str) -> Result<Self, String> {
        let name = CString::new(service).map_err(|e| e.to_string())?;
        // SAFETY: 名字是合法 C 字符串；队列为 NULL = 默认目标队列。
        let raw = unsafe {
            xpc_connection_create_mach_service(
                name.as_ptr(),
                std::ptr::null_mut(),
                XPC_CONNECTION_MACH_SERVICE_PRIVILEGED,
            )
        };
        if raw.is_null() {
            return Err("xpc_connection_create_mach_service returned NULL".into());
        }
        // 必须在 resume 前设事件处理；断线 / 无效由同步发送的错误回复体现，这里不处理。
        let handler = RcBlock::new(|_event: XpcObject| {});
        // SAFETY: raw 是刚创建的连接；libxpc 会复制 block。
        unsafe {
            xpc_connection_set_event_handler(raw, &handler);
            xpc_connection_resume(raw);
        }
        Ok(Self { raw })
    }

    fn roundtrip(&self, message: XpcObject) -> Result<HelperReply, String> {
        // SAFETY: message 是本函数调用方创建的字典；reply 为 +1 引用，用完释放。
        unsafe {
            let reply = xpc_connection_send_message_with_reply_sync(self.raw, message);
            xpc_release(message);
            if reply.is_null() {
                return Err("no reply".into());
            }
            let parsed = if xpc_get_type(reply) == std::ptr::addr_of!(_xpc_type_dictionary).cast() {
                Ok(parse_reply(reply))
            } else {
                Err("helper connection invalid or rejected".into())
            };
            xpc_release(reply);
            parsed
        }
    }

    pub fn set(&self, config: &LidAwakeConfig) -> Result<HelperReply, String> {
        let message = dictionary();
        // SAFETY: 键值都是静态 C 字符串。
        unsafe {
            xpc_dictionary_set_string(message, c"op".as_ptr(), c"set".as_ptr());
            xpc_dictionary_set_bool(message, c"enabled".as_ptr(), config.enabled);
            xpc_dictionary_set_int64(
                message,
                c"battery_threshold".as_ptr(),
                i64::from(config.battery_threshold),
            );
            xpc_dictionary_set_bool(message, c"thermal_guard".as_ptr(), config.thermal_guard);
        }
        self.roundtrip(message)
    }

    /// 不等回复：退出路径上不能被卡住。
    pub fn release(&self) {
        let message = dictionary();
        // SAFETY: 同上；发送后立即释放本地引用。
        unsafe {
            xpc_dictionary_set_string(message, c"op".as_ptr(), c"release".as_ptr());
            xpc_connection_send_message(self.raw, message);
            xpc_release(message);
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        // SAFETY: raw 由 open 创建、只在这里释放。
        unsafe {
            xpc_connection_cancel(self.raw);
            xpc_release(self.raw);
        }
    }
}

/// SAFETY: `reply` 必须是 xpc 字典。
unsafe fn parse_reply(reply: XpcObject) -> HelperReply {
    let state_ptr = xpc_dictionary_get_string(reply, c"state".as_ptr());
    let state = if state_ptr.is_null() {
        String::new()
    } else {
        CStr::from_ptr(state_ptr).to_string_lossy().into_owned()
    };
    let battery = xpc_dictionary_get_int64(reply, c"battery".as_ptr());
    HelperReply {
        state,
        has_battery: xpc_dictionary_get_bool(reply, c"has_battery".as_ptr()),
        battery: u8::try_from(battery).ok().filter(|value| *value <= 100),
        on_ac: xpc_dictionary_get_bool(reply, c"on_ac".as_ptr()),
    }
}
