import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type SectionUsage } from "./api";
import { Icon, Lu } from "./icons";
import type { Site } from "./types";
import { ReportBar } from "./components/ReportBar";
import { Segmented, Skeleton, StatTile } from "./components/ui";

/**
 * The Library's Section usage tab (/library?tab=sections, /section-usage) - the Section Gallery's counter: how many times each ready-made section was added, on how many
 * websites, and when last - for all websites or one. Each row shows a small picture of the section (the real section,
 * in the chosen website's brand) so it is easy to tell which is which. Counts adds: a section later removed or undone
 * still counts as one use.
 */
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const host = (url: string) => url.replace(/^https?:\/\//, "");

/** One picture per section and brand, shared by every row that shows it. */
const thumbCache = new Map<string, Promise<string>>();
function Thumb({ siteId, id, brand }: { siteId: string; id: string; brand: SectionUsage["brand"] }) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!siteId) return;
    let alive = true;
    const key = `${siteId}|${id}|${brand?.color ?? ""}`;
    if (!thumbCache.has(key)) thumbCache.set(key, api.sectionPreview(siteId, id, brand).then((r) => r.html));
    thumbCache.get(key)!.then((h) => alive && setHtml(h)).catch(() => { thumbCache.delete(key); if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [siteId, id, brand]);
  return (
    <span className="su-thumb" aria-hidden="true">
      {html ? <iframe ref={frame} title="" srcDoc={html} tabIndex={-1} sandbox="allow-same-origin" /> : <span className="su-thumb-ph">{failed ? "No preview" : ""}</span>}
    </span>
  );
}

