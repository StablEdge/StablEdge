pub mod docx;
// 「复制一份来改」与 Excel Canvas 会话的编辑、对象模型只有图形版命令用；会话的开、查、关
// 终端桥也用（`/doc find`），两种宿主都编（layout / readBlocks 在 `xlsx_session.rs` 里逐项门控）。
#[cfg(feature = "gui")]
pub mod docx_copy;
pub mod docx_layout_types;
pub mod docx_review_ops;
pub mod docx_review_types;
pub mod docx_style_types;
pub mod docx_table_types;
pub mod docx_types;
pub mod manager;
pub mod office_op;
pub mod pptx;
pub mod pptx_comment_types;
pub mod pptx_types;
pub mod types;
pub mod worker_codes;
mod write_guard;
pub mod xlsx;
pub mod xlsx_edit_op_types;
pub mod xlsx_object_anchor_types;
pub mod xlsx_op_types;
pub mod xlsx_polish_ops;
pub mod xlsx_read_range;
pub mod xlsx_read_summary;
pub mod xlsx_session;
#[cfg(feature = "gui")]
pub mod xlsx_session_edit;
#[cfg(feature = "gui")]
pub mod xlsx_session_edit_types;
#[cfg(feature = "gui")]
pub mod xlsx_session_object_types;
pub mod xlsx_session_query_types;
pub mod xlsx_session_types;
pub(crate) mod xlsx_tmp;
pub mod xlsx_types;

pub use manager::OfficeWorkerManager;
