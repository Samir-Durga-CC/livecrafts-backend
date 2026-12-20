import {docFor} from "./ComponentsPage";
import { useRef,useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "./api";
import { Icon, Lu } from "./icons";
import type { Site, TemplateRow, TemplatesReport } from "./types";
import { ReportBar } from "./components/ReportBar";
import { Badge, EmptyState, Segmented, Skeleton, StatTile } from "./components/ui";

/**
 * The Library's Templates tab (/library, /templates) - the template library at a glance: every template, how many times it is used and where.
 * "Used" = the shortcode is in a page or post (live or draft) or theme code rendered it on the front end.
 * Each page links to itself with ?lc_templates=1, which outlines and labels the template sections for editors.
 */
const uses = (t: TemplateRow) => t.usedOn.reduce((n, u) => n + Math.max(1, u.count), 0);
const isUsed = (t: TemplateRow) => t.usedOn.length > 0 || t.renderedAt.length > 0;
const withFlag = (url: string) => url + (url.includes("?") ? "&" : "?") + "lc_templates=1";
const ago = (iso: string) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };

/** The Library's Templates tab, for one website. */
function TemplateThumb({siteId,row}:{siteId:string;row:TemplateRow}){
  const box=useRef<HTMLDivElement>(null);
  const [markup,setMarkup]=useState("");
  useEffect(()=>{
    let active=true;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      api.renderTemplate(siteId,row.id,row.variants?.[0]).then(r=>{
        if(active)setMarkup(docFor({...r,css:r.css??[]},1280));
      }).catch(()=>{if(active)setMarkup("unavailable")});
    });
    if(box.current)observer.observe(box.current);
    return ()=>{active=false;observer.disconnect()};
  },[siteId,row]);
  return <div className="template-thumb" ref={box}>{markup==="unavailable"?"No preview":markup?
    <iframe sandbox="" tabIndex={-1} title={row.id+" preview"} srcDoc={markup}/>:"Loading…"}</div>;
}

export function TemplatesTab({ siteId, site }: { siteId: string; site?: Site }) {
  const [report, setReport] = useState<TemplatesReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"all" | "used" | "unused">("all");

  const load = useCallback(() => {
    if (!siteId) return;
    setLoading(true); setError("");
    api.templates(siteId).then(setReport).catch((e) => setError(e instanceof ApiError && e.status === 401 ? "Sign in again to see the templates." : (e as Error).message)).finally(() => setLoading(false));
  }, [siteId]);
  useEffect(load, [load]);

  const [query,search]=useState("");
  const rows = report?.components ?? [];
  const used = rows.filter(isUsed);
  const total = rows.reduce((n, t) => n + uses(t), 0);
  const top = [...used].sort((a, b) => uses(b) - uses(a))[0];
  const shown = useMemo(() => rows.filter(t=>(t.title+" "+t.id).toLowerCase().includes(query.trim().toLowerCase())&&(filter === "all" || (filter === "used") === isUsed(t))).sort((a, b) => uses(b) - uses(a) || a.id.localeCompare(b.id)), [rows, filter,query]);

  return (
      <div className="lib-panel tpl-v">
        {error && <div className="banner error">{error}</div>}
        {report && !report.active && <div className="banner warn">{report.note ?? report.error ?? "The template library is not active on this site."}</div>}
        {loading && !report && (
          <div className="stats-row" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="stat-tile"><Skeleton style={{ width: 90 }} /><Skeleton style={{ width: 40, height: 26, marginTop: 16 }} /></div>)}</div>
        )}
        {!siteId && <EmptyState icon={<Icon.Globe size={22} />} title="No website connected" description="Connect a WordPress site to see its template library." action={<a className="btn" href="/">Go to your websites</a>} />}

        {report?.active && (
          <>
            <div className="stats-row">
              <StatTile label="Templates used" value={<>{used.length}<span className="stat-of num">/{rows.length}</span></>} hint="On a page, a post or in theme code" />
              <StatTile label="Sections placed" value={total} hint="Across pages and posts" />
              <StatTile label="Not used yet" value={rows.length - used.length} hint="Ready for the assistant" />
              {report.version && <StatTile label="Library version" value={report.version} hint={site ? site.name : undefined} />}
            </div>

            <div className="tb-bar"><input type="search" aria-label="Search templates" value={query} placeholder="Search templates…" onChange={e=>search(e.target.value)}/>
              <Segmented size="sm" aria-label="Show" value={filter} onValueChange={setFilter}
                items={[{ value: "all", label: `All (${rows.length})` }, { value: "used", label: `Used (${used.length})` }, { value: "unused", label: `Not used (${rows.length - used.length})` }]} />
              <span className="grow" />
              <button type="button" className="btn sm" onClick={load} disabled={loading}>{loading ? <span className="spin xs" /> : <Icon.Retry size={14} />}Refresh</button>
            </div>

            <div className="table-wrap">
              <table className="table-v tpl-table">
                <thead><tr><th>Template</th><th className="num">Count</th><th>Status</th><th>Where it is used</th></tr></thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.id} className={isUsed(t) ? "" : "dim"}>
                      <td><TemplateThumb key={t.id} siteId={siteId} row={t}/><b>{t.title||t.id}</b>{t.preview&&/^https?:\/\//.test(t.preview)&&<a className="btn sm" href={t.preview} target="_blank" rel="noreferrer">Preview ↗</a>}<div className="tpl-sub"><code>[{t.shortcode}]</code></div></td>
                      <td className="num"><span className={`tpl-count ${isUsed(t) ? "on" : ""}`}>{uses(t)}</span></td>
                      <td>{isUsed(t) ? <Badge tone="success" dot>Used</Badge> : <Badge tone="outline">Not used</Badge>}</td>
                      <td>
                        {t.usedOn.map((u) => (
                          <div key={u.post} className="tpl-use">
                            <a href={withFlag(u.url)} target="_blank" rel="noreferrer">{u.title || "(no title)"}</a>
                            <span className="tpl-sub"> · {u.in.join(" + ")}{u.count > 1 ? ` · ×${u.count}` : ""} · {u.status}</span>
                          </div>
                        ))}
                        {t.renderedAt.map((r) => <div key={r.path} className="tpl-use"><code>{r.path}</code><span className="tpl-sub"> · rendered by theme code · {ago(r.last)}</span></div>)}
                        {!isUsed(t) && <span className="tpl-sub">–</span>}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && <tr><td colSpan={4} className="tpl-sub">Nothing here.</td></tr>}
                </tbody>
              </table>
            </div>

            <ReportBar icon={<Lu.FileText size={17} />} title="Template report"
              actions={site && <a className="btn sm" href={withFlag(site.url)} target="_blank" rel="noreferrer"><Lu.ExternalLink size={14} />See them on the site</a>}>
              <b className="num">{used.length}</b> of <span className="num">{rows.length}</span> templates are in use on {site?.name ?? "this site"}, <span className="num">{total}</span> section{total === 1 ? "" : "s"} placed in all.
              {top ? <> Most used: <b>{top.id}</b> (<span className="num">{uses(top)}</span>×).</> : " None is placed yet."}
              {" "}Open a page with <code>?lc_templates=1</code> as an editor to see its template sections outlined.
            </ReportBar>
          </>
        )}
      </div>
  );
}
