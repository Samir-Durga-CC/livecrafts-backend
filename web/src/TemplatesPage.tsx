import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "./api";
import { Icon } from "./icons";
import type { Site, TemplateRow, TemplatesReport } from "./types";
import { AppShell } from "./components/shell/AppShell";
import { Badge, EmptyState, PageHeader, Segmented, Skeleton, StatTile } from "./components/ui";

/**
 * /templates - the template library at a glance: every template, how many times it is used and where.
 * "Used" = the shortcode is in a page or post (live or draft) or theme code rendered it on the front end.
 * Each page links to itself with ?lc_templates=1, which outlines and labels the template sections for editors.
 */
const uses = (t: TemplateRow) => t.usedOn.reduce((n, u) => n + Math.max(1, u.count), 0);
const isUsed = (t: TemplateRow) => t.usedOn.length > 0 || t.renderedAt.length > 0;
const withFlag = (url: string) => url + (url.includes("?") ? "&" : "?") + "lc_templates=1";
const ago = (iso: string) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };

export default function TemplatesPage() {
  const params = new URLSearchParams(location.search);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState(params.get("site") ?? localStorage.getItem("lc_site") ?? "");
  const [report, setReport] = useState<TemplatesReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"all" | "used" | "unused">("all");

  useEffect(() => {
    api.sites().then((s) => { setSites(s); if (!siteId && s[0]) setSiteId(s[0].id); }).catch((e) => setError(e instanceof ApiError && e.status === 401 ? "The backend asks for its token: open the main app once and enter it, then reload." : (e as Error).message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(() => {
    if (!siteId) return;
    setLoading(true); setError("");
    api.templates(siteId).then(setReport).catch((e) => setError((e as Error).message)).finally(() => setLoading(false));
  }, [siteId]);
  useEffect(load, [load]);

  const site = sites.find((s) => s.id === siteId);
  const rows = report?.components ?? [];
  const used = rows.filter(isUsed);
  const total = rows.reduce((n, t) => n + uses(t), 0);
  const shown = useMemo(() => rows.filter((t) => filter === "all" || (filter === "used") === isUsed(t)).sort((a, b) => uses(b) - uses(a) || a.id.localeCompare(b.id)), [rows, filter]);

  return (
    <AppShell active="templates">
      <div className="page route-enter tpl-v">
        <PageHeader title="Templates" eyebrow="Library"
          description={<>The assistant builds sections from these ready templates and only changes their content. A template is <b>used</b> when it is on a page or post (live or draft) or rendered by theme code.</>}
          actions={<>
            {sites.length > 1 && (
              <select className="select-native sm" value={siteId} onChange={(e) => { setSiteId(e.target.value); localStorage.setItem("lc_site", e.target.value); }} aria-label="Site">
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
            <button type="button" className="btn sm" onClick={load} disabled={loading || !siteId}>{loading ? <span className="spin xs" /> : <Icon.Retry size={14} />}Refresh</button>
          </>} />

        {error && <div className="banner error">{error}</div>}
        {report && !report.active && <div className="banner warn">{report.note ?? report.error ?? "The template library is not active on this site."}</div>}
        {loading && !report && (
          <div className="stats-row" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="stat-tile"><Skeleton style={{ width: 90 }} /><Skeleton style={{ width: 40, height: 26, marginTop: 16 }} /></div>)}</div>
        )}
        {!loading && !error && !sites.length && <EmptyState icon={<Icon.Globe size={22} />} title="No site connected" description="Connect a site in the chat to see its template library." action={<a className="btn" href="/">Open the chat</a>} />}

        {report?.active && (
          <>
            <div className="stats-row">
              <StatTile label="Templates used" value={<>{used.length}<span className="stat-of num">/{rows.length}</span></>} hint="On a page, a post or in theme code" />
              <StatTile label="Sections placed" value={total} hint="Across pages and posts" />
              <StatTile label="Not used yet" value={rows.length - used.length} hint="Ready for the assistant" />
              {report.version && <StatTile label="Library version" value={report.version} hint={site ? site.name : undefined} />}
            </div>

            <div className="tb-bar">
              <Segmented size="sm" aria-label="Show" value={filter} onValueChange={setFilter}
                items={[{ value: "all", label: `All (${rows.length})` }, { value: "used", label: `Used (${used.length})` }, { value: "unused", label: `Not used (${rows.length - used.length})` }]} />
              <span className="grow" />
              <span className="muted" style={{ fontSize: 12.5 }}>Open a page with <code>?lc_templates=1</code> as an editor to see its template sections outlined.</span>
            </div>

            <div className="table-wrap">
              <table className="table-v tpl-table">
                <thead><tr><th>Template</th><th className="num">Count</th><th>Status</th><th>Where it is used</th></tr></thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.id} className={isUsed(t) ? "" : "dim"}>
                      <td><b>{t.id}</b><div className="tpl-sub"><code>[{t.shortcode}]</code></div></td>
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
          </>
        )}
      </div>
    </AppShell>
  );
}
