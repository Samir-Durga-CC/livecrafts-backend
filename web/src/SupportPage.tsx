import { useCallback, useEffect, useMemo, useState } from "react";
import { ErrorNote, humanizeError } from "./components/ErrorNote";
import { api } from "./api";
import { RunJiraModal } from "./components/RunJiraModal";
import { AppShell } from "./components/shell/AppShell";
import { Badge, Card, EmptyState, PageHeader, SectionHeading, Segmented, SidePanel, Skeleton, StatTile, usePoll } from "./components/ui";
import { Icon } from "./icons";
import type { AutopilotEscalation, AutopilotState, Site } from "./types";

const SEV_TONE: Record<AutopilotEscalation["severity"], "danger" | "warning" | "default"> = {
  P1: "danger",
  P2: "warning",
  P3: "default",
};

export default function SupportPage() {
  const [data, setData] = useState<AutopilotState | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [error, setError] = useState("");
  const [sev, setSev] = useState("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<AutopilotEscalation | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [ap, s] = await Promise.all([api.autopilot(), api.sites()]);
      setData(ap);
      setSites(s);
      setError("");
    } catch (e) {
      setError((e as Error).message || "Could not load support queue");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  usePoll(() => { if (!selected && !jiraOpen) void load(); }, 15_000, [selected, jiraOpen]);

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const siteName = (id: string) => siteMap.get(id)?.name ?? id;

  const filtered = useMemo(() => {
    const list = data?.escalations ?? [];
    const needle = q.trim().toLowerCase();
    return list.filter((e) => {
      if (sev !== "all" && e.severity !== sev) return false;
      if (!needle) return true;
      return `${e.taskKey} ${e.title} ${siteName(e.siteId)} ${e.what} ${e.jira ?? ""}`.toLowerCase().includes(needle);
    });
  }, [data, sev, q, siteMap]);

  const p1 = (data?.escalations ?? []).filter((e) => e.severity === "P1").length;
  const p2 = (data?.escalations ?? []).filter((e) => e.severity === "P2").length;

  return (
    <AppShell active="support" badges={data?.escalations.length ? { support: data.escalations.length } : undefined}>
      <div className="page route-enter">
        <PageHeader
          eyebrow="Escalations & Jira"
          title="Support"
          description="Issues the AI agent could not resolve on its own, with concise logs and chat handoff."
          actions={
            <button type="button" className="btn primary" onClick={() => setJiraOpen(true)}>
              <Icon.Link size={15} /> Run Jira ticket
            </button>
          }
        />

        {error && (
          <Card style={{ borderColor: "var(--danger-line)", background: "var(--danger-bg)", padding: 14, marginBottom: 16 }}>
            <strong style={{ color: "var(--danger)" }}>Could not load support queue:</strong> {error}
          </Card>
        )}

        {!data && !error ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="stats-row"><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /></div>
            <Skeleton style={{ height: 200 }} />
          </div>
        ) : data && (
          <div style={{ display: "grid", gap: 20 }}>
            <div className="stats-row">
              <StatTile label="Open escalations" value={data.escalations.length} tone={data.escalations.length ? "danger" : undefined} />
              <StatTile label="P1 critical" value={p1} tone={p1 ? "danger" : undefined} />
              <StatTile label="P2 high" value={p2} tone={p2 ? "warning" : undefined} />
              <StatTile label="Waiting approval" value={data.approvals.length} tone={data.approvals.length ? "warning" : undefined} />
            </div>

            <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
              <Segmented
                aria-label="Filter by severity"
                value={sev}
                onValueChange={setSev}
                items={[
                  { value: "all", label: "All" },
                  { value: "P1", label: "P1" },
                  { value: "P2", label: "P2" },
                  { value: "P3", label: "P3" },
                ]}
              />
              <input className="input" style={{ maxWidth: 280 }} placeholder="Search ticket, site, or error…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>

            <div>
              <SectionHeading title="Escalation queue" />
              {filtered.length === 0 ? (
                <EmptyState icon={<Icon.Check size={20} />} title="No escalations in queue" description="When an automated run fails and needs a person, it appears here with what the agent tried." />
              ) : (
                <div style={{ display: "grid", gap: 10 }}>
                  {filtered.map((e) => (
                    <button
                      type="button"
                      className="card"
                      key={`${e.taskId}-${e.siteId}`}
                      style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, cursor: "pointer", textAlign: "left", width: "100%" }}
                      onClick={() => setSelected(e)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Badge tone={SEV_TONE[e.severity]}>{e.severity}</Badge>
                          <span className="mono muted" style={{ fontSize: 12 }}>{e.taskKey}</span>
                          {e.jira && <Badge tone="outline">{e.jira}</Badge>}
                          <strong>{siteName(e.siteId)}</strong>
                        </div>
                        <div style={{ fontWeight: 500, marginTop: 4 }}>{e.title}</div>
                        <div className="muted support-what">{humanizeError(e.what).title}</div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                        <span className="muted num" style={{ fontSize: 12 }}>{new Date(e.since).toLocaleDateString()}</span>
                        <Icon.ChevronRight size={16} />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <SidePanel
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? `${selected.taskKey} · ${siteName(selected.siteId)}` : ""}
        description={selected?.title}
      >
        {selected && (
          <div style={{ display: "grid", gap: 16 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Badge tone={SEV_TONE[selected.severity]}>{selected.severity}</Badge>
              {selected.jira && <Badge tone="outline">Jira {selected.jira}</Badge>}
              <span className="muted num" style={{ fontSize: 12 }}>Since {new Date(selected.since).toLocaleString()}</span>
            </div>

            <div>
              <div className="field-label" style={{ marginBottom: 4 }}>What’s wrong</div>
              <ErrorNote text={selected.what} />
            </div>

            <div>
              <div className="field-label" style={{ marginBottom: 4 }}>What the agent tried</div>
              <Card style={{ padding: 12, fontSize: 13.5 }}>{selected.tried}</Card>
            </div>

            <div>
              <div className="field-label" style={{ marginBottom: 4 }}>Next step</div>
              <Card style={{ padding: 12, fontSize: 13.5 }}>{selected.nextStep}</Card>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
              {selected.jobId && (
                <a className="btn primary" href={`/?site=${encodeURIComponent(selected.siteId)}&job=${encodeURIComponent(selected.jobId)}`}>
                  <Icon.Chat size={15} /> Inspect full chat
                </a>
              )}
              <a className="btn ghost" href="/tasks">Open board</a>
            </div>
          </div>
        )}
      </SidePanel>

      <RunJiraModal open={jiraOpen} onClose={() => setJiraOpen(false)} sites={sites} onCreated={() => void load()} />
    </AppShell>
  );
}
