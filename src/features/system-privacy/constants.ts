import type { SystemPrivacyKind } from "../../platform/systemPrivacy";

export const SYSTEM_PRIVACY_TESTID = {
  PANEL: "system-privacy-panel",
  MODAL: "system-privacy-modal",
  DISMISS: "system-privacy-dismiss",
  row: (kind: SystemPrivacyKind) => `system-privacy-row-${kind}`,
  action: (kind: SystemPrivacyKind) => `system-privacy-action-${kind}`,
} as const;
