import { useEffect, useState, type ReactNode } from "react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Icon, Lu } from "../icons";
import { ReportBar } from "../components/ReportBar";
import { SiteGlyph } from "../components/shell/Shell";
import { useChecks } from "../siteChecks";
import { Segmented, Switch, Tip, confirmAction, toast, useMediaQuery, useTheme, type ThemePref } from "../components/ui";
import { api, type PluginRelease } from "../api";
import { ConnectionsSection } from "../components/Connections";
import { BoxMcpCard, SkillsSection } from "../components/SkillsSection";
import { BrowserHostingSection } from "../components/HostingSettings";
import { DesignSection, FullAccessBanner, McpSection, VoiceSection } from "../components/Dialogs";
import { ModelPicker } from "../components/ModelPicker";
import type { AccountInfo, ApprovalMode, Site } from "../types";
import { APPROVALS } from "./ApprovalMenu";
import { LAYOUTS, prefsWs, type Layout } from "./layout";
import { desktopSupported, disableDesktop, enableDesktop, setAllSitesMuted, setNotificationsMuted, setSiteMuted, useNotificationPrefs } from "../notify";

export type SettingsSection = "general" | "agent" | "skills" | "notifications" | "models" | "mcp" | "voice" | "design" | "browser" | "sites" | "account" | "screens";

const SECTIONS: { id: SettingsSection; label: string; icon: (p: { size?: number }) => ReactNode; group: string }[] = [
  { id: "general", label: "General", icon: Lu.Cog, group: "Workspace" },
  { id: "agent", label: "AI agent", icon: Lu.Bot, group: "Workspace" },
  { id: "skills", label: "Skills", icon: Lu.Sparkles, group: "Workspace" },
  { id: "notifications", label: "Notifications", icon: Lu.Bell, group: "Workspace" },
  { id: "sites", label: "WordPress sites", icon: Lu.WordPress, group: "Workspace" },
  { id: "models", label: "AI connections", icon: Lu.KeyRound, group: "Integrations" },
  { id: "mcp", label: "MCP servers", icon: Lu.Plug, group: "Integrations" },
  { id: "voice", label: "Voice", icon: Lu.Mic, group: "Integrations" },
  { id: "design", label: "Image and Figma", icon: Lu.Image, group: "Integrations" },
  { id: "browser", label: "Browser, hosting, speed", icon: Lu.AppWindow, group: "Integrations" },
  { id: "account", label: "Account", icon: Lu.UserRound, group: "You" },
  { id: "screens", label: "All screens", icon: Lu.LayoutGrid, group: "You" },
];

/**
 * Settings: everything that configures Livecrafts, in one place. The workspace itself (theme, layout, the first look
 * at a site), the assistant (model, approvals, full access, instructions), every integration, the sites, the account,
 * and a way to every other screen of the app.
 */
