// 必须是第一条 import：react-dom 开发版求值时只判断一次是否打性能轨道，要赶在它之前关掉。
import "./features/dev-perf-trim/disableReactPerfTracksEarly";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { RootErrorBoundary } from "./app/shell/RootErrorBoundary";
import { installGlobalErrorLogging } from "./app/shell/globalErrorLogging";
import { installCacheBoundaryAutoRetry } from "./features/chat/errors/cacheBoundaryAutoRetry";
import { installComposerFocusGuard } from "./features/chat/composer-focus";
import { installComposerReferenceInsert } from "./features/chat/composerReferenceInsert";
import { installDevPerfTrim } from "./features/dev-perf-trim";
import { installWorkspaceRendererHeartbeat } from "./features/diagnostics";
import { installImeAnchorGuard } from "./features/ime-anchor";
import { installCloudFilePreview } from "./features/knowledge-base/cloud-link/installCloudPreview";
import { isScreenshotOverlayWindow } from "./platform/screenshot";
import { installBackgroundStreamThrottle } from "./stores/backgroundStreamThrottle";
import "./shared/theme/harmonyFont.css";
import "./index.css";
// 必须排在 index.css 之后：两边同为 html 级选择器时靠先后顺序覆盖暗色 token。
import "./shared/theme/lowGraphics.css";
import { isMacOS } from "./platform/os";
import { installMacScrollbarHover } from "./platform/macScrollbarHover";
import { installLegacyWebKitNotice } from "./platform/legacyWebKitNotice";

// macOS：WKWebView 不随悬停重算 ::-webkit-scrollbar，悬停细滚动条会一直露着（见模块头）。
if (isMacOS()) installMacScrollbarHover();

// macOS 12 / 13 没更新过 Safari 时 WebView 太旧（不支持 color-mix），提示去更新（保护清单 §41）。
installLegacyWebKitNotice();

// 所有窗口（含独立小窗）都把未捕获的异常和未处理的 Promise 拒绝记进日志（A6）。
installGlobalErrorLogging();

// 截图框选窗（`screenshot-overlay-*`）只挂框选标注：下面这些服务主窗口和工作区的守卫都不装。
// 它们要订阅窗口焦点等事件，框选窗的 capability 本来就没放行（装了只会报 event.listen not allowed）。
if (!isScreenshotOverlayWindow()) {
  // 窗口级、与 React 树无关的输入法锚点护栏（仅 Windows），整个页面生命周期只装一次。
  installImeAnchorGuard();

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
