import { useEffect, useState } from "react";
import { api, setToken, getToken } from "../api";
import { Icon } from "../icons";
import type { ImageSettings, McpPreset, McpServerConfig, Site, VoiceSettings } from "../types";
import { ConnectionsSection } from "./Connections";
import { BrowserHostingSection } from "./HostingSettings";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { DialogFrame, confirmAction } from "./ui";

export function SiteDialog({ onClose, onAdded, inline }: { inline?: boolean; onClose: () => void; onAdded: (s: Site) => void }) {
  const [reveal,showPassword]=useState(false);
  const [f, setF] = useState({ name: "", url: "", username: "", appPassword: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { onAdded(await api.addSite(f)); onClose(); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  }

  const form = (
      <form className={inline ? "connect-form" : "dialog"} onSubmit={submit}>
        <h2>{inline ? "Connect your site" : "Connect a WordPress site"}</h2>
        <p className="muted">The site needs the Livecrafts plugin installed and active. We check the login before saving.</p>
        {!inline && <label>Site name <input value={f.name} onChange={set("name")} placeholder="Aeromatic (optional)" /></label>}
        <label>Site address <input required value={f.url} onChange={set("url")} placeholder="https://example.com" /></label>
        <label>WordPress username <input required value={f.username} onChange={set("username")} placeholder="admin" autoComplete="off" /></label>
        <div className="password-line"><label>Application password <input required type={reveal?"text":"password"} value={f.appPassword} onChange={set("appPassword")} placeholder="xxxx xxxx xxxx xxxx xxxx xxxx" autoComplete="new-password" /></label>
        <button type="button" className="icon-btn" aria-label={reveal?"Hide password":"Show password"} onClick={()=>showPassword(!reveal)}><Icon.Eye size={16}/></button></div>
        <p className="muted small">Create it in WordPress: Users → Profile → Application Passwords. This is not your normal login password.</p>
        {err && <div className="banner error">{err}</div>}
        <div className="dialog-actions">
          {!inline && <button type="button" className="btn" onClick={onClose}>Cancel</button>}
          <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Connect site"}</button>
        </div>
      </form>
  );
  return inline ? form : <DialogFrame onClose={onClose} label="Connect a WordPress site">{form}</DialogFrame>;
}

/** Add an HTML website (no WordPress): only its address. */
export function WebSiteDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (s: Site) => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { onAdded(await api.addWebSite({ url: url.trim(), name: name.trim() })); onClose(); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <DialogFrame onClose={onClose} label="Add any website">
      <form className="dialog" onSubmit={submit}>
        <h2>Add any website</h2>
        <p className="muted">For HTML websites without WordPress. DORA shows its picture, uptime and speed, and you change its pages in the chat. To put changes live, it must be on the hosting account connected in Settings.</p>
        <label>Site address <input required data-autofocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="example.com" inputMode="url" autoCapitalize="none" spellCheck={false} /></label>
        <label>Site name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Optional" /></label>
        {err && <div className="banner error" role="alert">{err}</div>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Add website"}</button>
        </div>
      </form>
    </DialogFrame>
  );
}

export function FullAccessBanner() {
  const [st, setSt] = useState<{ enabled: boolean; themeWrites: boolean; allowCli: boolean; source: "env" | "saved" | "default" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.integrations().then((r) => { if (r.fullAccess) setSt(r.fullAccess); }).catch(() => {}); }, []);
  async function toggle() {
    if (!st || busy || st.source === "env") return;
    setBusy(true); setErr("");
    try {
      const r = await api.setFullAccess(!st.enabled);
      setSt({ enabled: r.enabled, themeWrites: r.themeWrites, allowCli: r.allowCli, source: r.source });
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }
  if (!st) return null;
  return (
    <div className="int-facts" style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
        <div className="grow">
          <span>Full-Access Mode {st.source === "env" ? "(via .env)" : ""}</span>
          <b>{st.enabled ? "Autonomous: Safe mode OFF — Posts/Pages, Plugins, Files, WP-CLI, Shell & Browser unlocked" : "Safe mode ON: draft-only writes, no CLI/Hostinger writes"}</b>
        </div>
        {st.source !== "env" && (
          <button type="button" className={`btn sm ${st.enabled ? "" : "primary"}`} disabled={busy} onClick={() => void toggle()}>
            {busy ? "Saving…" : st.enabled ? "Turn Safe mode ON" : "Disable Safe mode"}
          </button>
        )}
      </div>
      {err && <div className="banner error" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}

type SettingsTab = "models" | "mcp" | "voice" | "design" | "browser";

export function IntegrationsDialog({
  sites,
  onClose,
  onSites,
  initialTab = "models",
}: {
  sites: Site[];
  onClose: () => void;
  onSites: () => void;
  initialTab?: SettingsTab;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  return (
    <DialogFrame onClose={onClose} label="Settings and integrations">
      <div className="dialog wide int-dialog">
        <FullAccessBanner />
        <Tabs value={tab} onValueChange={(v) => { if (v) setTab(v as SettingsTab); }}>
          <TabsList className="dialog-tabs" aria-label="Integrations">
            <TabsTab value="models"><Icon.Sparkle size={15} /> AI connections</TabsTab>
            <TabsTab value="mcp"><Icon.Plug size={15} /> MCP servers</TabsTab>
            <TabsTab value="voice"><Icon.Mic size={15} /> Voice</TabsTab>
            <TabsTab value="design"><Icon.Image size={15} /> Image and Figma</TabsTab>
            <TabsTab value="browser"><Icon.Globe size={15} /> Browser and hosting</TabsTab>
            <TabsIndicator />
          </TabsList>
          <TabsPanel value="models" className="int-panel"><ConnectionsSection /></TabsPanel>
          <TabsPanel value="mcp" className="int-panel"><McpSection /></TabsPanel>
          <TabsPanel value="voice" className="int-panel"><VoiceSection /></TabsPanel>
          <TabsPanel value="design" className="int-panel"><DesignSection /></TabsPanel>
          <TabsPanel value="browser" className="int-panel"><BrowserHostingSection sites={sites} onSites={onSites} /></TabsPanel>
        </Tabs>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
      </div>
    </DialogFrame>
  );
}

/* ------------------------------------------------------------------ MCP Servers Tab */
export function McpSection() {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [presets, setPresets] = useState<McpPreset[]>([]);
  const [editing, setEditing] = useState<Partial<McpServerConfig> | null>(null);
  const [headersJson, setHeadersJson] = useState("");
  const [envJson, setEnvJson] = useState("");
  const [argsText, setArgsText] = useState("");
  const [busy, setBusy] = useState("");
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; text: string; tools?: { name: string; description?: string }[] } | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    api.integrations().then((r) => {
      setServers(r.mcp?.servers ?? []);
      setPresets(r.mcp?.presets ?? []);
    }).catch((e) => setErr((e as Error).message));
  }, []);

  const [query, setQuery] = useState("");
  const normalizeSearch = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
  const matches = (item: McpPreset | McpServerConfig) =>
    [item.id, item.name, item.description, item.transport, ...(testResult?.id === item.id ? testResult.tools?.map(t => t.name) ?? [] : [])]
      .some(field => normalizeSearch(field ?? "").includes(normalizeSearch(query)));
  const available = presets.filter(p => matches(p) && !servers.some(s => s.id === p.id));
  const configured = servers.filter(matches);

  const openPreset = (p: McpPreset) => {
    setErr("");
    setTestResult(null);
    setEditing({ id: p.id, name: p.name, transport: p.transport, enabled: true, url: p.url ?? "", command: p.command ?? "", description: p.description });
    setArgsText((p.args ?? []).join(" "));
    setHeadersJson(p.headersHint ? JSON.stringify(p.headersHint, null, 2) : "");
    setEnvJson(p.envHint ? JSON.stringify(p.envHint, null, 2) : "");
  };

  const openEdit = (s: McpServerConfig) => {
    setErr("");
    setTestResult(null);
    setEditing({ ...s });
    setArgsText((s.args ?? []).join(" "));
    setHeadersJson(s.headers ? JSON.stringify(s.headers, null, 2) : "");
    setEnvJson(s.env ? JSON.stringify(s.env, null, 2) : "");
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy("save"); setErr("");
    try {
      const headers = headersJson.trim() ? JSON.parse(headersJson) : undefined;
      const env = envJson.trim() ? JSON.parse(envJson) : undefined;
      const args = argsText.trim() ? argsText.trim().split(/\s+/) : undefined;
      const r = await api.saveMcpServer({ ...editing, headers, env, args });
      setServers(r.servers);
      setEditing(null);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function toggleEnabled(s: McpServerConfig) {
    setBusy("tog:" + s.id); setErr("");
    try {
      const r = await api.saveMcpServer({ ...s, enabled: !s.enabled });
      setServers(r.servers);
    } catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  async function testOne(id: string) {
    setBusy("test:" + id); setErr(""); setTestResult(null);
    try {
      const r = await api.testMcpServer(id);
      setTestResult({
        id,
        ok: r.ok,
        text: r.ok ? `Connected in ${r.ms}ms — discovered ${r.tools?.length ?? 0} tool(s)` : (r.error || "Connection failed"),
        tools: r.tools,
      });
    } catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  async function remove(id: string) {
    if (!(await confirmAction({ title: "Remove this MCP server?", description: "The assistant stops using its tools in new messages.", confirmLabel: "Remove", destructive: true }))) return;
    setBusy("del:" + id);
    try { const r = await api.deleteMcpServer(id); setServers(r.servers); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  return (
    <>
      <div className="int-head">
        <span className="int-logo"><Icon.Plug size={18} /></span>
        <div className="grow">
          <h2>MCP servers</h2>
          <p className="muted small">Find a preset or connect a custom server. Test a saved server to see its tools.</p>
        </div>
        <button className="btn primary sm" onClick={() => { setEditing({ transport: "http", enabled: true, name: "" }); setArgsText(""); setHeadersJson(""); setEnvJson(""); }}>
          <Icon.Plus size={14} /> Add custom MCP
        </button>
      </div>

      <div className="sc-form">
        <input type="search" aria-label="Find MCP servers" placeholder="Search servers and tools" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {query && !available.length && !configured.length && <p className="muted small">No matching servers or tools.</p>}
      {available.length > 0 && (
        <div className="mcp-presets">
          <span className="muted small">Quick presets:</span>
          {available.map((p) => (
            <button key={p.id} type="button" className="rbtn" onClick={() => openPreset(p)} title={p.description}>
              + {p.name}
            </button>
          ))}
        </div>
      )}

      {editing && (
        <form className="sc-form mcp-editor" onSubmit={save}>
          {editing.transport === "builtin" ? <div>
            <b>Tencent Hunyuan3D-2</b>
            <p>Use <code>generate_mesh</code> in DORA chat to turn an attached PNG, JPEG or WebP into an untextured GLB. Each upload to Tencent’s public Hugging Face Space requires approval.</p>
            <p className="muted small">No local GPU or API key required. Shared ZeroGPU quotas and queues apply. Test checks the API without uploading. Review the <a href="https://huggingface.co/tencent/Hunyuan3D-2/blob/main/LICENSE" target="_blank" rel="noreferrer">license and regional restrictions</a> before use.</p>
          </div> : <>
          <div className="mcp-row">
            <label>Name <input required value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Figma MCP" /></label>
            <label>ID <input value={editing.id ?? ""} onChange={(e) => setEditing({ ...editing, id: e.target.value })} placeholder="auto-generated" /></label>
            <label>Transport
              <select value={editing.transport ?? "http"} onChange={(e) => setEditing({ ...editing, transport: e.target.value as any })}>
                <option value="http">Streamable HTTP</option>
                <option value="sse">SSE</option>
                <option value="stdio">Stdio (CLI)</option>
              </select>
            </label>
          </div>
          {editing.transport === "stdio" ? (
            <>
              <div className="mcp-row">
                <label>Command <input required value={editing.command ?? ""} onChange={(e) => setEditing({ ...editing, command: e.target.value })} placeholder="npx" /></label>
                <label>Args (space-separated) <input value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="-y @playwright/mcp@latest" /></label>
              </div>
              <label>Env JSON (optional) <textarea rows={2} value={envJson} onChange={(e) => setEnvJson(e.target.value)} placeholder='{"FIRECRAWL_API_KEY": "..."}' /></label>
            </>
          ) : (
            <>
              <label>Endpoint URL <input required value={editing.url ?? ""} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://mcp.figma.com/mcp" /></label>
              <label>Headers JSON (optional) <textarea rows={2} value={headersJson} onChange={(e) => setHeadersJson(e.target.value)} placeholder='{"Authorization": "Bearer ..."}' /></label>
            </>
          )}
          </>}
          <div className="dialog-actions left">
            <button className="btn primary sm" disabled={busy === "save"}>{busy === "save" ? "Saving…" : "Save MCP"}</button>
            <button type="button" className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="conn-grid" style={{ marginTop: 10 }}>
        {!query && servers.length === 0 && !editing && (
          <div className="wb-empty">No external MCP servers configured yet. Pick a preset above or click “Add custom MCP”.</div>
        )}
        {configured.map((s) => (
          <div key={s.id} className={`conn-card ${s.enabled ? "ready" : ""}`}>
            <div className="conn-top" style={{ cursor: "default" }}>
              <span className={`sc-dot ${s.enabled ? "ok" : "off"}`} />
              <div className="grow">
                <b>{s.name} <code className="dim small">({s.transport})</code></b>
                <small>{s.transport === "builtin" ? s.description : s.transport === "stdio" ? `${s.command} ${(s.args ?? []).join(" ")}` : s.url}</small>
              </div>
              <button className="rbtn" disabled={!!busy} onClick={() => void toggleEnabled(s)}>{s.enabled ? "Enabled" : "Disabled"}</button>
              <button className="rbtn" disabled={!!busy} onClick={() => void testOne(s.id)}>{busy === "test:" + s.id ? "Testing…" : "Test"}</button>
              <button className="rbtn" onClick={() => openEdit(s)}>Edit</button>
              <button className="rbtn ghost danger" disabled={!!busy} onClick={() => void remove(s.id)}>Remove</button>
            </div>
            {testResult?.id === s.id && (
              <div className="conn-body">
                <div className={`banner ${testResult.ok ? "ok" : "error"}`}>{testResult.text}</div>
                {testResult.tools && testResult.tools.length > 0 && (
                  <div className="prov-models">
                    {testResult.tools.slice(0, 12).map((t) => <span key={t.name} className="chip" title={t.description}><code>{t.name}</code></span>)}
                    {testResult.tools.length > 12 && <span className="muted small">+{testResult.tools.length - 12} more</span>}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      {err && <div className="banner error" style={{ marginTop: 8 }}>{err}</div>}
    </>
  );
}

/* ------------------------------------------------------------------ Voice & Audio Tab */
export function VoiceSection() {
  const [f, setF] = useState<VoiceSettings>({
    sttProvider: "auto", sttModel: "", sttLanguage: "",
    ttsProvider: "auto", ttsModel: "gpt-4o-mini-tts", ttsVoice: "onyx", ttsSpeed: 1.15,
    realtimeEnabled: true, realtimeModel: "gpt-realtime-2.1", realtimeVoice: "marin", vadMode: "semantic",
  });
  const [status, setStatus] = useState<{ stt?: boolean; tts?: boolean; rt?: boolean; provider?: string }>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api.integrations().then((r) => {
      if (r.voice?.settings) setF((cur) => ({ ...cur, ...r.voice!.settings }));
      setStatus({ stt: r.voice?.sttAvailable, tts: r.voice?.ttsAvailable, rt: r.voice?.realtime?.available, provider: r.voice?.provider });
    }).catch((e) => setErr((e as Error).message));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(""); setNote("");
    try { await api.saveVoiceSettings(f); setNote("Voice & Audio settings saved."); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <form className="sc-form" onSubmit={save}>
      <div className="int-head">
        <span className="int-logo"><Icon.Mic size={18} /></span>
        <div className="grow"><h2>Voice</h2><p className="muted small">Talk to the assistant and hear it answer. Works with OpenAI, Groq Whisper or your browser’s own voice.</p></div>
        <span className={`int-state ${status.stt ? "ok" : "off"}`}>{status.stt ? `Ready (${({ openai: "OpenAI", groq: "Groq" } as Record<string, string>)[status.provider ?? ""] ?? status.provider})` : "Needs OpenAI or Groq key"}</span>
      </div>

      <div className="mcp-row">
        <label>Speech to text
          <select value={f.sttProvider ?? "auto"} onChange={(e) => setF({ ...f, sttProvider: e.target.value as any })}>
            <option value="auto">Automatic</option>
            <option value="openai">OpenAI</option>
            <option value="groq">Groq Whisper</option>
            <option value="browser">This browser</option>
          </select>
        </label>
        <label>Speech model <input autoComplete="off" data-lpignore="true" value={f.sttModel ?? ""} onChange={(e) => setF({ ...f, sttModel: e.target.value })} placeholder="Automatic" /></label>
        <label>Language <input autoComplete="off" data-lpignore="true" value={f.sttLanguage ?? ""} onChange={(e) => setF({ ...f, sttLanguage: e.target.value })} placeholder="Automatic, or en, hi…" /></label>
      </div>

      <div className="mcp-row">
        <label>Spoken answers
          <select value={f.ttsProvider ?? "auto"} onChange={(e) => setF({ ...f, ttsProvider: e.target.value as any })}>
            <option value="auto">Automatic</option>
            <option value="openai">OpenAI</option>
            <option value="browser">This browser</option>
          </select>
        </label>
        <label>Voice
          <select value={f.ttsVoice ?? "onyx"} onChange={(e) => setF({ ...f, ttsVoice: e.target.value })}>
            {["onyx", "ash", "echo", "fable", "sage", "alloy", "coral", "nova", "shimmer", "ballad", "verse"].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>Speaking speed ({f.ttsSpeed ?? 1.15}x)
          <input type="range" min="0.7" max="1.6" step="0.05" value={f.ttsSpeed ?? 1.15} onChange={(e) => setF({ ...f, ttsSpeed: Number(e.target.value) })} />
        </label>
      </div>

      <div className="mcp-row">
        <label>Live talk model <input autoComplete="off" data-lpignore="true" value={f.realtimeModel ?? ""} onChange={(e) => setF({ ...f, realtimeModel: e.target.value })} placeholder="gpt-realtime-2.1" /></label>
        <label>Live talk voice <input autoComplete="off" data-lpignore="true" value={f.realtimeVoice ?? ""} onChange={(e) => setF({ ...f, realtimeVoice: e.target.value })} placeholder="marin" /></label>
        <label>When you stop talking
          <select value={f.vadMode ?? "semantic"} onChange={(e) => setF({ ...f, vadMode: e.target.value as any })}>
            <option value="semantic">After a full sentence</option>
            <option value="server">After a short silence</option>
          </select>
        </label>
      </div>

      <div className="dialog-actions left">
        <button className="btn primary sm" disabled={busy}>{busy ? "Saving…" : "Save voice settings"}</button>
      </div>
      {note && <div className="banner ok">{note}</div>}
      {err && <div className="banner error">{err}</div>}
    </form>
  );
}

/* ------------------------------------------------------------------ Image & Figma Tab */
export function DesignSection() {
  const [img, setImg] = useState<ImageSettings>({ provider: "auto", quality: "medium", openaiModel: "", geminiModel: "" });
  const [avail, setAvail] = useState<{ openai?: boolean; gemini?: boolean }>({});
  const [figmaToken, setFigmaToken] = useState("");
  const [figmaSource, setFigmaSource] = useState<"env" | "saved" | "none">("none");
  const [trialLimit, setTrialLimit] = useState(10);
  const [cacheTtl, setCacheTtl] = useState(15);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api.integrations().then((r) => {
      if (r.image?.settings) setImg((c) => ({ ...c, ...r.image!.settings }));
      setAvail({ openai: r.image?.openaiAvailable, gemini: r.image?.geminiAvailable });
      if (r.figma) {
        setFigmaSource(r.figma.keySource);
        setTrialLimit(r.figma.trialLimit);
        setCacheTtl(r.figma.cacheTtlMinutes);
      }
    }).catch((e) => setErr((e as Error).message));
  }, []);

  async function saveImg(e: React.FormEvent) {
    e.preventDefault();
    setBusy("img"); setErr(""); setNote("");
    try { await api.saveImageSettings(img); setNote("Image generation settings saved."); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  async function saveFigma(e: React.FormEvent) {
    e.preventDefault();
    setBusy("fig"); setErr(""); setNote("");
    try {
      const r = await api.saveFigmaSettings({ ...(figmaToken.trim() ? { token: figmaToken.trim() } : {}), trialLimit, cacheTtlMinutes: cacheTtl });
      setFigmaSource(r.keySource); setFigmaToken(""); setNote("Figma settings saved.");
    } catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <form className="sc-form" onSubmit={saveImg}>
        <div className="int-head">
          <span className="int-logo"><Icon.Image size={18} /></span>
          <div className="grow"><h2>Images</h2><p className="muted small">Creates and edits pictures with OpenAI or Google Gemini. Without a key it makes mockups only.</p></div>
          <span className={`int-state ${avail.openai || avail.gemini ? "ok" : "off"}`}>{avail.gemini && avail.openai ? "OpenAI + Gemini" : avail.gemini ? "Gemini active" : avail.openai ? "OpenAI active" : "Mockups only"}</span>
        </div>
        <div className="mcp-row">
          <label>Provider
            <select value={img.provider ?? "auto"} onChange={(e) => setImg({ ...img, provider: e.target.value as any })}>
              <option value="auto">Automatic</option>
              <option value="openai">OpenAI Images</option>
              <option value="gemini">Google Gemini Image</option>
            </select>
          </label>
          <label>Quality
            <select value={img.quality ?? "medium"} onChange={(e) => setImg({ ...img, quality: e.target.value as any })}>
              <option value="low">Low (fastest)</option>
              <option value="medium">Medium (balanced)</option>
              <option value="high">High</option>
            </select>
          </label>
          <label>Gemini model <input value={img.geminiModel ?? ""} onChange={(e) => setImg({ ...img, geminiModel: e.target.value })} placeholder="gemini-2.5-flash-image" /></label>
        </div>
        <div className="dialog-actions left"><button className="btn primary sm" disabled={busy === "img"}>{busy === "img" ? "Saving…" : "Save image settings"}</button></div>
      </form>

      <div className="divider" />

      <form className="sc-form" onSubmit={saveFigma}>
        <div className="int-head">
          <span className="int-logo"><Icon.Layout size={18} /></span>
          <div className="grow"><h2>Figma</h2><p className="muted small">Reads frames, colours and fonts from your Figma designs. A free Figma plan is enough.</p></div>
          <span className={`int-state ${figmaSource !== "none" ? "ok" : "off"}`}>{figmaSource === "env" ? "Backend .env key" : figmaSource === "saved" ? "Token saved" : "No token"}</span>
        </div>
        <div className="mcp-row">
          {figmaSource !== "env" && (
            <label>Access token
              <input type="password" value={figmaToken} onChange={(e) => setFigmaToken(e.target.value)} placeholder={figmaSource === "saved" ? "Saved — paste to replace" : "figd_..."} autoComplete="new-password" data-lpignore="true" data-1p-ignore="" />
            </label>
          )}
          <label>Free trial reads (0 = no limit)
            <input type="number" min={0} max={1000} value={trialLimit} onChange={(e) => setTrialLimit(Number(e.target.value))} />
          </label>
          <label>Keep answers for (minutes)
            <input type="number" min={1} max={1440} value={cacheTtl} onChange={(e) => setCacheTtl(Number(e.target.value))} />
          </label>
        </div>
        <div className="dialog-actions left">
          <button className="btn primary sm" disabled={busy === "fig"}>{busy === "fig" ? "Saving…" : "Save Figma settings"}</button>
          {figmaSource === "saved" && <button type="button" className="btn ghost danger sm" disabled={!!busy} onClick={() => void api.removeFigmaToken().then((r) => setFigmaSource(r.keySource))}>Remove token</button>}
        </div>
      </form>
      {note && <div className="banner ok">{note}</div>}
      {err && <div className="banner error">{err}</div>}
    </div>
  );
}

export function TokenDialog({ onClose, reason }: { onClose: () => void; reason?: string }) {
  const [t, setT] = useState(getToken());
  return (
    <DialogFrame onClose={onClose} label="Backend access token">
      <form className="dialog" onSubmit={(e) => { e.preventDefault(); setToken(t.trim()); onClose(); location.reload(); }}>
        <h2>Backend access token</h2>
        <p className="muted">{reason ?? "This backend asks for a token (LC_API_TOKEN in its .env). It is stored only in this browser."}</p>
        <label>Token <input type="password" value={t} onChange={(e) => setT(e.target.value)} autoComplete="off" /></label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary">Save</button>
        </div>
      </form>
    </DialogFrame>
  );
}
