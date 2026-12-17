/**
 * 关于页的品牌发布信息（品牌配置，docs/品牌配置.md）：
 * - 「发布信息」一节：发布者、版权、官网与支持邮箱、许可协议（点「查看」弹出全文）；空的项不显示，
 *   全空时整节不显示；
 * - 页面最底部一行「Powered by StablEdge」，品牌配置 poweredBy=false 时不显示。
 * 默认品牌两样都不显示，关于页和原版逐项一致。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BRAND, type BrandInfo } from "../../../../generated/brand";
import { logger } from "../../../../platform/log";
import { openExternal } from "../../../../platform/shell";
import { AppModal, AppModalBody, AppModalHeader } from "../../../../shared/ui/AppModal";
import { Building2 } from "../../../../shared/ui/icons";
import { SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";

const MAILTO_PREFIX = "mailto:";
const HTTPS_PREFIX = "https://";
const URL_SCHEME = /^https?:\/\//i;
const TRAILING_SLASH = /\/$/;
const CONTACT_SEPARATOR = " · ";
const LINK_CLASS = "truncate text-body text-brand hover:underline";
const VALUE_CLASS = "block truncate text-right text-body text-fg-secondary";

const websiteHref = (website: string) =>
  URL_SCHEME.test(website) ? website : `${HTTPS_PREFIX}${website}`;
const websiteText = (website: string) =>
  website.replace(URL_SCHEME, "").replace(TRAILING_SLASH, "");

function openLink(target: string) {
  openExternal(target).catch((error: unknown) => {
    logger.warn(`打开品牌链接失败: ${String(error)}`);
  });
}

function LinkButton({ target, children }: { target: string; children: ReactNode }) {
  return (
    <button type="button" className={LINK_CLASS} onClick={() => openLink(target)}>
      {children}
    </button>
  );
}

function PublishRow({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <SettingsControlRow title={title}>
      <div className="flex min-w-0 items-center justify-end gap-1">{children}</div>
    </SettingsControlRow>
  );
}

function LicenseDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const { t } = useTranslation("settings");
  return (
    <AppModal onClose={onClose}>
      <AppModalHeader title={t("about.license")} closeLabel={t("about.licenseClose")} />
      <AppModalBody>
        <pre className="whitespace-pre-wrap break-words font-sans text-caption text-fg-secondary">
          {text}
        </pre>
      </AppModalBody>
    </AppModal>
  );
}

export function AboutPublishInfo({ brand = BRAND }: { brand?: BrandInfo }) {
  const { t } = useTranslation("settings");
  const [licenseOpen, setLicenseOpen] = useState(false);
  if (brand.isDefault) return null;
  const { publisher, copyright, website, supportEmail, licenseText } = brand;
  const hasContact = website !== "" || supportEmail !== "";
  if (!publisher && !copyright && !hasContact && licenseText === null) return null;
  return (
    <SettingsSection title={t("about.publishInfo")} icon={<Building2 size={16} />}>
      {publisher ? (
        <PublishRow title={t("about.publisher")}>
          <span className={VALUE_CLASS}>{publisher}</span>
        </PublishRow>
      ) : null}
      {copyright ? (
        <PublishRow title={t("about.copyright")}>
          <span className={VALUE_CLASS}>{copyright}</span>
        </PublishRow>
      ) : null}
      {hasContact ? (
        <PublishRow title={t("about.websiteSupport")}>
          {website ? (
            <LinkButton target={websiteHref(website)}>{websiteText(website)}</LinkButton>
          ) : null}
          {website && supportEmail ? (
            <span className="text-fg-muted">{CONTACT_SEPARATOR}</span>
          ) : null}
          {supportEmail ? (
            <LinkButton target={`${MAILTO_PREFIX}${supportEmail}`}>{supportEmail}</LinkButton>
          ) : null}
        </PublishRow>
      ) : null}
      {licenseText !== null ? (
        <PublishRow title={t("about.license")}>
          <button type="button" className={LINK_CLASS} onClick={() => setLicenseOpen(true)}>
            {t("about.licenseView")}
          </button>
        </PublishRow>
      ) : null}
      {licenseOpen && licenseText !== null ? (
        <LicenseDialog text={licenseText} onClose={() => setLicenseOpen(false)} />
      ) : null}
    </SettingsSection>
  );
}

/** 关于页最底部的「Powered by StablEdge」：只有非默认品牌、且 poweredBy 为 true 时显示。 */
export function AboutPoweredBy({ brand = BRAND }: { brand?: BrandInfo }) {
  const { t } = useTranslation("settings");
  if (brand.isDefault || !brand.poweredBy) return null;
  return (
    <p className="text-center text-caption text-fg-subtle" data-testid="about-powered-by">
      {t("about.poweredBy", { name: brand.poweredByName })}
    </p>
  );
}
