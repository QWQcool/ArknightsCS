import React from "react";
import type { ProfessionKey } from "../types/api";

export interface ProfessionMeta {
  key: ProfessionKey;
  zh: string;
  en: string;
  code: string;
}

export const PROFESSION_META: Record<ProfessionKey, ProfessionMeta> = {
  PIONEER: { key: "PIONEER", zh: "先锋", en: "VANGUARD", code: "VGD" },
  WARRIOR: { key: "WARRIOR", zh: "近卫", en: "GUARD", code: "GRD" },
  TANK: { key: "TANK", zh: "重装", en: "DEFENDER", code: "DEF" },
  SNIPER: { key: "SNIPER", zh: "狙击", en: "SNIPER", code: "SNP" },
  CASTER: { key: "CASTER", zh: "术师", en: "CASTER", code: "CST" },
  MEDIC: { key: "MEDIC", zh: "医疗", en: "MEDIC", code: "MED" },
  SUPPORT: { key: "SUPPORT", zh: "辅助", en: "SUPPORTER", code: "SUP" },
  SPECIAL: { key: "SPECIAL", zh: "特种", en: "SPECIALIST", code: "SPC" },
};

const ALIAS_MAP: Record<string, ProfessionKey> = {
  PIONEER: "PIONEER",
  VANGUARD: "PIONEER",
  先锋: "PIONEER",
  WARRIOR: "WARRIOR",
  GUARD: "WARRIOR",
  近卫: "WARRIOR",
  TANK: "TANK",
  DEFENDER: "TANK",
  重装: "TANK",
  SNIPER: "SNIPER",
  狙击: "SNIPER",
  CASTER: "CASTER",
  术师: "CASTER",
  MEDIC: "MEDIC",
  医疗: "MEDIC",
  SUPPORT: "SUPPORT",
  SUPPORTER: "SUPPORT",
  辅助: "SUPPORT",
  SPECIAL: "SPECIAL",
  SPECIALIST: "SPECIAL",
  特种: "SPECIAL",
};

export function normalizeProfession(raw?: string | null): ProfessionKey {
  if (!raw) return "SPECIAL";
  const upper = String(raw).trim().toUpperCase();
  return ALIAS_MAP[upper] ?? ALIAS_MAP[String(raw).trim()] ?? "SPECIAL";
}

export interface OperatorClassIconProps {
  profession?: string | null;
  size?: number;
  className?: string;
  showLabel?: boolean;
  boxed?: boolean;
}

/**
 * Pure geometric offline SVG class emblems for all 8 Arknights professions.
 */
