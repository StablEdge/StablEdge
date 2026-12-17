//! 团队协作里不随同事转发一起剥离的纯数据类型（StablEdge Me D12b）。
//!
//! 同事转发（`collab::share`）在个人版导出时整块删掉；被留下的模块（终端桥门槛、本地任务模型等）
//! 只依赖这里的类型，两种形态的落盘与序列化形状保持一致，不用 cfg 去掉字段。

#[cfg_attr(feature = "me", allow(dead_code))]
pub mod approval;
pub mod gate;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod http_retry;
pub mod path_id;
pub mod protocol;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod task_views;
pub mod trigger_ref;
