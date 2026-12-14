import { useEffect, useState, type ReactNode } from "react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Icon } from "../icons";
import { Segmented, Switch, Tip, confirmAction, toast, useMediaQuery, useTheme, type ThemePref } from "../components/ui";
import { api, type PluginRelease } from "../api";
import { ConnectionsSection } from "../components/Connections";
import { BrowserHostingSection, DesignSection, FullAccessBanner, McpSection, VoiceSection } from "../components/Dialogs";
import { ModelPicker } from "../components/ModelPicker";
import type { AccountInfo, ApprovalMode, Site } from "../types";
import { APPROVALS } from "./ApprovalMenu";
import { LAYOUTS, prefsWs, type Layout } from "./layout";

export type SettingsSection = "general" | "agent" | "models" | "mcp" | "voice" | "design" | "browser" | "sites" | "account" | "screens";

const SECTIONS: { id: SettingsSection; label: string; icon: (p: { size?: number }) => ReactNode; group: string }[] = [
  { id: "general", label: "General", icon: Icon.Settings, group: "Workspace" },
  { id: "agent", label: "AI agent", icon: Icon.Sparkle, group: "Workspace" },
  { id: "sites", label: "Sites", icon: Icon.Globe, group: "Workspace" },
  { id: "models", label: "AI connections", icon: Icon.Key, group: "Integrations" },
  { id: "mcp", label: "MCP servers", icon: Icon.Plug, group: "Integrations" },
  { id: "voice", label: "Voice", icon: Icon.Mic, group: "Integrations" },
  { id: "design", label: "Image and Figma", icon: Icon.Image, group: "Integrations" },
  { id: "browser", label: "Browser, hosting, speed", icon: Icon.Window, group: "Integrations" },
  { id: "account", label: "Account", icon: Icon.Users, group: "You" },
  { id: "screens", label: "All screens", icon: Icon.Grid, group: "You" },
];

/**
 * Settings: everything that configures Livecrafts, in one place. The workspace itself (theme, layout, the first look
 * at a site), the assistant (model, approvals, full access, instructions), every integration, the sites, the account,
 * and a way to every other screen of the app.
 */
export function SettingsView({ initial = "general", sites, me, model, onModel, fallbackModel, approval, onApproval, layout, onLayout, onClose,
  onAddSite, onManageSites, onInstructions, onPassword, onToken, onJira, onSignOut, onSites, onHealthChanged }: {
  initial?: SettingsSection; sites: Site[]; me: { root: boolean; account: AccountInfo | null } | null;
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
  const acc = me?.account ?? null;
  const client = acc?.role === "client";
  const owner = !acc || acc.role === "owner" || me?.root;
  const groups = [...new Set(SECTIONS.map((s) => s.group))];
  const visible = SECTIONS.filter((s) => !client || ["general", "agent", "account", "screens"].includes(s.id));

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
          <Section title="Connected sites" actions={<><button type="button" className="btn sm" onClick={onManageSites}>Manage</button><button type="button" className="btn primary sm" onClick={onAddSite}><Icon.Plus size={14} />Connect a site</button></>}>
            {sites.length === 0 ? <p className="hp-note">No sites yet. Connect one with the Livecrafts plugin installed.</p> : (
              <ul className="st-sites">
                {sites.map((s) => (
                  <li key={s.id}>
                    <Icon.Globe size={15} />
                    <span className="grow"><b>{s.name}</b><small className="mono">{s.url.replace(/^https?:\/\//, "")}</small></span>
                    {s.hosting ? <span className="badge badge-success">Hosting linked</span> : <span className="badge badge-outline">No hosting</span>}
                    <Tip content={`Disconnect ${s.name}`}>
                      <button type="button" className="btn ghost sm" onClick={async () => {
                        if (!(await confirmAction({ title: `Disconnect ${s.name}?`, description: `The assistant can no longer change ${s.url.replace(/^https?:\/\//, "")}. Nothing on the site itself is changed, and you can connect it again any time.`, confirmLabel: "Disconnect", destructive: true }))) return;
                        try { await api.deleteSite(s.id); toast.success(`${s.name} disconnected`); onSites(); }
                        catch (e) { toast.error((e as Error).message); }
                      }}>Disconnect</button>
                    </Tip>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <PluginSection />
        </TabsPanel>

        <TabsPanel value="models" className="st-panel"><ConnectionsSection /></TabsPanel>
        <TabsPanel value="mcp" className="st-panel"><McpSection /></TabsPanel>
        <TabsPanel value="voice" className="st-panel"><VoiceSection /></TabsPanel>
        <TabsPanel value="design" className="st-panel"><DesignSection /></TabsPanel>
        <TabsPanel value="browser" className="st-panel"><BrowserHostingSection sites={sites} onSites={onSites} /></TabsPanel>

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
function PluginSection() {
  const [rel, setRel] = useState<PluginRelease | null>(null);
  const [zipUrl, setZipUrl] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.pluginRelease().then(setRel, (e) => setErr((e as Error).message));
    api.pluginZipUrl().then(setZipUrl).catch(() => {});
  }, []);
  const download = async () => {
    setBusy(true);
    try { const v = await api.downloadPlugin(); toast.success(`Downloaded livecrafts.zip${v ? ` (${v})` : ""}`); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const zipName = rel?.version ? `livecrafts-${rel.version}.zip` : "livecrafts.zip";
  return (
    <Section title="WordPress plugin">
      <Row label={rel ? `Livecrafts ${rel.version}` : err ? "Livecrafts plugin" : "Checking the newest version…"}
        hint={err ? `The update feed did not answer: ${err}` : rel
          ? `Newest on the ${rel.channel} channel${rel.lastUpdated ? `, released ${rel.lastUpdated.slice(0, 10)}` : ""}. Needs WordPress ${rel.requires}+ and PHP ${rel.requiresPhp}+. Click Download, then drag ${zipName} from your Downloads bar onto WordPress: Plugins › Add New › Upload.`
          : "The zip to install on a site."}>
        <div className="qs-actions">
          <button type="button" className="btn sm" onClick={() => void download()} disabled={busy || (!rel && !err)} data-pending={busy || undefined}>
            <Icon.Download size={14} />{busy ? "Downloading…" : `Download ${zipName}`}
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
            <Icon.Plug size={14} />
            <span>Drag to Desktop</span>
          </a>
        </div>
      </Row>
    </Section>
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
