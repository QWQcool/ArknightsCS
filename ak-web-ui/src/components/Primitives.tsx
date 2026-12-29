import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/* ==========================================================================
   PageHeader — Editorial Arknights Section Header
   ========================================================================== */

export interface PageHeaderProps {
  code?: string;
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  code,
  title,
  subtitle,
  badge,
  actions,
  compact = false,
  className = "",
}) => (
  <header
    className={`flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-default)] ${
      compact ? "pb-2.5 mb-3" : "pb-3.5 mb-4"
    } ${className}`}
  >
    <div className="min-w-0">
      {code && (
        <div className="flex items-center gap-2 mb-1">
          <span className="inline-block w-2 h-2 bg-[var(--accent-yellow)] shrink-0" />
          <span className="ak-mono text-[10px] tracking-[0.18em] uppercase text-[var(--text-muted)]">
            {code}
          </span>
          {badge}
        </div>
      )}
      <div className="flex items-center gap-2.5 flex-wrap">
        <h1
          className={`${
            compact ? "text-[18px]" : "text-[21px]"
          } font-bold tracking-tight text-[var(--text-primary)] leading-tight m-0`}
        >
          {title}
        </h1>
        {!code && badge}
      </div>
      {subtitle && (
        <p className="text-[12px] text-[var(--text-muted)] mt-1 mb-0 leading-snug max-w-3xl">
          {subtitle}
        </p>
      )}
    </div>
    {actions && <div className="flex items-center gap-2 flex-wrap shrink-0">{actions}</div>}
  </header>
);

/* ==========================================================================
   Panel — Architectural 1px-Bordered Container
   ========================================================================== */

export interface PanelProps {
  title?: React.ReactNode;
  code?: string;
  subtitle?: string;
  actions?: React.ReactNode;
  reticle?: boolean;
  accent?: "none" | "yellow" | "cyan" | "crimson" | "emerald";
  noPad?: boolean;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

const ACCENT_TOP_MAP: Record<NonNullable<PanelProps["accent"]>, string> = {
  none: "",
  yellow: "border-t-2 border-t-[var(--accent-yellow)]",
  cyan: "border-t-2 border-t-[var(--accent-cyan)]",
  crimson: "border-t-2 border-t-[var(--accent-crimson)]",
  emerald: "border-t-2 border-t-[var(--accent-emerald)]",
};

export const Panel: React.FC<PanelProps> = ({
  title,
  code,
  subtitle,
  actions,
  reticle = false,
  accent = "none",
  noPad = false,
  className = "",
  bodyClassName = "",
  children,
}) => (
  <section
    className={`ak-panel ${reticle ? "ak-reticle" : ""} ${ACCENT_TOP_MAP[accent]} flex flex-col ${className}`}
  >
    {(title || code || actions) && (
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5">
          {title && (
            <h2 className="text-[13px] font-semibold tracking-wide text-[var(--text-primary)] m-0 truncate">
              {title}
            </h2>
          )}
          {code && (
            <span className="ak-mono text-[10px] uppercase tracking-[0.12em] px-1.5 py-0.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-muted)] shrink-0">
              {code}
            </span>
          )}
          {subtitle && (
            <span className="text-[11px] text-[var(--text-muted)] truncate hidden sm:inline">
              {subtitle}
            </span>
          )}
        </div>
        {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
      </div>
    )}
    <div className={`${noPad ? "" : "p-3.5"} flex-1 min-h-0 ${bodyClassName}`}>{children}</div>
  </section>
);

/* ==========================================================================
   KpiCard — High-Contrast Architectural Metric Readout
   ========================================================================== */

export interface KpiCardProps {
  label: string;
  code?: string;
  value: React.ReactNode;
  meta?: React.ReactNode;
  accent?: "neutral" | "yellow" | "cyan" | "emerald" | "crimson";
  onClick?: () => void;
  className?: string;
}

const KPI_BAR_MAP: Record<NonNullable<KpiCardProps["accent"]>, string> = {
  neutral: "bg-[var(--border-strong)]",
  yellow: "bg-[var(--accent-yellow)]",
  cyan: "bg-[var(--accent-cyan)]",
  emerald: "bg-[var(--accent-emerald)]",
  crimson: "bg-[var(--accent-crimson)]",
};

export const KpiCard: React.FC<KpiCardProps> = ({
  label,
  code,
  value,
  meta,
  accent = "neutral",
  onClick,
  className = "",
}) => {
  const interactive = Boolean(onClick);
  return (
    <div
      onClick={onClick}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      className={`ak-panel relative overflow-hidden p-3.5 pl-4 transition-colors ${
        interactive ? "cursor-pointer hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]" : ""
      } ${className}`}
    >
      <div className={`absolute left-0 top-0 bottom-0 w-[3px] ${KPI_BAR_MAP[accent]}`} />
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-medium tracking-wide text-[var(--text-muted)] truncate">
          {label}
        </span>
        {code && (
          <span className="ak-mono text-[10px] tracking-[0.12em] uppercase text-[var(--text-dim)] shrink-0">
            {code}
          </span>
        )}
      </div>
      <div className="ak-mono text-[22px] font-bold tracking-tight text-[var(--text-primary)] leading-tight truncate">
        {value}
      </div>
      {meta && (
        <div className="text-[11px] text-[var(--text-muted)] mt-1.5 truncate">{meta}</div>
      )}
    </div>
  );
};

/* ==========================================================================
   Button — Restrained Monochrome + Rhodes Yellow / Endfield Black CTA
   ========================================================================== */

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "cyan"
  | "danger"
  | "dangerSolid";

export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  chamfer?: boolean;
  loading?: boolean;
}

const BTN_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 text-[11px] gap-1",
  sm: "h-7 px-2.5 text-[12px] gap-1.5",
  md: "h-8 px-3.5 text-[12.5px] gap-1.5",
};