/** The Library's Section usage tab: all websites (siteId "") or one; picking a website row narrows it to that one. */
export function SectionUsageTab({ siteId, sites, onPick }: { siteId: string; sites: Site[]; onPick: (id: string) => void }) {
  const [data, setData] = useState<SectionUsage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "used" | "unused">("all");

  const load = useCallback(() => {
    setLoading(true); setError("");
    api.sectionUsage(siteId || undefined).then(setData)
      .catch((e) => setError(e instanceof ApiError && e.status === 401 ? "Sign in again to see section usage." : (e as Error).message))
      .finally(() => setLoading(false));
  }, [siteId]);
  useEffect(load, [load]);

  const pick = (id: string) => { setOpen(null); onPick(id); };
  const site = sites.find((s) => s.id === siteId);
  const thumbSite = siteId || sites[0]?.id || ""; // pictures need a site's look: the chosen one, else the first
  const rows = (data?.sections ?? []).filter((r) => filter === "all" || (filter === "used") === r.count > 0);
  const max = Math.max(1, ...(data?.sections ?? []).map((r) => r.count));
  const counts = { all: data?.sections.length ?? 0, used: data?.sections.filter((r) => r.count > 0).length ?? 0 };
  const top = [...(data?.sections ?? [])].sort((a, b) => b.count - a.count)[0];
  const busiest = [...(data?.websites ?? [])].sort((a, b) => b.count - a.count)[0];

  return (
      <div className="lib-panel su-page">
        <p className="lib-lead">Every click on <b>Add to this page</b> in the Section Gallery is counted here{site ? <> for <b>{host(site.url)}</b></> : " for all websites"}. A section that was added and later removed still counts as one use.</p>
        {error && <div className="banner error">{error}</div>}
        {loading && !data && (
          <div className="stats-row" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="stat-tile"><Skeleton style={{ width: 90 }} /><Skeleton style={{ width: 40, height: 26, marginTop: 16 }} /></div>)}</div>
        )}
        {data && (
          <>
            <div className="stats-row">
              <StatTile label="Sections added" value={data.totals.adds} hint="Each click on Add to this page" />
              {site ? <StatTile label="Different sections" value={data.websites[0]?.sections ?? 0} hint="Used on this website" />
                : <StatTile label="Websites" value={data.totals.websites} hint="Using sections" />}
              <StatTile label="Sections used" value={<>{data.totals.sectionsUsed}<span className="stat-of num">/{data.totals.sections}</span></>} hint="Of the gallery" />
              <StatTile label={site ? "First added" : "Counting since"} value={data.totals.since ? new Date(data.totals.since).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "–"} />
            </div>

            {top?.count ? <section className="most-used"><h2>Most used sections</h2>
              {[...data.sections].filter(s=>s.count).sort((a,b)=>b.count-a.count).slice(0,5).map(s=><div key={s.id}><span>{s.name}</span><div><i style={{width:s.count/max*100+"%"}}/></div><b>{s.count}</b></div>)}
            </section>:null}
            <div className="tb-bar">
              <Segmented size="sm" aria-label="Show" value={filter} onValueChange={setFilter}
                items={[{ value: "all", label: `All (${counts.all})` }, { value: "used", label: `Used (${counts.used})` }, { value: "unused", label: `Not used yet (${counts.all - counts.used})` }]} />
              <span className="grow" />
              <button type="button" className="btn sm" onClick={load} disabled={loading}>{loading ? <span className="spin xs" /> : <Icon.Retry size={14} />}Refresh</button>
            </div>
            <div className="table-wrap">
              <table className="table-v su-table">
                <thead><tr><th>Section</th><th className="num">Times used</th>{!site && <th className="num">Websites</th>}<th>Last used</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <Fragment key={r.id}>
                      <tr className={r.count ? "su-row" : "dim"} onClick={() => !site && r.count && setOpen(open === r.id ? null : r.id)} style={{ cursor: !site && r.count ? "pointer" : "default" }}>
                        <td>
                          <div className="su-sec">
                            <Thumb siteId={thumbSite} id={r.id} brand={data.brand} />
                            <div><b>{r.name}</b><div className="tpl-sub">{r.category} · <code>{r.id}</code></div></div>
                          </div>
                        </td>
                        <td className="num"><span className="su-used"><span className="su-bar"><i style={{ width: `${(r.count / max) * 100}%` }} /></span><span className={`tpl-count ${r.count ? "on" : ""}`}>{r.count}</span></span></td>
                        {!site && <td className="num">{r.siteCount}</td>}
                        <td className="tpl-sub">{when(r.last)}{!site && r.count > 0 && (
                          <button type="button" className="su-more" aria-expanded={open === r.id} onClick={(e) => { e.stopPropagation(); setOpen(open === r.id ? null : r.id); }}>{open === r.id ? "Hide websites" : "Which websites"}</button>
                        )}</td>
                      </tr>
                      {open === r.id && (
                        <tr className="su-sites"><td colSpan={4}>
                          {r.sites.map((s) => <div key={s.id} className="tpl-use"><b>{host(s.url) || s.name}</b><span className="tpl-sub"> · used {s.count}× · last {when(s.last)}</span></div>)}
                        </td></tr>
                      )}
                    </Fragment>
                  ))}
                  {!rows.length && <tr><td colSpan={4} className="tpl-sub">Nothing here.</td></tr>}
                </tbody>
              </table>
            </div>

            {!site && (
              <section className="us-block">
                <h2>Websites</h2>
                <div className="table-wrap">
                  <table className="table-v">
                    <thead><tr><th>Website</th><th className="num">Sections added</th><th className="num">Different sections</th><th>Last added</th></tr></thead>
                    <tbody>
                      {data.websites.map((w) => (
                        <tr key={w.id} className="su-row" style={{ cursor: "pointer" }} onClick={() => pick(w.id)}>
                          <td><button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); pick(w.id); }}><b>{host(w.url) || w.name}</b></button><div className="tpl-sub">{w.name}</div></td><td className="num">{w.count}</td><td className="num">{w.sections}</td><td className="tpl-sub">{when(w.last)}</td>
                        </tr>
                      ))}
                      {!data.websites.length && <tr><td colSpan={4} className="tpl-sub">No sections added yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <ReportBar icon={<Lu.BarChart size={17} />} title="Usage report">
              {data.totals.adds === 0 ? <>No sections added from the gallery yet{site ? <> on <b>{host(site.url)}</b></> : ""}.</> : <>
                <span className="num">{data.totals.adds}</span> section{data.totals.adds === 1 ? "" : "s"} added{site ? <> to <b>{host(site.url)}</b></> : <> across <span className="num">{data.totals.websites}</span> website{data.totals.websites === 1 ? "" : "s"}</>},
                {" "}<span className="num">{data.totals.sectionsUsed}</span> of <span className="num">{data.totals.sections}</span> gallery sections used.
                {top && top.count > 0 && <> Most added: <b>{top.name}</b> (<span className="num">{top.count}</span>×).</>}
                {!site && busiest && busiest.count > 0 && <> Busiest website: <b>{host(busiest.url) || busiest.name}</b>.</>}
              </>}
            </ReportBar>
          </>
        )}
      </div>
  );
}
