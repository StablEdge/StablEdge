//! Q315 路由登记表的 office 族部分（[`super`] 用 [`join`](super::join) 拼到总表末尾）：
//! `routes::office_extra_routers` 聚合的子路由（docx 审批票据、xlsx 按区间读），以及 office 读写 / 版本路由的豁免原因。

use super::Subrouters;

/// 聚合函数名（`routes/mod.rs`）。
pub(super) const OFFICE_EXTRA_FN: &str = "office_extra_routers";

/// `routes::office_extra_routers` 合进来的子路由（函数体里的 `<模块>::router()` 必须正好是这几个）。
const OFFICE_EXTRA: Subrouters = &[
    (
        "routes::office_docx_approval",
        include_str!("../routes/office_docx_approval.rs"),
    ),
    (
        "routes::office_xlsx_range",
        include_str!("../routes/office_xlsx_range.rs"),
    ),
];

/// `build_router` merge 进来的 office 子路由 → 它带进来的子路由源码。
pub(super) const MERGED: &[(&str, Subrouters)] = &[("routes::office_extra_routers", OFFICE_EXTRA)];

/// office 路由与豁免原因：文件读写 / 版本保留；docx 审批路由只登记票据，不读写文件。
pub(super) const EXEMPT: &[(&str, &str)] = &[
    ("/secure/office/pptx/save", "文件写入"),
    ("/secure/office/pptx/create", "文件写入"),
    ("/secure/office/pptx/inspect", "文件读取"),
    ("/secure/office/docx/save", "文件写入"),
    ("/secure/office/docx/create", "文件写入"),
    ("/secure/office/docx/inspect", "文件读取"),
    ("/secure/office/xlsx/inspect", "文件读取"),
    (
        "routes::office_xlsx_range::ROUTE_XLSX_READ_RANGE",
        "文件读取",
    ),
    (
        "routes::office_xlsx_range::ROUTE_XLSX_READ_SUMMARY",
        "文件读取",
    ),
    ("/secure/office/xlsx/save", "文件写入"),
    ("/secure/office/xlsx/caps", "只读 worker 能力位，不读写文件"),
    ("/secure/office/version/record", "文件版本"),
    ("/secure/office/version/list", "文件版本"),
    ("/secure/office/version/restore", "文件版本"),
    (
        "routes::office_docx_approval::ROUTE_DOCX_APPROVAL",
        "只在内存审批票据表登记一张待作答的 docx 票据，不读写文件；\
         作答只能由用户经 Tauri 命令写入，写盘仍走 /secure/office/docx/save",
    ),
];

/// `office_extra_routers` 函数体里合进来的模块，正好是 [`OFFICE_EXTRA`] 登记的这几个（顺序也一致）。
#[test]
fn office_extra_routers_match_the_table() {
    let found = super::super::aggregated_modules(super::ROUTES_MOD, OFFICE_EXTRA_FN);
    let known: Vec<String> = OFFICE_EXTRA.iter().map(|(m, _)| (*m).to_owned()).collect();
    assert_eq!(
        found, known,
        "office_extra_routers 的 merge 有变化：在 OFFICE_EXTRA 里登记子路由源码"
    );
}