const BTN_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--cta-bg)] text-[var(--cta-text)] border border-transparent font-semibold hover:bg-[var(--cta-hover)] endfield:shadow-[inset_0_-2px_0_#ffe600]",
  secondary:
    "bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-default)] font-medium hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]",
  ghost:
    "bg-transparent text-[var(--text-secondary)] border border-transparent font-medium hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
  cyan:
    "bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)] border border-[var(--accent-cyan-border)] font-medium hover:bg-[var(--accent-cyan)] hover:text-[#090a0d]",
  danger:
    "bg-transparent text-[var(--text-secondary)] border border-[var(--border-default)] font-medium hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)] hover:bg-[var(--accent-crimson-soft)]",
  dangerSolid:
    "bg-[var(--accent-crimson)] text-white border border-transparent font-semibold hover:opacity-90",
};

export const Button: React.FC<ButtonProps> = ({
  variant = "secondary",
  size = "md",
  chamfer = false,
  loading = false,
  disabled,
  className = "",
  type = "button",
  children,
  ...rest
}) => (
  <button
    type={type}
    disabled={disabled || loading}
    className={`inline-flex items-center justify-center whitespace-nowrap rounded-[2px] transition-colors cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed ${
      BTN_SIZE_CLASSES[size]
    } ${BTN_VARIANT_CLASSES[variant]} ${chamfer ? "ak-chamfer-sm" : ""} ${className}`}
    {...rest}
  >
    {loading && (
      <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
    )}
    {children}
  </button>
);

/* ==========================================================================
   Badge — Mono Technical Indicator Pill
   ========================================================================== */

export type BadgeTone =
  | "neutral"
  | "yellow"
  | "cyan"
  | "emerald"
  | "crimson"
  | "amber"
  | "inverted";

export interface BadgeProps {
  tone?: BadgeTone;
  mono?: boolean;
  className?: string;
  children: React.ReactNode;
}

