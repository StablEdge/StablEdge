//! 登记点（me-strip [registry]）：只给团队版的存储件。现有同事转发记录 `share_records`，
//! 只由转发卡执行（`confirm_cards::team_cards`）写入；Me 不编译本文件，导出时 `share_records*` 被剥。
//! 被挂的文件仍按原样用 `super::thread_db` / `super::types`，这里转一层。

use super::{thread_db, types};

#[path = "share_records.rs"]
pub(crate) mod share_records;
