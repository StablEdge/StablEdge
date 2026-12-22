import { useState, useEffect } from "react";
import { BUILD_CAPS, DISPLAY_NAME } from "../../platform/buildFlavor";
import { useTranslation } from "react-i18next";
import { isLegacySharedKbPath, pickKnowledgeBasePath } from "../../platform/dialog";
import { resolveOnboardingKbPath } from "./onboardingKbPath";
import { useConfigStore, type AccessScope } from "../../stores/configStore";
import { useTapDataStore } from "../../stores/tapDataStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_NOTIFICATION_PROMPTED,
  PREF_KEY_NOTIFICATION_PROMPTED_AT,
} from "../../features/notification-permission";
import { DEFAULT_PROFILE_ID } from "../../components/editor/profileConfig";
import {
  MeOnboardingModelStep,
  type MeOnboardingModelSummary,
} from "../../features/me-core/onboarding/MeOnboardingModelStep";
import { Shield, ChevronRight, ChevronLeft, Check, Loader2 } from "../../shared/ui/icons";
import { CustomTitlebar } from "../chrome/CustomTitlebar";
import { StepPaths } from "./steps/StepPaths";
import { StepScope } from "./steps/StepScope";
import { StepNotification } from "./steps/StepNotification";
import { StepConfirm } from "./steps/StepConfirm";
import { ONBOARDING_STEPS } from "./onboardingSteps";

const TOTAL_STEPS = ONBOARDING_STEPS.length;

// 布局分三段：外层固定视口高度，中间内容可滚动，底部按钮行在滚动区外，任何窗口高度都看得到。
export const ONBOARDING_ROOT_TEST_ID = "onboarding-root";
export const ONBOARDING_SCROLL_TEST_ID = "onboarding-scroll";
export const ONBOARDING_FOOTER_TEST_ID = "onboarding-footer";

export function OnboardingWizard() {
  const { t } = useTranslation("onboarding");
  const config = useConfigStore((s) => s.config);
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [kbPath, setKbPath] = useState("");
  const [scope, setScope] = useState<AccessScope>("restricted");
  const [modelSummary, setModelSummary] = useState<MeOnboardingModelSummary | null>(null);
  const stepId = ONBOARDING_STEPS[step];

  useEffect(() => {
    if (config) {
      setKbPath(config.knowledgeBasePath);
      setScope(config.accessScope);
    }
  }, [config]);

  // 旧整机共享知识库已停用：前端预拦，宿主保存时同样拒绝。
  const legacyRejection = (path: string) =>
    isLegacySharedKbPath(path, config?.legacySharedKbPath)
      ? t("wizard.legacyKbRejected", { path: config?.legacySharedKbPath })
      : null;

  const pickFolder = async (setter: (v: string) => void) => {
    try {
      const selected = await pickKnowledgeBasePath({ title: t("wizard.pickKbTitle") });
      if (selected) {
        const rejected = legacyRejection(selected);
        setError(rejected);
        if (!rejected) setter(selected);
      }
    } catch {
      // user cancelled
    }
  };

  const handleFinish = async () => {
    const finalKbPath = resolveOnboardingKbPath(kbPath, config?.knowledgeBasePath);
    const rejected = legacyRejection(finalKbPath);
    if (rejected) {
      setError(rejected);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // 向导只决定这三项；其余字段由 store 以宿主最新值为底保留，不在这里拼默认值。
      await saveConfig({
        knowledgeBasePath: finalKbPath,
        accessScope: scope,
        setupCompleted: true,
      });
      await useTapDataStore.getState().load();
      // 首页推荐站点仍按画像分组，但不再让用户在安装时挑：统一登记默认画像。
      useTapDataStore.getState().registerProfile(DEFAULT_PROFILE_ID);
      // 向导里已经问过通知授权，别让老用户弹窗紧接着再问一遍。
      const prefs = useUiPreferences.getState();
      prefs.set(PREF_KEY_NOTIFICATION_PROMPTED, "1");
      prefs.set(PREF_KEY_NOTIFICATION_PROMPTED_AT, new Date().toISOString());
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid={ONBOARDING_ROOT_TEST_ID}
      className="flex h-screen w-full flex-col overflow-hidden bg-app transition-colors duration-300"
    >
      <CustomTitlebar />

      <div
        data-testid={ONBOARDING_SCROLL_TEST_ID}
        className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6"
      >
        {/* my-auto 代替 justify-center：内容超高时从顶部开始滚动，不会把顶部裁掉。 */}
        <div className="my-auto w-full max-w-2xl py-8">
          <div className="text-center mb-10">
            <div className="mb-5 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-info-soft">
              <Shield size={28} className="text-info" />
            </div>
            <h1 className="text-title font-semibold text-fg mb-2">
              {t("wizard.title", { brand: DISPLAY_NAME })}
            </h1>
          </div>

          <div className="flex items-center justify-center gap-2 mb-10">
            {Array.from({ length: TOTAL_STEPS }).map((_, i) => (
              <div
                key={i}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i <= step ? "w-10 bg-brand-500" : "w-6 bg-surface-active"
                }`}
              />
            ))}
          </div>

          <div className="rounded-2xl border border-line bg-surface p-8 transition-colors duration-300">
            {stepId === "paths" && (
              <StepPaths
                kbPath={kbPath}
                onKbPick={() => pickFolder(setKbPath)}
                onKbChange={setKbPath}
              />
            )}
            {stepId === "scope" && <StepScope scope={scope} onScopeChange={setScope} />}
            {stepId === "notification" && <StepNotification />}
            {stepId === "model" && <MeOnboardingModelStep onSummaryChange={setModelSummary} />}
            {stepId === "confirm" && (
              <StepConfirm
                kbPath={kbPath}
                scope={scope}
                modelSummary={BUILD_CAPS.LOCAL_MODEL_CORE ? modelSummary : undefined}
              />
            )}
          </div>

          {error && (
            <div className="mt-4 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-body text-danger">
              {error}
            </div>
          )}
        </div>
      </div>

      <div data-testid={ONBOARDING_FOOTER_TEST_ID} className="shrink-0 bg-app px-6 pb-8 pt-4">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between">
          <button
            onClick={() => setStep((s) => s - 1)}
            disabled={step === 0}
            className="flex items-center gap-1.5 px-5 py-2.5 text-body font-medium text-fg-muted hover:text-fg disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft size={16} />
            {t("wizard.prev")}
          </button>

          {step < TOTAL_STEPS - 1 ? (
            <div className="flex items-center gap-4">
              {stepId === "model" && !modelSummary?.names.length ? (
                <button
                  data-testid="onboarding-skip"
                  onClick={() => setStep((s) => s + 1)}
                  className="px-2 py-2.5 text-body text-fg-muted underline underline-offset-4 transition-colors hover:text-fg"
                >
                  {t("wizard.skipModel")}
                </button>
              ) : null}
              <button
                data-testid="onboarding-next"
                onClick={() => setStep((s) => s + 1)}
                className="flex items-center gap-1.5 rounded-xl bg-brand-500 px-6 py-2.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-600"
              >
                {t("wizard.next")}
                <ChevronRight size={16} />
              </button>
            </div>
          ) : (
            <button
              data-testid="onboarding-finish"
              onClick={handleFinish}
              disabled={saving}
              className="flex items-center gap-1.5 px-6 py-2.5 text-body font-medium bg-brand-500 text-on-accent rounded-xl hover:bg-brand-600 disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
              {saving ? t("wizard.saving") : t("wizard.finish")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