const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-default)]",
  yellow:
    "bg-[var(--accent-yellow-soft)] text-[var(--accent-yellow)] border border-[var(--accent-yellow-border)] endfield:text-[#7c6500]",
  cyan:
    "bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)] border border-[var(--accent-cyan-border)]",
  emerald:
    "bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)] border border-[var(--accent-emerald-border)]",
  crimson:
    "bg-[var(--accent-crimson-soft)] text-[var(--accent-crimson)] border border-[var(--accent-crimson-border)]",
  amber:
    "bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)]",
  inverted:
    "bg-[var(--inverted-bg)] text-[var(--inverted-text)] border border-transparent font-semibold",
};

export const Badge: React.FC<BadgeProps> = ({
  tone = "neutral",
  mono = true,
  className = "",
  children,
}) => (
  <span
    className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] leading-tight rounded-[2px] whitespace-nowrap ${
      mono ? "ak-mono" : ""
    } ${BADGE_TONE_CLASSES[tone]} ${className}`}
  >
    {children}
  </span>
);

/* ==========================================================================
   ToggleSwitch — Sharp Mechanical Industrial Rocker Switch (Zero iOS Pills!)
   ========================================================================== */

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  accent?: "yellow" | "cyan";
  ariaLabel?: string;
  id?: string;
  className?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  accent = "yellow",
  ariaLabel,
  id,
  className = "",
}) => {
  const activeTrack =
    accent === "cyan"
      ? "bg-[var(--accent-cyan-soft)] border-[var(--accent-cyan)] endfield:bg-[#0e1116] endfield:border-[#0e1116]"
      : "bg-[var(--accent-yellow-soft)] border-[var(--accent-yellow)] endfield:bg-[#0e1116] endfield:border-[#0e1116]";
  const activeThumb =
    accent === "cyan"
      ? "translate-x-[18px] bg-[var(--accent-cyan)]"
      : "translate-x-[18px] bg-[var(--accent-yellow)]";

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex items-center w-[40px] h-[20px] rounded-[2px] border transition-colors shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
        checked
          ? activeTrack
          : "bg-[var(--bg-inset)] border-[var(--border-strong)] hover:border-[var(--text-muted)]"
      } ${className}`}
    >
      <span
        className={`block w-[14px] h-[14px] ml-[2px] rounded-[1px] transition-transform duration-150 ${
          checked ? activeThumb : "translate-x-0 bg-[var(--text-dim)]"
        }`}
      />
    </button>
  );
};

/* ==========================================================================
   Form Inputs & Field Wrapper
   ========================================================================== */

export interface FieldProps {
  label: string;
  hint?: string;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({
  label,
  hint,
  htmlFor,
  className = "",
  children,
}) => (
  <div className={`flex flex-col gap-1 min-w-0 ${className}`}>
    <div className="flex items-center justify-between gap-2">
      <label
        htmlFor={htmlFor}
        className="text-[11.5px] font-medium text-[var(--text-secondary)] truncate"
      >
        {label}
      </label>
      {hint && <span className="ak-mono text-[10px] text-[var(--text-dim)] shrink-0">{hint}</span>}
    </div>
    {children}
  </div>
);

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
  compact?: boolean;
}

export const Input: React.FC<InputProps> = ({
  mono = false,
  compact = false,
  className = "",
  ...rest
}) => (
  <input
    className={`ak-input ${compact ? "ak-input-sm" : ""} ${mono ? "ak-mono" : ""} ${className}`}
    {...rest}
  />
);

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  mono?: boolean;
  compact?: boolean;
}

export const Select: React.FC<SelectProps> = ({
  mono = false,
  compact = false,
  className = "",
  children,
  ...rest
}) => (
  <select
    className={`ak-select ${compact ? "ak-select-sm" : ""} ${mono ? "ak-mono" : ""} ${className}`}
    {...rest}
  >
    {children}
  </select>
);

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
}

export const Textarea: React.FC<TextareaProps> = ({
  mono = false,
  className = "",
  ...rest
}) => <textarea className={`ak-textarea ${mono ? "ak-mono" : ""} ${className}`} {...rest} />;

/* ==========================================================================
   RangeSlider — Industrial Step / Continuous Slider
   ========================================================================== */

