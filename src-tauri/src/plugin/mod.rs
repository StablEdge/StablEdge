//! Third-party plugin domain. The Host owns all process, storage and capability access.

pub(crate) mod availability;
pub mod builtin;
pub mod chat_chip;
pub mod codes;
pub mod constants;
pub mod creator_identity;
pub mod credentials;
pub mod editor;
pub mod enable_flow;
#[cfg(test)]
mod extract_limit_tests;
pub mod generated_protocol;
pub mod generated_service_registry;
pub mod generated_theme;
pub mod generated_worker_protocol;
pub mod generated_workspace_protocol;
pub mod host_net;
pub mod host_permissions;
pub mod i18n_validate;
pub mod icon_validate;
pub mod installer;
#[cfg(test)]
mod installer_tests;
pub mod layout;
pub mod logs;
pub mod manager;
#[cfg(test)]
mod manager_tests;
pub mod manifest;
mod manifest_widening;
pub mod oauth;
pub mod pack;
pub mod package_read;
pub(crate) mod package_unpack;
pub mod process;
#[cfg(test)]
mod process_tests;
pub mod protocol;
pub(crate) mod purge_credentials;
pub(crate) mod purge_data;
pub mod registry;
pub(crate) mod registry_log;
pub(crate) mod registry_permissions;
mod registry_permissions_tx;
pub(crate) mod registry_preview_anchor;
#[cfg(test)]
mod registry_preview_anchor_tests;
#[cfg(test)]
mod registry_tests;
#[cfg(test)]
mod reserved_name_install_tests;
mod runtime_io;
pub mod skill;
pub mod starter;
pub(crate) mod thread_activation;
pub mod trust;
pub mod window;
pub mod worker_policy_grants;
pub mod workspace;
