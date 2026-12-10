import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../../icons";
import { cx } from "./cx";
import { useTween } from "./hooks";
import { InfoPopover } from "./tooltip";

/** Page title block: optional eyebrow, display-face title, one-line description, actions on the right. */
export function PageHeader({ eyebrow, title, description, actions, className }: {
  eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("page-header", className)}>
      <div className="page-header-text">
        {eyebrow && <div className="eyebrow page-eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {description && <p className="page-desc">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/** A section title inside a page, between groups of cards. */
export function SectionHeading({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cx("section-heading", className)}>
      <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
      {actions}
    </div>
  );
}

/** Empty or zero state: a framed icon, a title, one sentence, one action. */
export function EmptyState({ icon, title, description, action, compact, className }: {
  icon?: ReactNode; title: ReactNode; description?: ReactNode; action?: ReactNode; compact?: boolean; className?: string;
}) {
  return (
    <div className={cx("empty-state", compact && "compact", className)}>
      {icon && <div className="empty-icon viewfinder">{icon}</div>}
      <div>
        <div className="empty-title">{title}</div>
        {description && <p className="empty-desc">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/** A loading placeholder: give it the size of what it stands for. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" className={cx("skeleton", className)} style={style} />;
}

/** An animated number: it moves from the value on screen to the new one (still under reduced motion). */
export function Num({ value, format, className }: { value: number; format?: (n: number) => string; className?: string }) {
  const v = useTween(value);
  return <span className={cx("num", className)}>{format ? format(v) : Math.round(v).toLocaleString()}</span>;
}

/** A KPI tile: label, big value, one line of context. With `onOpen` the whole tile opens something. */
export function StatTile({ label, value, hint, info, onOpen, openLabel, tone, size = "md", muted, className, style, children }: {
  label: ReactNode; value: ReactNode; hint?: ReactNode; info?: ReactNode; onOpen?: () => void; openLabel?: string;
  tone?: "default" | "info" | "warning" | "success" | "danger"; size?: "sm" | "md" | "lg"; muted?: boolean; className?: string; style?: CSSProperties;
  /** A micro-visual pinned to the bottom (MiniMeter, ShareBar). */
  children?: ReactNode;
}) {
  return (
    <div className={cx("stat-tile", onOpen && "clickable", tone && tone !== "default" && `tone-${tone}`, className)} style={style}>
      {onOpen && <button type="button" className="stretch" onClick={onOpen} aria-label={openLabel ?? (typeof label === "string" ? `${label}: details` : "Details")} />}
      <div className="stat-label">
        <span className="stat-label-text">{label}</span>
        {info && <InfoPopover label={`About ${typeof label === "string" ? label.toLowerCase() : "this number"}`}>{info}</InfoPopover>}
        {onOpen && <Icon.ChevronRight size={14} className="stat-go" />}
      </div>
      <div className={cx("stat-value num", `size-${size}`, muted && "muted")}>{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
      {children && <div className="stat-extra">{children}</div>}
    </div>
  );
}

/** A thin share meter with a caption: a micro-visual for StatTile. */
export function MiniMeter({ value, total, caption, color = "var(--primary)", i = 0 }: { value: number; total: number; caption?: ReactNode; color?: string; i?: number }) {
  const p = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div className="mini-meter">
      <div className="mini-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p} aria-label={typeof caption === "string" ? caption : `${p}%`}>
        <div className="grow-x" style={{ width: `${p}%`, background: color, ["--i" as string]: i }} />
      </div>
      {caption && <div className="mini-caption"><span>{caption}</span><span className="num">{p}%</span></div>}
    </div>
  );
}

/** A labelled horizontal bar: width is the share of the total. */
export function ShareBar({ label, value, total, color = "var(--primary)", i = 0, suffix }: { label: ReactNode; value: number; total: number; color?: string; i?: number; suffix?: ReactNode }) {
  const p = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="share-bar">
      <div className="share-label">{label}</div>
      <div className="share-track"><div className="grow-x" style={{ width: `${p}%`, background: color, ["--i" as string]: i }} /></div>
      <div className="share-value num">{suffix ?? <>{value.toLocaleString()} <span className="share-pct">· {p}%</span></>}</div>
    </div>
  );
}

/** Status or tag. Colour always comes with words. */
export function Badge({ tone = "default", dot, children, className, title }: {
  tone?: "default" | "outline" | "info" | "warning" | "success" | "danger" | "dark"; dot?: boolean; children: ReactNode; className?: string; title?: string;
}) {
  return <span className={cx("badge", `badge-${tone}`, className)} title={title}>{dot && <span className="badge-dot" />}{children}</span>;
}

/** A flat bordered card; `pad={false}` for tables and lists that run to its edges. */
export function Card({ children, className, pad = true, style }: { children: ReactNode; className?: string; pad?: boolean; style?: CSSProperties }) {
  return <div className={cx("card-v", pad && "pad", className)} style={style}>{children}</div>;
}