export function SettingsView({ initial = "general", sites, allSites, me, model, onModel, fallbackModel, approval, onApproval, layout, onLayout, onClose,
  onAddSite, onManageSites, onInstructions, onPassword, onToken, onJira, onSignOut, onSites, onHealthChanged }: {
  initial?: SettingsSection; sites: Site[]; /** WordPress and HTML websites. */ allSites: Site[]; me: { root: boolean; account: AccountInfo | null } | null;
  model: string; onModel: (id: string) => void; fallbackModel?: string;
  approval: ApprovalMode; onApproval: (m: ApprovalMode) => void;
  layout: Layout; onLayout: (l: Layout) => void; onClose: () => void;
  onAddSite: () => void; onManageSites: () => void; onInstructions: () => void; onPassword: () => void; onToken: () => void; onJira: () => void; onSignOut: () => void;
  onSites: () => void; onHealthChanged: () => void;
}) {
  const [tab, setTab] = useState<SettingsSection>(initial);
  const [theme, setTheme] = useTheme();
  const wide = useMediaQuery("(min-width: 820px)");
  const [layouts, setLayouts] = useState(() => localStorage.getItem("lc_layout_picker") !== "off");
  const [autoHealth, setAutoHealth] = useState(() => localStorage.getItem("lc_ws_autohealth") !== "off");
  const notePrefs = useNotificationPrefs();
  const acc = me?.account ?? null;
  const client = acc?.role === "client";
  const owner = !acc || acc.role === "owner" || me?.root;
  const groups = [...new Set(SECTIONS.map((s) => s.group))];
  const visible = SECTIONS.filter((s) => !client || ["general", "agent", "notifications", "account", "screens"].includes(s.id));

  return (
    <div className="st route-enter">
      <header className="st-head">
        <div className="grow"><h1>Settings</h1><p className="hp-sub">The workspace, the assistant, integrations and your account.</p></div>
        <button type="button" className="btn" onClick={onClose}><Icon.Close size={15} />Close</button>
      </header>
      <Tabs className="st-tabs" value={tab} onValueChange={(v) => { if (v) setTab(v as SettingsSection); }} orientation={wide ? "vertical" : "horizontal"}>
        <TabsList className="st-nav" aria-label="Settings sections">
          {groups.map((g) => visible.filter((s) => s.group === g).map((s, i) => (
            <TabsTab key={s.id} value={s.id} className={i === 0 ? "st-first" : undefined} data-group={i === 0 ? g : undefined}>
              <s.icon size={15} />{s.label}
            </TabsTab>
          )))}
        </TabsList>

        <TabsPanel value="general" className="st-panel">
          <Section title="Appearance">
            <Row label="Theme" hint="System follows your computer.">
              <Segmented<ThemePref> aria-label="Theme" value={theme} onValueChange={setTheme}
                items={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
            </Row>
            <Row label="Layout" hint="How the chat and the browser share the screen. Keys 1 to 4 switch it.">
              <select className="select-native" value={layout} onChange={(e) => onLayout(e.target.value as Layout)} aria-label="Layout">
                {LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </Row>
            <Row label="Browser on the left" hint="Swap the chat and the browser. Key S.">
              <Switch checked={prefsWs.swapped()} onCheckedChange={(on) => { prefsWs.setSwapped(on); onHealthChanged(); }} aria-label="Browser on the left" />
            </Row>
          </Section>
          <Section title="A site's first look">
            <Row label="Run the health check on first open" hint="Speed on phone and desktop, plugins, builder and suggestions, the first time you open a site.">
              <Switch checked={autoHealth} onCheckedChange={(on) => { setAutoHealth(on); localStorage.setItem("lc_ws_autohealth", on ? "on" : "off"); onHealthChanged(); }} aria-label="Run the health check on first open" />
            </Row>
          </Section>
        </TabsPanel>

        <TabsPanel value="agent" className="st-panel">
          <Section title="Model">
            <Row label="Model for new messages" hint="Kept in this browser. The default comes from the backend or the site.">
              <ModelPicker value={model} onChange={onModel} fallback={fallbackModel} />
            </Row>
          </Section>
          <Section title="Approvals">
            <RadioGroup className="st-choices" aria-label="Approvals" value={approval} onValueChange={(v) => onApproval(v as ApprovalMode)}>
              {APPROVALS.map((a) => (
                <label key={a.id} className={approval === a.id ? "st-choice on" : "st-choice"}>
                  <Radio value={a.id} className="st-radio"><RadioIndicator className="st-radio-dot" /></Radio>
                  <span className="grow"><b>{a.label}</b><small>{a.hint}</small></span>
                </label>
              ))}
            </RadioGroup>
            <p className="hp-note">Publishing, deleting, settings and plugin installs always ask, whatever you choose here.</p>
          </Section>
          <Section title="Behaviour">
            <Row label="Let me pick the layout" hint="Shows the layouts of a section before placing it.">
              <Switch checked={layouts} onCheckedChange={(on) => { setLayouts(on); localStorage.setItem("lc_layout_picker", on ? "on" : "off"); }} aria-label="Let me pick the layout" />
            </Row>
            <Row label="Your instructions" hint="What the assistant should always remember about how you work.">
              <button type="button" className="btn sm" onClick={onInstructions}>Edit instructions</button>
            </Row>
          </Section>
          {owner && <Section title="Access"><FullAccessBanner /></Section>}
        </TabsPanel>

        <TabsPanel value="sites" className="st-panel">
          <SitesPanel sites={sites} onAddSite={onAddSite} onManageSites={onManageSites} onSites={onSites} />
        </TabsPanel>

        <TabsPanel value="notifications" className="st-panel">
          <Section title="Overall notifications">
            <Row label="Enable notifications" hint="Turn off to mute all session, routine, escalation, and health alerts across DORA.">
              <Switch
                checked={!notePrefs.mutedAll}
                onCheckedChange={(on) => {
                  setNotificationsMuted(!on);
                  toast(on ? "Notifications enabled" : "All notifications muted");
                }}
                aria-label="Enable notifications"
              />
            </Row>
            {desktopSupported() && (
              <Row label="Desktop alerts (out of browser)" hint="Show OS notifications when DORA is in another tab or minimized.">
                <Switch
                  checked={notePrefs.desktop}
                  disabled={notePrefs.mutedAll}
                  onCheckedChange={(on) => {
                    if (on) {
                      void enableDesktop().then((ok) => {
                        if (ok) toast.success("Desktop alerts enabled");
                        else toast.error("Browser blocked desktop notifications. Allow them in site settings.");
                      });
                    } else {
                      disableDesktop();
                      toast("Desktop alerts turned off");
                    }
                  }}
                  aria-label="Desktop alerts"
                />
              </Row>
            )}
          </Section>
          <Section title="Per-website notifications">
            {sites.length === 0 ? (
              <p className="hp-note">No websites connected yet.</p>
            ) : (
              <>
                {sites.length > 1 && (
                  <Row label="All websites" hint={`${sites.filter((s) => !notePrefs.mutedSites.includes(s.id)).length} of ${sites.length} active`}>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="button" className="btn ghost sm" onClick={() => { setAllSitesMuted(sites.map((s) => s.id), false); toast("Unmuted all websites"); }}>Enable all</button>
                      <button type="button" className="btn ghost sm" onClick={() => { setAllSitesMuted(sites.map((s) => s.id), true); toast("Muted all websites"); }}>Mute all</button>
                    </div>
                  </Row>
                )}
                {sites.map((s) => {
                  const muted = notePrefs.mutedSites.includes(s.id);
                  return (
                    <Row key={s.id} label={s.name} hint={s.url}>
                      <Switch
                        checked={!muted}
                        disabled={notePrefs.mutedAll}
                        onCheckedChange={(on) => setSiteMuted(s.id, !on)}
                        aria-label={`Notifications for ${s.name}`}
                      />
                    </Row>
                  );
                })}
              </>
            )}
          </Section>
        </TabsPanel>

        <TabsPanel value="models" className="st-panel"><ConnectionsSection /></TabsPanel>
        <TabsPanel value="mcp" className="st-panel"><BoxMcpCard /><McpSection /></TabsPanel>
        <TabsPanel value="skills" className="st-panel"><SkillsSection canEdit={!client} /></TabsPanel>
        <TabsPanel value="voice" className="st-panel"><VoiceSection /></TabsPanel>
        <TabsPanel value="design" className="st-panel"><DesignSection /></TabsPanel>
        <TabsPanel value="browser" className="st-panel"><BrowserHostingSection sites={allSites} onSites={onSites} /></TabsPanel>

        <TabsPanel value="account" className="st-panel">
          <Section title="You">
            {acc ? <p className="st-who"><b>{acc.name}</b><span className="mono">{acc.email}</span><span className="badge badge-outline">{acc.role}</span></p>
              : <p className="hp-note">{me?.root ? "Signed in with the backend's root key." : "This backend is open: no accounts yet."}</p>}
            <div className="row-gap">
              {acc && <button type="button" className="btn sm" onClick={onPassword}>Change password</button>}
              {!acc && <button type="button" className="btn sm" onClick={onToken}>Backend access token</button>}
              {acc && <button type="button" className="btn ghost sm" onClick={onSignOut}>Sign out</button>}
            </div>
          </Section>
          {!client && <Section title="Jira"><Row label="Jira" hint="Tasks and comments sync with your Jira projects."><button type="button" className="btn sm" onClick={onJira}>Connect Jira</button></Row></Section>}
        </TabsPanel>

        <TabsPanel value="screens" className="st-panel">
          <Section title="Every screen">
            <div className="st-links">
              {!client && <Link href="/model-usage" icon={<Icon.Gauge size={16} />} title="Model usage" text="Tokens and cost by model, site and day." />}
              {!client && <Link href="/templates" icon={<Icon.Layout size={16} />} title="Templates" text="The section library and how sites use it." />}
              {!client && <Link href="/section-usage" icon={<Icon.Grid size={16} />} title="Section usage" text="Which sections went where." />}
              {!client && <Link href="/components" icon={<Icon.Code size={16} />} title="Components" text="The building blocks the assistant places." />}
              {owner && <Link href="/admin" icon={<Icon.Shield size={16} />} title="Admin" text="Accounts, sessions, logs and limits." />}
            </div>
          </Section>
        </TabsPanel>
      </Tabs>
    </div>
  );
}

/** The newest Livecrafts plugin from the update feed: its version, and the zip to upload in WordPress. */
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
/** "1.2.10" vs "1.2.9": numeric parts compared in order. */
const older = (a: string, b: string) => {
  const x = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0), y = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

/**
 * WordPress sites: how to connect one (the plugin, then the site), every connected site with its live connection and
 * plugin version, and one line that sums it up.
 */
function SitesPanel({ sites, onAddSite, onManageSites, onSites }: { sites: Site[]; onAddSite: () => void; onManageSites: () => void; onSites: () => void }) {
  const [rel, setRel] = useState<PluginRelease | null>(null);
  const [relErr, setRelErr] = useState("");
  const live = useChecks(sites);
  useEffect(() => { api.pluginRelease().then(setRel, (e) => setRelErr((e as Error).message)); }, []);
  const checked = sites.filter((s) => live.get(s.id));
  const down = checked.filter((s) => { const c = live.get(s.id)!; return !!c.error || c.status?.ok === false; });
  const outdated = rel ? checked.filter((s) => { const v = live.get(s.id)?.status?.plugin; return v && older(v, rel.version); }) : [];
  return (
    <>
      <section className="wp-hero" aria-labelledby="wp-hero-title">
        <span className="wp-hero-mark" aria-hidden="true"><Lu.WordPress size={26} /></span>
        <div className="wp-hero-body">
          <h3 id="wp-hero-title">Connect a WordPress site</h3>
          <p>The Livecrafts plugin lets the agent see and change a site safely: every change is a draft first and can be undone.</p>
          <ol className="wp-steps">
            <li><span className="num">1</span>Download the plugin</li>
            <li><span className="num">2</span>In WordPress: Plugins › Add New › Upload, then Activate</li>
            <li><span className="num">3</span>Connect the site here with its address</li>
          </ol>
          <PluginDownload rel={rel} err={relErr} onConnect={onAddSite} />
        </div>
      </section>

      <Section title="Connected sites" actions={<>
        <button type="button" className="btn ghost sm" onClick={live.recheck}><Lu.RefreshCw size={14} />Check again</button>
        <button type="button" className="btn sm" onClick={onManageSites}>Manage</button>
      </>}>
        {sites.length === 0 ? <p className="hp-note">No sites yet. Install the plugin on a site, then connect it above.</p> : (
          <div className="table-wrap st-sites-wrap">
            <table className="table-v st-sites-table">
              <thead><tr><th>Website</th><th>Connection</th><th>Plugin</th><th>Hosting</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {sites.map((s) => {
                  const c = live.get(s.id);
                  const bad = !!c && (!!c.error || c.status?.ok === false);
                  const v = c?.status?.plugin;
                  return (
                    <tr key={s.id}>
                      <td><span className="st-site"><SiteGlyph name={s.name} /><span><b>{s.name}</b><small className="mono">{host(s.url)}</small></span></span></td>
                      <td>{!c ? <span className="cell-muted"><span className="spin" aria-hidden="true" />Checking</span>
                        : bad ? <span className="net bad"><span className="net-dot" aria-hidden="true" />Can’t reach</span>
                        : <span className="net ok"><span className="net-dot" aria-hidden="true" />Online{c.status?.ms ? <span className="num cell-muted"> {c.status.ms} ms</span> : null}</span>}</td>
                      <td>{v ? <span className="st-ver"><span className="mono">{v}</span>{rel && older(v, rel.version) && <span className="badge badge-warning">Update to {rel.version}</span>}</span> : <span className="cell-muted">–</span>}</td>
                      <td>{s.hosting ? <span className="badge badge-success">Linked</span> : <span className="cell-muted">Not linked</span>}</td>
                      <td className="st-site-acts">
                        <Tip content={`Disconnect ${s.name}`}>
                          <button type="button" className="btn ghost sm" onClick={async () => {
                            if (!(await confirmAction({ title: `Disconnect ${s.name}?`, description: `The assistant can no longer change ${host(s.url)}. Nothing on the site itself is changed, and you can connect it again any time.`, confirmLabel: "Disconnect", destructive: true }))) return;
                            try { await api.deleteSite(s.id); toast.success(`${s.name} disconnected`); onSites(); }
                            catch (e) { toast.error((e as Error).message); }
                          }}>Disconnect</button>
                        </Tip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {sites.length > 0 && (
        <ReportBar icon={<Lu.Activity size={17} />} title="Connection report" tone={down.length ? "danger" : outdated.length ? "warning" : checked.length === sites.length ? "success" : undefined}
          actions={down.length > 0 && <button type="button" className="btn sm" onClick={onManageSites}>Fix connection</button>}>
          {checked.length < sites.length ? <>Checking <span className="num">{sites.length - checked.length}</span> of <span className="num">{sites.length}</span> sites…</>
            : <><span className="num">{sites.length}</span> site{sites.length === 1 ? "" : "s"} connected: <b className="num">{sites.length - down.length}</b> online{down.length ? <>, <b className="num">{down.length}</b> can’t be reached ({down.map((s) => s.name).join(", ")})</> : ""}.</>}
          {outdated.length > 0 && <> <span className="num">{outdated.length}</span> plugin{outdated.length === 1 ? " is" : "s are"} older than {rel!.version}: update {outdated.length === 1 ? "it" : "them"} from the site’s health report (Plugins).</>}
          {checked.length === sites.length && !down.length && !outdated.length && " Every plugin is up to date."}
        </ReportBar>
      )}
    </>
  );
}

function PluginDownload({ rel, err, onConnect }: { rel: PluginRelease | null; err: string; onConnect: () => void }) {
  const [zipUrl, setZipUrl] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.pluginZipUrl().then(setZipUrl).catch(() => {}); }, []);
  const download = async () => {
    setBusy(true);
    try { const v = await api.downloadPlugin(); toast.success(`Downloaded livecrafts.zip${v ? ` (${v})` : ""}`); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const zipName = rel?.version ? `livecrafts-${rel.version}.zip` : "livecrafts.zip";
  return (
    <>
      <div className="wp-hero-acts">
        <button type="button" className="btn" onClick={() => void download()} disabled={busy || (!rel && !err)} data-pending={busy || undefined}>
          <Lu.Download size={15} />{busy ? "Downloading…" : `Download ${zipName}`}
        </button>
        <a
          href={zipUrl || "#"}
          download={zipName}
          draggable={!!zipUrl}
          onDragStart={(e) => {
            if (!zipUrl) return;
            e.dataTransfer.effectAllowed = "copy";
            e.dataTransfer.setData("DownloadURL", `application/zip:${zipName}:${zipUrl}`);
          }}
          onClick={(e) => { if (!zipUrl) { e.preventDefault(); void download(); } }}
          className={`qs-drag${zipUrl ? "" : " disabled"}`}
          title="Drag onto Desktop or a folder"
        >
          <Lu.Plug size={14} />
          <span>Drag to Desktop</span>
        </a>
        <button type="button" className="btn primary" onClick={onConnect}><Lu.Link size={15} />Connect a site</button>
      </div>
      <small className="wp-hero-note">{err ? `The update feed did not answer: ${err}` : rel
        ? `Livecrafts ${rel.version}, newest on the ${rel.channel} channel${rel.lastUpdated ? `, released ${rel.lastUpdated.slice(0, 10)}` : ""}. Needs WordPress ${rel.requires}+ and PHP ${rel.requiresPhp}+.`
        : "Checking the newest version…"}</small>
    </>
  );
}

function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="st-sec">
      <div className="hp-sec-head"><h3>{title}</h3><span className="grow" />{actions}</div>
      {children}
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="st-row">
      <div className="grow"><b>{label}</b>{hint && <small>{hint}</small>}</div>
      <div className="st-control">{children}</div>
    </div>
  );
}

function Link({ href, icon, title, text }: { href: string; icon: ReactNode; title: string; text: string }) {
  return <a className="st-link" href={href}>{icon}<span className="grow"><b>{title}</b><small>{text}</small></span><Icon.ChevronRight size={15} /></a>;
}
