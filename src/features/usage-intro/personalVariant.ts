/**
 * 使用引导里提到「@ 联系同事」的文案，个人身份（Q-305 §5）下换成不带同事的 `.personal` 变体；
 * 企业身份和未登录照旧用原键。以后再有按身份分的引导文案，往表里加一行即可。
 * 没有账号体系的形态（Me）同样没有同事和团队，一律用 `.personal` 变体。
 */
import { useCallback } from "react";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { PRINCIPAL_KIND } from "../../stores/authPrincipal";
import { useAuthStore } from "../../stores/authStore";

export const PERSONAL_INTRO_KEY: Readonly<Record<string, string>> = {
  "welcome.point.composer": "welcome.point.composer.personal",
  "steps.composer.body": "steps.composer.body.personal",
  "steps.kb.body": "steps.kb.body.personal",
  "demo.composer.middle": "demo.composer.middle.personal",
};

export function introKeyFor(key: string, personal: boolean): string {
  return (personal && PERSONAL_INTRO_KEY[key]) || key;
}

/** 返回按当前身份换好键的函数；身份变了函数跟着变，依赖它的 memo 会重算。 */
export function useIntroKey(): (key: string) => string {
  const personal = useAuthStore(
    (s) => !BUILD_CAPS.ACCOUNT_LOGIN || s.principalKind === PRINCIPAL_KIND.PERSONAL,
  );
  return useCallback((key: string) => introKeyFor(key, personal), [personal]);
}
