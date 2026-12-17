//! Agent 联网调研（`fetch_page` / `web_search`）Host 实现。
//!
//! HTTP 出网经 [`crate::security::outbound_url`]；**不是**浏览器运行时（SEC8）。

mod constants;
mod error;
mod extract;
mod http_get;
mod prefs;
mod serp;
mod service;

pub use constants::{PREFS_SCHEMA_VERSION, SUPPORTED_ENGINES};
pub use error::WebResearchError;
pub use prefs::{load_prefs, save_prefs, WebResearchPrefs};
pub use service::{fetch_page, search_web};
