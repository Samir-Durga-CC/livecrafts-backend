import type { ReactNode } from "react";
import { cx } from "./ui";

/**
 * The summary line at the foot of a page: what the numbers above add up to, in one sentence, and where to go next.
 * Only ever real figures from the page's own data - when there is nothing to say, the page leaves the bar out.
 */
export function ReportBar({ icon, title, children, actions, tone }: {
  icon: ReactNode; title: string; children: ReactNode; actions?: ReactNode; tone?: "warning" | "danger" | "success";
}) {
  return (
    <section className={cx("report-bar", tone && `tone-${tone}`)} aria-label={title}>
      <span className="report-ico" aria-hidden="true">{icon}</span>
      <div className="report-body"><b>{title}</b><p>{children}</p></div>
      {actions && <div className="report-acts">{actions}</div>}
    </section>
  );
}
