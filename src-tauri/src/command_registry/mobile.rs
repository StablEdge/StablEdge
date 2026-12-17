//! `mobile` 领域命令注册（覆盖 `mobile`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! mobile_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::mobile::commands::mobile_status,
            crate::mobile::commands::mobile_pairing_start,
            crate::mobile::commands::mobile_pairing_cancel,
            crate::mobile::commands::mobile_pair_decide,
            crate::mobile::commands::mobile_device_rename,
            crate::mobile::commands::mobile_device_revoke,
            crate::mobile::commands::mobile_device_safety_set,
            crate::mobile::commands::mobile_device_safety_key_clear,
            crate::mobile::commands::mobile_safety_key_decide,
            crate::mobile::commands::mobile_set_enabled,
            crate::mobile::commands::mobile_push,
            crate::mobile::commands::mobile_ack,
            crate::mobile::commands::mobile_bridge_input,
            crate::mobile::secret_input_commands::mobile_secret_arm,
            crate::mobile::secret_input_commands::mobile_secret_claim,
            crate::mobile::secret_input_commands::mobile_secret_settle,
            crate::mobile::colleague_confirm_commands::mobile_colleague_arm,
            crate::mobile::colleague_confirm_commands::mobile_colleague_claim,
            crate::mobile::colleague_confirm_commands::mobile_colleague_settle,
            crate::mobile::push_commands::mobile_push_key_status,
            crate::mobile::push_commands::mobile_push_key_import,
            crate::mobile::push_commands::mobile_push_key_remove,
            crate::mobile::push_commands::mobile_push_test,
            crate::mobile::push_commands::mobile_notify,
            crate::mobile::relay_commands::mobile_relay_url_get,
            crate::mobile::relay_commands::mobile_relay_url_set,
            crate::mobile::relay_commands::mobile_relay_state_get,
            crate::mobile::relay_commands::mobile_relay_set_enabled,
            crate::mobile::feature::mobile_beta_set,
        ] $($rest!),*)
    };
}
