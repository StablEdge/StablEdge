import { useTranslation } from "react-i18next";
import { ARTIFACT_SOURCE } from "./constants";
import {
  ARTIFACT_SOURCE_BADGE_CLASS,
  ARTIFACT_SOURCE_DOT_BASE_CLASS,
  ARTIFACT_SOURCE_DOT_CLASS,
  ARTIFACT_SOURCE_DOT_DEFAULT_CLASS,
} from "./galleryConstants";

const KNOWN_SOURCES: ReadonlySet<string> = new Set(Object.values(ARTIFACT_SOURCE));

/** 预览左上角的半透明来源角标「● 已生成」；没有来源的旧记录不显示。 */
export function ArtifactSourceBadge({ source }: { source?: string }) {
  const { t } = useTranslation("artifacts");
  if (!source) return null;
  const known = KNOWN_SOURCES.has(source);
  const dot = ARTIFACT_SOURCE_DOT_CLASS[source] ?? ARTIFACT_SOURCE_DOT_DEFAULT_CLASS;
  return (
    <span className={ARTIFACT_SOURCE_BADGE_CLASS} data-testid="artifact-source-badge">
      <span className={`${ARTIFACT_SOURCE_DOT_BASE_CLASS} ${dot}`} aria-hidden="true" />
      {t(known ? `source.${source}` : "source.default")}
    </span>
  );
}
