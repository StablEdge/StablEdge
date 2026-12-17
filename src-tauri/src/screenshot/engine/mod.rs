//! 截图框选覆盖层的平台无关核心（0.4.7 原生化）：几何、会话状态机、绘制指令、主题色与文案。
//!
//! 这里不调任何系统 API，Windows（Direct2D）与 Linux 后端共用同一份逻辑；平台层只负责
//! 把系统输入翻成 [`input::Input`]、执行 [`state::Effect`]、按 [`painter::DrawOp`] 画出来。
//! 行为基准是 0.4.6 的 WebView 覆盖层（`src/features/screenshot-overlay/`），用例逐条移植。
//!
//! 模块名不叫 `core`：同一作用域里会和标准库 `core` 撞名，`windows` 宏展开也会受影响。
//! 坐标约定：一律是本屏物理像素；带 `_CSS_PX` 的常量用时乘本屏缩放。

pub(crate) mod annotation;
pub(crate) mod constants;
pub(crate) mod geometry;
pub(crate) mod i18n;
pub(crate) mod icons;
pub(crate) mod input;
pub(crate) mod layout_constants;
pub(crate) mod magnifier;
pub(crate) mod mosaic;
pub(crate) mod painter;
pub(crate) mod palette;
pub(crate) mod press;
pub(crate) mod scene;
pub(crate) mod snap;
pub(crate) mod state;
pub(crate) mod toolbar;
pub(crate) mod tools;
