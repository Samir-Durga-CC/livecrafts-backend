import { Icon } from "../icons";
import type { BoardSite, BoardTask } from "../types";
import { Checkbox, Tip, cx } from "../components/ui";
import { COLUMNS, ago, canStart, progressOf, runMeta, sessionUrl } from "./meta";
import { JiraKey, Labels, PriorityIcon, SiteDots } from "./parts";

interface ViewProps {
  tasks: BoardTask[];
  sites: Map<string, BoardSite>;
  selected: Set<string>;
  onSelect: (id: string, on: boolean) => void;
  onOpen: (id: string) => void;
  onStart: (t: BoardTask) => void;
  busy: Set<string>;
}

/** One task on the board: key, Jira, priority, title, labels, how far its sites are, and a dot per site. */
function TaskCard({ t, i, sites, selected, onSelect, onOpen, onStart, busy }: Omit<ViewProps, "tasks" | "selected"> & { t: BoardTask; i: number; selected: boolean }) {
  const p = progressOf(t);
  return (
    <article className={cx("tcard anim-rise", selected && "selected", t.archived && "archived")} style={{ ["--i" as string]: Math.min(i, 8) }}>
      <button type="button" className="stretch" onClick={() => onOpen(t.id)} aria-label={`Open ${t.key}: ${t.title}`} />
      <div className="tcard-top">
        <span className="tcard-check"><Checkbox checked={selected} onCheckedChange={(c) => onSelect(t.id, c)} aria-label={`Select ${t.key}`} /></span>
        <span className="tkey">{t.key}</span>
        {t.jira && <JiraKey jira={t.jira} />}
        <span className="grow" />
        <PriorityIcon p={t.priority} />
      </div>
      <div className="tcard-title">{t.title}</div>
      <Labels labels={t.labels} />
      <small className="task-domains">{t.runs.map(r=>sites.get(r.siteId)?.name).filter(Boolean).join(", ")} · {ago(t.updatedAt)}</small>
      <div className="tcard-foot">
        <SiteDots t={t} sites={sites} />
        <span className="grow" />
        <span className="tcard-meta num" title="Sites done">{p.done}/{p.total}</span>
        {canStart(t) && t.status !== "active" && (
          <Tip content={p.todo === p.total ? "Start on every site" : "Start the sites that are not done"}>
            <button type="button" className="icon-btn sm tcard-act" aria-label={`Start ${t.key}`} disabled={busy.has(t.id)} onClick={() => onStart(t)}>
              {busy.has(t.id) ? <span className="spin xs" /> : <Icon.Play size={13} />}
            </button>
          </Tip>
        )}
      </div>
    </article>
  );
}

/** Four columns, Jira style: To do, In progress, Needs you, Done. */
export function BoardColumns(p: ViewProps) {
  return (
    <div className="board">
      {COLUMNS.map((col) => {
        const list = p.tasks.filter((t) => t.status === col.status);
        return (
          <section key={col.status} id={`col-${col.status}`} className="bcol" aria-label={`${col.label}: ${list.length}`}>
            <header className="bcol-head" title={col.hint}>
              <span className={`bcol-dot s-${col.status}`} aria-hidden="true" />
              <h3>{col.label}</h3>
              <span className="bcol-count num">{list.length}</span>
            </header>
            <div className="bcol-list">
              {list.map((t, i) => <TaskCard key={t.id} t={t} i={i} sites={p.sites} selected={p.selected.has(t.id)} onSelect={p.onSelect} onOpen={p.onOpen} onStart={p.onStart} busy={p.busy} />)}
              {!list.length && <div className="bcol-empty">{col.status === "review" ? "Nothing waits for you." : col.status === "active" ? "Nothing is running." : col.status === "done" ? "Finished tasks land here." : "No task waiting to start."}</div>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * The progress map: a row per task, a column per site, each cell the state of that site's run - a link to its
 * session once it has one. Sticky task column and site header, so a wide map stays readable.
 */
export function ProgressMap({ tasks, sites, onOpen }: Pick<ViewProps, "tasks" | "sites" | "onOpen">) {
  const used = [...sites.values()].filter((s) => tasks.some((t) => t.runs.some((r) => r.siteId === s.id)));
  if (!tasks.length) return null;
  return (
    <div className="map-wrap thin-scroll">
      <table className="map">
        <thead>
          <tr>
            <th className="map-task" scope="col">Task</th>
            {used.map((s) => {
              const runs = tasks.flatMap((t) => t.runs.filter((r) => r.siteId === s.id));
              const done = runs.filter((r) => r.state === "done").length;
              return (
                <th key={s.id} scope="col" className="map-site">
                  <span className="map-site-name" title={s.url}>{s.name}</span>
                  <small className="num">{done}/{runs.length} done</small>
                </th>
              );
            })}
            <th scope="col" className="map-prog-h">Progress</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id}>
              <th scope="row" className="map-task">
                <button type="button" className="map-task-btn" onClick={() => onOpen(t.id)}>
                  <span className="tkey">{t.key}</span>
                  <span className="map-title">{t.title}</span>
                  <PriorityIcon p={t.priority} />
                </button>
              </th>
              {used.map((s) => {
                const r = t.runs.find((x) => x.siteId === s.id);
                if (!r) return <td key={s.id} className="map-cell"><span className="map-none" aria-label="Not on this site">–</span></td>;
                const m = runMeta(r);
                const body = <>{r.state === "running" ? <span className="spin xs" /> : <span className="map-dot" />}<span>{m.label}</span></>;
                const title = `${s.name}: ${m.label}${r.error ? ` - ${r.error}` : ""}${r.finishedAt ? ` (${ago(r.finishedAt)})` : ""}`;
                return (
                  <td key={s.id} className="map-cell">
                    {r.jobId
                      ? <a className={cx("map-chip", `st-${r.state}`)} style={{ ["--c" as string]: m.color }} href={sessionUrl(r)} title={`${title}. Open the session.`}>{body}</a>
                      : <span className={cx("map-chip", `st-${r.state}`)} style={{ ["--c" as string]: m.color }} title={title}>{body}</span>}
                  </td>
                );
              })}
              <td className="map-prog">{progressOf(t).done}/{t.runs.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