export const OperatorClassIcon: React.FC<OperatorClassIconProps> = ({
  profession,
  size = 18,
  className = "",
  showLabel = false,
  boxed = false,
}) => {
  const key = normalizeProfession(profession);
  const meta = PROFESSION_META[key];

  const renderGlyph = () => {
    switch (key) {
      case "PIONEER":
        // Vanguard: Forward tactical spearhead + twin chevron wings
        return (
          <>
            <polygon points="12,2.5 16.5,11 12,9.2 7.5,11" fill="currentColor" />
            <polygon points="12,11.2 18.5,17 15.8,19.2 12,15.8 8.2,19.2 5.5,17" fill="currentColor" opacity="0.88" />
            <rect x="11" y="15.5" width="2" height="5.5" fill="currentColor" />
          </>
        );
      case "WARRIOR":
        // Guard: Broad angular greatsword blade + crossguard
        return (
          <>
            <polygon points="12,2 15.2,6.2 14.3,15.5 9.7,15.5 8.8,6.2" fill="currentColor" />
            <rect x="6" y="15.2" width="12" height="2.2" fill="currentColor" />
            <rect x="10.7" y="17.4" width="2.6" height="4.4" fill="currentColor" opacity="0.88" />
            <line x1="12" y1="5.2" x2="12" y2="14" stroke="var(--bg-panel)" strokeWidth="1.2" />
          </>
        );
      case "TANK":
        // Defender: Heavy hexagonal kite bulwark shield
        return (
          <>
            <polygon
              points="12,2.5 20,5.5 19,14.2 12,21.5 5,14.2 4,5.5"
              fill="currentColor"
              opacity="0.22"
              stroke="currentColor"
              strokeWidth="1.8"
            />
            <polygon points="12,5.6 16.5,7.4 15.8,13 12,17.4 8.2,13 7.5,7.4" fill="currentColor" />
          </>
        );
      case "SNIPER":
        // Sniper: Precision optical reticle + diamond lock-on
        return (
          <>
            <circle cx="12" cy="12" r="6.8" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <polygon points="12,8.5 15.5,12 12,15.5 8.5,12" fill="currentColor" />
            <line x1="12" y1="2" x2="12" y2="6.4" stroke="currentColor" strokeWidth="1.8" />
            <line x1="12" y1="17.6" x2="12" y2="22" stroke="currentColor" strokeWidth="1.8" />
            <line x1="2" y1="12" x2="6.4" y2="12" stroke="currentColor" strokeWidth="1.8" />
            <line x1="17.6" y1="12" x2="22" y2="12" stroke="currentColor" strokeWidth="1.8" />
          </>
        );
      case "CASTER":
        // Caster: Originium arts prism crystal + flanking rays
        return (
          <>
            <polygon points="12,2 17.8,10.5 12,22 6.2,10.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <polygon points="12,6.2 15.2,11 12,16.5 8.8,11" fill="currentColor" />
            <line x1="3" y1="10.5" x2="5.5" y2="10.5" stroke="currentColor" strokeWidth="1.6" />
            <line x1="18.5" y1="10.5" x2="21" y2="10.5" stroke="currentColor" strokeWidth="1.6" />
          </>
        );
      case "MEDIC":
        // Medic: Sharp Rhodes Island tactical medical cross + corner ticks
        return (
          <>
            <polygon
              points="9.4,3.2 14.6,3.2 14.6,9.4 20.8,9.4 20.8,14.6 14.6,14.6 14.6,20.8 9.4,20.8 9.4,14.6 3.2,14.6 3.2,9.4 9.4,9.4"
              fill="currentColor"
            />
            <rect x="10.6" y="10.6" width="2.8" height="2.8" fill="var(--bg-panel)" />
          </>
        );
      case "SUPPORT":
        // Supporter: Dual tactical resonance waves + beacon core
        return (
          <>
            <polygon points="12,7.5 16.5,12 12,16.5 7.5,12" fill="currentColor" />
            <path d="M5.2 6.8 A9.2 9.2 0 0 0 5.2 17.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M18.8 6.8 A9.2 9.2 0 0 1 18.8 17.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <line x1="12" y1="2.2" x2="12" y2="5.5" stroke="currentColor" strokeWidth="1.8" />
            <line x1="12" y1="18.5" x2="12" y2="21.8" stroke="currentColor" strokeWidth="1.8" />
          </>
        );
      case "SPECIAL":
      default:
        // Specialist: Four-point tactical vector star / shuriken
        return (
          <>
            <polygon
              points="12,2 14.6,9.4 22,12 14.6,14.6 12,22 9.4,14.6 2,12 9.4,9.4"
              fill="currentColor"
            />
            <circle cx="12" cy="12" r="2.2" fill="var(--bg-panel)" />
          </>
        );
    }
  };

  const svg = (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-label={`${meta.zh} (${meta.en})`}
      className="shrink-0"
    >
      {renderGlyph()}
    </svg>
  );

  if (boxed || showLabel) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 ${
          boxed
            ? "px-1.5 py-0.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
            : ""
        } ${className}`}
        title={`${meta.zh} // ${meta.en}`}
      >
        {svg}
        {showLabel && (
          <span className="text-[11px] font-medium tracking-wide leading-none">
            {meta.zh}
          </span>
        )}
      </span>
    );
  }

  return <span className={`inline-flex items-center ${className}`} title={`${meta.zh} // ${meta.en}`}>{svg}</span>;
};
