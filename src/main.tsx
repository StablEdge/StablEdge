// 必须是第一条 import：react-dom 开发版求值时只判断一次是否打性能轨道，要赶在它之前关掉。
import "./features/dev-perf-trim/disableReactPerfTracksEarly";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { RootErrorBoundary } from "./app/shell/RootErrorBoundary";
import { installGlobalErrorLogging } from "./app/shell/globalErrorLogging";
import { installBackdropWallpaper } from "./features/backdrop-wallpaper";
import { installCacheBoundaryAutoRetry } from "./features/chat/errors/cacheBoundaryAutoRetry";
import { installComposerFocusGuard } from "./features/chat/composer-focus";
import { installComposerReferenceInsert } from "./features/chat/composerReferenceInsert";
import { installDevPerfTrim } from "./features/dev-perf-trim";
import { installGraphicsCapability } from "./features/graphics-capability";
import { installIdleMotionPause } from "./features/idle-motion-pause";
import { installWorkspaceRendererHeartbeat } from "./features/diagnostics";
import { installImeAnchorGuard } from "./features/ime-anchor";
import { installCloudFilePreview } from "./features/knowledge-base/cloud-link/installCloudPreview";
import { isScreenshotOverlayWindow } from "./platform/screenshot";
import { installWindowCorners } from "./shared/theme/windowCorners";
import { installBackgroundStreamThrottle } from "./stores/backgroundStreamThrottle";
import "./shared/theme/harmonyFont.css";
import "./index.css";
// 必须排在 index.css 之后：两边同为 html 级选择器时靠先后顺序覆盖暗色 token。
import "./shared/theme/lowGraphics.css";
// 壁纸垫底（仅 Linux）的图层规则要覆盖 bg-system-backdrop 工具类的底色，同样排在 index.css 之后。
import "./features/backdrop-wallpaper/backdropWallpaper.css";

// 所有窗口（含独立小窗）都把未捕获的异常和未处理的 Promise 拒绝记进日志（A6）。
installGlobalErrorLogging();

// 截图框选窗（`screenshot-overlay-*`）只挂框选标注：下面这些服务主窗口和工作区的守卫都不装。
// 它们要订阅窗口焦点等事件，框选窗的 capability 本来就没放行（装了只会报 event.listen not allowed）。
if (!isScreenshotOverlayWindow()) {
  // 窗口级、与 React 树无关的输入法锚点护栏（仅 Windows），整个页面生命周期只装一次。
  installImeAnchorGuard();

  // 窗口圆角（仅 Linux 主窗口 / 工作区窗口）要在首帧前生效，且登录页也要有，所以不挂在布局组件上。
  installWindowCorners();
  // 图形性能锁定（仅 Linux）要在首帧前置为待定，登录页也要生效；不放在 themeStore 模块加载时发起，
  // 否则任何 import 了 themeStore 的单测在 Linux 上都会被锁成低图形。
  void installGraphicsCapability();
  // 壁纸垫底（仅 Linux 主窗口 / 工作区窗口）：等原生背板结果与图形锁定落定后才取图，
  // 登录页没有 bg-system-backdrop 不受影响；装在这里而不是布局组件里，是为了随窗口只装一次。
  installBackdropWallpaper();
  // 空闲省电兜底（仅 Linux）：连续 60 秒没有键鼠输入、页面不可见或失焦时才暂停光球等常驻装饰动画，
  // 有人用时照旧一直动；要订阅原生焦点，所以不装在截图框选窗。每个窗口各判各的，随页面只装一次。
  installIdleMotionPause();

  // 对话输入框焦点恢复：切页 / 切对话后自动获焦，切应用再切回时还焦点；装在输入法护栏之后。
  installComposerFocusGuard();

  // 缓存边界预持久化失败的一轮自动重跑一次；跟着 chatStore 走，整个页面生命周期只装一次。
  installCacheBoundaryAutoRetry();

  // 编辑器右键「引用到对话」经 platform 入口写进输入框；实现在聊天侧，只登记一次。
  installComposerReferenceInsert();

  // 聊天里云盘链接的「预览」弹窗经登记槽接入（断开 markdownConfig 的模块循环），只登记一次。
  installCloudFilePreview();

  // 工作区窗口前端心跳（内存 / 长任务 / 每路流事件数）；宿主超时收不到就记一条「渲染卡死」。
  installWorkspaceRendererHeartbeat();

  // 看不见的对话的流帧暂缓通知、放宽保存间隔（Q-286 1c）；单测不装，保持原有的同步通知时序。
  installBackgroundStreamThrottle();
}

// 仅开发期兜底：清 user timing 缓冲里的 measure（重开 React 性能轨道时尤其需要；生产构建摇掉）。
if (import.meta.env.DEV) installDevPerfTrim();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