export interface RangeSliderProps {
  label?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  onChange: (value: number) => void;
  presets?: number[];
  disabled?: boolean;
  id?: string;
  className?: string;
}

export const RangeSlider: React.FC<RangeSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  formatValue,
  onChange,
  presets,
  disabled = false,
  id,
  className = "",
}) => {
  const display = formatValue ? formatValue(value) : `${value}${unit}`;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-[var(--text-secondary)]">{label}</span>
          <span className="ak-mono text-[12px] font-semibold text-[var(--text-primary)] px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
            {display}
          </span>
        </div>
      )}
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="ak-slider"
      />
      {presets && presets.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap mt-0.5">
          {presets.map((p) => {
            const active = Math.abs(value - p) < 1e-6;
            return (
              <button
                key={p}
                type="button"
                disabled={disabled}
                onClick={() => onChange(p)}
                className={`ak-mono text-[10.5px] px-1.5 py-0.5 rounded-[2px] border transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)] font-semibold"
                    : "bg-[var(--bg-elevated)] text-[var(--text-muted)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                {formatValue ? formatValue(p) : `${p}${unit}`}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

/* ==========================================================================
   SegmentedControl — Stark Architectural Tab / Mode Selector
   ========================================================================== */

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: "xs" | "sm" | "md";
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
  fullWidth = false,
  className = "",
}: SegmentedControlProps<T>) {
  const pad =
    size === "xs"
      ? "px-2 py-1 text-[11px]"
      : size === "md"
        ? "px-3 py-1.5 text-[12.5px]"
        : "px-2.5 py-1 text-[12px]";

  return (
    <div
      className={`inline-flex items-stretch bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] p-0.5 gap-0.5 ${
        fullWidth ? "w-full" : ""
      } ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
            className={`relative inline-flex items-center justify-center gap-1.5 rounded-[1px] transition-colors cursor-pointer select-none whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${pad} ${
              fullWidth ? "flex-1" : ""
            } ${
              active
                ? "bg-[var(--active-bg)] text-[var(--active-text)] font-semibold shadow-[inset_0_-2px_0_var(--active-bar)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]/60"
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge}
          </button>
        );
      })}
    </div>
  );
}

/* ==========================================================================
   Banner & EmptyState
   ========================================================================== */

export interface BannerProps {
  tone?: "info" | "warn" | "danger" | "ok";
  title?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

const BANNER_TONES: Record<NonNullable<BannerProps["tone"]>, string> = {
  info: "border-l-[var(--accent-cyan)] bg-[var(--accent-cyan-soft)] text-[var(--text-primary)]",
  warn: "border-l-[var(--accent-amber)] bg-[var(--accent-amber-soft)] text-[var(--text-primary)]",
  danger: "border-l-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] text-[var(--text-primary)]",
  ok: "border-l-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] text-[var(--text-primary)]",
};

export const Banner: React.FC<BannerProps> = ({
  tone = "info",
  title,
  children,
  actions,
  className = "",
}) => (
  <div
    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 border border-[var(--border-default)] border-l-[3px] rounded-[2px] text-[12.5px] ${BANNER_TONES[tone]} ${className}`}
  >
    <div className="min-w-0">
      {title && <div className="font-semibold mb-0.5">{title}</div>}
      <div className="text-[var(--text-secondary)] leading-relaxed">{children}</div>
    </div>
    {actions && <div className="shrink-0 flex items-center gap-2">{actions}</div>}
  </div>
);

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className = "",
}) => (
  <div
    className={`flex flex-col items-center justify-center text-center py-10 px-6 border border-dashed border-[var(--border-default)] bg-[var(--bg-inset)]/60 rounded-[2px] ${className}`}
  >
    {icon && <div className="text-[var(--text-dim)] mb-2.5">{icon}</div>}
    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">{title}</div>
    {description && (
      <p className="text-[12px] text-[var(--text-muted)] mt-1 max-w-md mb-0">{description}</p>
    )}
    {action && <div className="mt-3.5">{action}</div>}
  </div>
);

/* ==========================================================================
   Overlay Stack, Focus Trap & Background Inert Manager (Modal + Palette)
   ========================================================================== */

interface OverlayEntry {
  id: symbol;
  getContainer: () => HTMLElement | null;
  onEscape: () => void;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const overlayStack: OverlayEntry[] = [];
let globalOverlayListenerAttached = false;

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("inert") && el.offsetParent !== null,
  );
}

function syncOverlayInertState(): void {
  const rootEl = document.getElementById("root");
  if (rootEl) {
    if (overlayStack.length > 0) {
      rootEl.setAttribute("inert", "");
      rootEl.setAttribute("aria-hidden", "true");
    } else {
      rootEl.removeAttribute("inert");
      rootEl.removeAttribute("aria-hidden");
    }
  }
  overlayStack.forEach((entry, idx) => {
    const el = entry.getContainer();
    if (!el) return;
    const isTop = idx === overlayStack.length - 1;
    if (isTop) {
      el.removeAttribute("inert");
      el.removeAttribute("aria-hidden");
    } else {
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    }
  });
}

function handleOverlayKeyDown(e: KeyboardEvent): void {
  if (overlayStack.length === 0) return;
  if (e.isComposing || e.keyCode === 229) return;
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return;

  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    top.onEscape();
    return;
  }

  if (e.key === "Tab") {
    const container = top.getContainer();
    if (!container) return;
    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      e.preventDefault();
      container.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !container.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

function handleOverlayFocusIn(e: FocusEvent): void {
  if (overlayStack.length === 0) return;
  const top = overlayStack[overlayStack.length - 1];
  const container = top?.getContainer();
  if (!container) return;
  const target = e.target as Node | null;
  if (target && container.contains(target)) return;
  const focusables = getFocusableElements(container);
  (focusables[0] ?? container).focus();
}

function ensureOverlayListeners(): void {
  if (globalOverlayListenerAttached || typeof window === "undefined") return;
  window.addEventListener("keydown", handleOverlayKeyDown, true);
  document.addEventListener("focusin", handleOverlayFocusIn, true);
  globalOverlayListenerAttached = true;
}

export function useOverlayDialog(
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  onEscape: () => void,
  autoFocus = true,
): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    ensureOverlayListeners();
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const entry: OverlayEntry = {
      id: Symbol("overlay"),
      getContainer: () => containerRef.current,
      onEscape: () => onEscapeRef.current(),
    };
    overlayStack.push(entry);
    syncOverlayInertState();

    const rafId = window.requestAnimationFrame(() => {
      syncOverlayInertState();
      if (!autoFocus) return;
      const container = containerRef.current;
      if (!container) return;
      const active = document.activeElement;
      if (active && container.contains(active)) return;
      const focusables = getFocusableElements(container);
      (focusables[0] ?? container).focus();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      const idx = overlayStack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) overlayStack.splice(idx, 1);
      syncOverlayInertState();
      if (prevFocus && prevFocus.isConnected && overlayStack.length === 0) {
        try {
          prevFocus.focus();
        } catch {
          // Ignore focus restoration errors
        }
      }
    };
  }, [open, containerRef, autoFocus]);
}

/* ==========================================================================
   Modal — Sharp Architectural Overlay Dialog
   ========================================================================== */

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  code?: string;
  widthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  code,
  widthClass = "max-w-xl",
  footer,
  children,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useOverlayDialog(open, dialogRef, onClose, true);

  if (!open) return null;

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--bg-overlay)] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`ak-panel ak-reticle w-full ${widthClass} max-h-[85vh] flex flex-col overflow-hidden outline-none`}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border-default)] bg-[var(--bg-elevated)]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 bg-[var(--accent-yellow)] shrink-0" />
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)] m-0 truncate">
              {title}
            </h3>
            {code && (
              <span className="ak-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                {code}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>
        <div className="p-4 overflow-y-auto ak-scroll flex-1">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 px-4 py-2.5 border-t border-[var(--border-default)] bg-[var(--bg-elevated)]/60">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
};
