/**
 * 主壳里套了分区错误边界的几块（前端空值审查 A5）：原来它们只有根边界兜底，
 * 一处渲染异常就把整窗换成深色错误页。
 * - 登录页、引导页：出错时在本页显示「重新加载 / 重试」，不拖到根上；
 * - 更新弹窗、手机随行宿主、皮肤桥、Me 本地模型核心提示：和当前页面无关，出错静默（只记日志），不影响正在用的界面。
 */
import { TEAM_AUTH_PAGES } from "../../flavor/teamAuthPages";
import { OnboardingWizard } from "../../components/Onboarding/OnboardingWizard";
import { MeCoreHost } from "../../features/me-core/MeCoreHost";
import { MobileCompanionHost } from "../../features/mobile-companion/MobileCompanionHost";
import { SkinBridge } from "../../features/theme/SkinBridge";
import { UpdateModal } from "../../features/updates/UpdateModal";
import { RegionErrorBoundary, type RegionErrorFallbackProps } from "./RegionErrorBoundary";
import { RegionErrorPanel } from "./RegionErrorPanel";
import { ERROR_REGION } from "./regionErrorConstants";
import {
  ME_CORE_SCOPE_KEY_PREFIX,
  MOBILE_SCOPE_KEY_PREFIX,
  SKIN_SCOPE_KEY_PREFIX,
  scopeKey,
} from "./shellScopeKeys";

function reloadWindow() {
  window.location.reload();
}

function FullPageFallback({ error, reset }: RegionErrorFallbackProps) {
  return (
    <div className="flex h-screen flex-col bg-app">
      <RegionErrorPanel error={error} onRetry={reset} onReload={reloadWindow} />
    </div>
  );
}

export function GuardedAuthEntryPage() {
  return (
    <RegionErrorBoundary region={ERROR_REGION.AUTH_ENTRY} fallback={FullPageFallback}>
      <TEAM_AUTH_PAGES.AuthEntryPage />
    </RegionErrorBoundary>
  );
}

export function GuardedOnboardingWizard() {
  return (
    <RegionErrorBoundary region={ERROR_REGION.ONBOARDING} fallback={FullPageFallback}>
      <OnboardingWizard />
    </RegionErrorBoundary>
  );
}

export interface ShellSideHostsProps {
  isAuthenticated: boolean;
  scopeRevision: number;
}

/** 主壳内容旁边常驻的几个宿主，各自一道静默边界。 */
export function ShellSideHosts({ isAuthenticated, scopeRevision }: ShellSideHostsProps) {
  return (
    <>
      {/* 登录页与主界面共用：未登录也可提示更新 */}
      <RegionErrorBoundary region={ERROR_REGION.UPDATE_MODAL} fallback="silent">
        <UpdateModal />
      </RegionErrorBoundary>
      {/* 手机随行：业务桥 + 配对确认框。未登录时没有对话可桥，也不该接受配对。 */}
      {isAuthenticated && (
        <RegionErrorBoundary
          key={scopeKey(MOBILE_SCOPE_KEY_PREFIX, scopeRevision)}
          region={ERROR_REGION.MOBILE_COMPANION}
          fallback="silent"
        >
          <MobileCompanionHost />
        </RegionErrorBoundary>
      )}
      {/* 用户主题跟账号走：换账号卸载即还原官方外观，再按新账号 load。 */}
      {isAuthenticated && (
        <RegionErrorBoundary
          key={scopeKey(SKIN_SCOPE_KEY_PREFIX, scopeRevision)}
          region={ERROR_REGION.SKIN_BRIDGE}
          fallback="silent"
        >
          <SkinBridge />
        </RegionErrorBoundary>
      )}
      {/* StablEdge Me：核心状态同步 + 停下 / 没有模型时的提示（团队版里什么都不渲染）。 */}
      {isAuthenticated && (
        <RegionErrorBoundary
          key={scopeKey(ME_CORE_SCOPE_KEY_PREFIX, scopeRevision)}
          region={ERROR_REGION.ME_CORE}
          fallback="silent"
        >
          <MeCoreHost />
        </RegionErrorBoundary>
      )}
    </>
  );
}
