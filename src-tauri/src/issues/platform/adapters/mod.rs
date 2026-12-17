//! 平台适配器入口。厂商相关的构造与形状只放这里（及各平台自己的适配文件），业务代码按
//! [`super::spec::Adapter`] 查表调用。
//!
//! - [`native_constants`]：内置平台的标识、凭据字段与选项键（规格表用，两种形态都编）；
//! - `native`：内置 41-4 镜像；`cli_mappers`：CLI 规格的条目后处理（0.4.7 P4）；`remote_refs`：外部
//!   对象引用；`connect_task_view`：连接与账号中心里内置平台的任务同步投影。这四个建在任务同步
//!   与外部任务平台之上，只属于团队版。
//!
//! 登记点（me-strip [registry]，Q-604 乙）：StablEdge Me 档不编团队版的四个适配文件。

#[cfg(not(feature = "me"))]
pub mod cli_mappers;
#[cfg(not(feature = "me"))]
pub mod connect_task_view;
#[cfg(not(feature = "me"))]
pub mod native;
pub mod native_constants;
#[cfg(not(feature = "me"))]
pub mod remote_refs;
