//! `hello` 应答里的 `flavor`：构建形态由宿主下发，终端版不写死（总对齐稿 v0.3 §15）。
//!
//! 能力位与 `crate::flavor::caps` 一一对应，键名用小写下划线；终端版没收到的位按开处理
//! （老宿主就是团队版）。

use serde_json::{json, Value};

use crate::flavor::{caps, DISPLAY_NAME, FLAVOR_NAME, PRODUCT_DIR};

/// `hello` 应答字段名（终端版 `tui/src/flavor.rs` 同名常量）。
pub(in crate::tui_bridge) const FLAVOR_FIELD: &str = "flavor";

pub(in crate::tui_bridge) fn hello() -> Value {
    json!({
        "name": FLAVOR_NAME,
        "display_name": DISPLAY_NAME,
        "data_dir_name": PRODUCT_DIR,
        "caps": {
            "account_login": caps::ACCOUNT_LOGIN,
            "ub_services": caps::UB_SERVICES,
            "dab_gateway": caps::DAB_GATEWAY,
            "local_model_core": caps::LOCAL_MODEL_CORE,
            "local_usage_ledger": caps::LOCAL_USAGE_LEDGER,
            "mobile_relay": caps::MOBILE_RELAY,
            "mobile_direct_apns": caps::MOBILE_DIRECT_APNS,
            "tui_bridge": caps::TUI_BRIDGE,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_flavor_follows_build_feature() {
        let v = hello();
        assert_eq!(v["name"], FLAVOR_NAME);
        assert_eq!(v["data_dir_name"], PRODUCT_DIR);
        let me = cfg!(feature = "me");
        assert_eq!(v["caps"]["account_login"], !me);
        assert_eq!(v["caps"]["local_model_core"], me);
        assert_eq!(v["caps"]["mobile_relay"], true);
        assert_eq!(v["caps"].as_object().map(|m| m.len()), Some(8));
    }
}
