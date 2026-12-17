import { STORAGE_KEY } from "../platform/storage";
import { scopedLocalStorage } from "../platform/scopedStorage";

/** 上次选中的企业，按 userUuid 隔离，避免同机换账号串企业。 */
export interface SelectedCompany {
  userUuid: string;
  companyUuid: string;
  companyUserUuid: string;
}

export function loadSelectedCompany(): SelectedCompany | null {
  try {
    const raw = scopedLocalStorage.getItem(STORAGE_KEY.SE_SELECTED_COMPANY_V1);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SelectedCompany>;
    if (!parsed.userUuid || !parsed.companyUuid || !parsed.companyUserUuid) return null;
    return {
      userUuid: parsed.userUuid,
      companyUuid: parsed.companyUuid,
      companyUserUuid: parsed.companyUserUuid,
    };
  } catch {
    return null;
  }
}

export function saveSelectedCompany(selected: SelectedCompany): void {
  try {
    scopedLocalStorage.setItem(STORAGE_KEY.SE_SELECTED_COMPANY_V1, JSON.stringify(selected));
  } catch {
    /* noop */
  }
}

export function clearSelectedCompany(): void {
  try {
    scopedLocalStorage.removeItem(STORAGE_KEY.SE_SELECTED_COMPANY_V1);
  } catch {
    /* noop */
  }
}
