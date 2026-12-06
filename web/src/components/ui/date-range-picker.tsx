import { useEffect, useState } from "react";
import { Calendar, CalendarDay, CalendarGrid, CalendarHeading, CalendarNext, CalendarPrevious, CalendarWeekday, CalendarWeekdays, CalendarWeeks } from "@ui-sdk/react/calendar";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { Icon } from "../../icons";
import { Checkbox } from "./controls";
import { cx } from "./cx";

/** Local date as YYYY-MM-DD, and a local date-time as YYYY-MM-DDTHH:mm. */
const day = (d: Date) => d.toLocaleDateString("en-CA");
const stamp = (d: Date) => `${day(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export function formatRange(since: string, until: string) {
  if (!since && !until) return "Any time";
  const f = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `${since ? f(since) : "Start"} → ${until ? f(until) : "now"}`;
}

const PRESETS: Array<{ label: string; range: () => { since: string; until: string } }> = [
  { label: "Last 24 hours", range: () => ({ since: stamp(new Date(Date.now() - 864e5)), until: "" }) },
  { label: "Today", range: () => ({ since: `${day(new Date())}T00:00`, until: "" }) },
  { label: "Last 7 days", range: () => ({ since: `${day(addDays(new Date(), -6))}T00:00`, until: "" }) },
  { label: "Last 30 days", range: () => ({ since: `${day(addDays(new Date(), -29))}T00:00`, until: "" }) },
  { label: "This month", range: () => { const d = new Date(); return { since: `${day(new Date(d.getFullYear(), d.getMonth(), 1))}T00:00`, until: "" }; } },
  { label: "Any time", range: () => ({ since: "", until: "" }) },
];

/**
 * A date-time range (Calendar in a Popover). Takes and gives `YYYY-MM-DDTHH:mm` strings in local time; an empty
 * `until` is an open range up to now ("Until now"), and both empty is any time.
 */
export function DateTimeRangePicker({ since, until, onChange, label = "Date range", align = "start", className }: {
  since: string; until: string; onChange: (since: string, until: string) => void; label?: string; align?: "start" | "center" | "end"; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ since, until });
  useEffect(() => { if (open) setDraft({ since, until }); }, [open, since, until]);
  const today = day(new Date());
  const sDate = draft.since.slice(0, 10), sTime = draft.since.slice(11, 16) || "00:00";
  const openEnded = !draft.until;
  const eDate = draft.until ? draft.until.slice(0, 10) : today, eTime = draft.until.slice(11, 16) || "23:59";
  const apply = (s = draft.since, u = draft.until) => { onChange(s, u); setOpen(false); };

  return (
    <Popover open={open} onOpenChange={(o) => setOpen(o)}>
      <PopoverTrigger className={cx("btn range-trigger", (since || until) && "on", className)} aria-label={`${label}: ${formatRange(since, until)}`}>
        <Icon.Calendar size={15} /><span className="num">{formatRange(since, until)}</span>
      </PopoverTrigger>
      <PopoverContent side="bottom" align={align} sideOffset={6} collisionPadding={8} className="range-pop" aria-label={label}>
        <div className="range-presets">
          {PRESETS.map((p) => <button key={p.label} type="button" onClick={() => { const r = p.range(); apply(r.since, r.until); }}>{p.label}</button>)}
        </div>
        <div className="range-main">
          <Calendar mode="range" max={today} fixedWeeks weekdayFormat="two-letter"
            value={sDate ? [sDate, eDate] : null}
            onValueChange={(v) => { if (Array.isArray(v) && v[0] && v[1]) setDraft({ since: `${v[0]}T${sTime}`, until: openEnded && v[1] === today ? "" : `${v[1]}T${eTime}` }); }}>
            <div className="cal-head">
              <CalendarPrevious aria-label="Previous month"><Icon.ChevronRight size={15} className="flip-x" /></CalendarPrevious>
              <CalendarHeading />
              <CalendarNext aria-label="Next month"><Icon.ChevronRight size={15} /></CalendarNext>
            </div>
            <CalendarGrid>
              <CalendarWeekdays>{(i) => <CalendarWeekday index={i} />}</CalendarWeekdays>
              <CalendarWeeks>{(cell) => <CalendarDay value={cell.date} />}</CalendarWeeks>
            </CalendarGrid>
          </Calendar>
          <div className="range-times">
            <label className="field-inline">From
              <input className="input sm num" type="time" value={sTime} disabled={!sDate} onChange={(e) => setDraft((d) => ({ ...d, since: `${sDate}T${e.target.value || "00:00"}` }))} />
            </label>
            <label className="field-inline">To
              <input className="input sm num" type="time" value={openEnded ? "" : eTime} disabled={openEnded || !sDate} onChange={(e) => setDraft((d) => ({ ...d, until: `${eDate}T${e.target.value || "23:59"}` }))} />
            </label>
            <label className="check-row">
              <Checkbox checked={openEnded} disabled={!sDate} onCheckedChange={(c) => setDraft((d) => ({ ...d, until: c ? "" : `${eDate}T${eTime}` }))} />
              Until now
            </label>
          </div>
          <div className="range-foot">
            <button type="button" className="btn sm ghost" onClick={() => apply("", "")}>Clear</button>
            <span className="grow" />
            <PopoverClose className="btn sm">Cancel</PopoverClose>
            <button type="button" className="btn sm primary" disabled={!sDate} onClick={() => apply()}>Apply</button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
