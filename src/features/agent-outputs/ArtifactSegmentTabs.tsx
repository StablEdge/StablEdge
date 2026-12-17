import type { ReactNode } from "react";
import {
  ARTIFACT_SEGMENT_ACTIVE_CLASS,
  ARTIFACT_SEGMENT_BUTTON_CLASS,
  ARTIFACT_SEGMENT_CLASS,
} from "./drawerConstants";

export interface ArtifactSegmentTab<T extends string> {
  key: T;
  label: ReactNode;
}

export interface ArtifactSegmentTabsProps<T extends string> {
  value: T;
  tabs: readonly ArtifactSegmentTab<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
}

/** 窗口标题栏里的分段切换（产物范围、产物 / 问题表）。 */
export function ArtifactSegmentTabs<T extends string>({
  value,
  tabs,
  onChange,
  ariaLabel,
}: ArtifactSegmentTabsProps<T>) {
  return (
    <div className={ARTIFACT_SEGMENT_CLASS} role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={value === tab.key}
          className={`${ARTIFACT_SEGMENT_BUTTON_CLASS} ${
            value === tab.key ? ARTIFACT_SEGMENT_ACTIVE_CLASS : ""
          }`}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
