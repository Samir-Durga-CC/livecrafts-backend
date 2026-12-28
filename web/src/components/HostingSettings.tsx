import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { Icon, Lu } from "../icons";
import type { HostingerHealth, Site, SteelHealth } from "../types";
import { SiteGlyph } from "./shell/Shell";
import { Badge, Skeleton, Switch, confirmAction, toast } from "./ui";

export type KeySource = "env" | "saved" | "none";
export type Tone = "default" | "success" | "warning" | "danger";
const message = (e: unknown) => (e as Error).message;
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Settings › Browser, hosting, speed: one card per service, each with its state, what it is for and its own actions. */
type Loaded = ReturnType<typeof api.integrations>;

export function BrowserHostingSection({ sites, onSites }: { sites: Site[]; onSites: () => void }) {
  const [loaded] = useState(() => api.integrations()); // one request for the three cards
  return (
    <>
      <HostingerCard loaded={loaded} sites={sites} onSites={onSites} />
      <SteelCard loaded={loaded} />
      <PagespeedCard loaded={loaded} />
    </>
  );
}

/* ------------------------------------------------------------------ shared parts */
export function ServiceCard({ icon, title, text, tone, state, children }: { icon: ReactNode; title: string; text: string; tone: Tone; state: string | null; children: ReactNode }) {
  const id = useId();
  return (
    <section className="st-sec svc" aria-labelledby={id}>
      <header className="svc-head">
        <span className="svc-icon" aria-hidden="true">{icon}</span>
        <div className="grow"><h3 id={id}>{title}</h3><p>{text}</p></div>
        <span role="status">{state === null ? <Skeleton style={{ width: 92, height: 22 }} /> : <Badge tone={tone} dot>{state}</Badge>}</span>
      </header>
      {children}
    </section>
  );
}

/** A secret the backend keeps. Password managers must not fill it with a sign-in: that would be saved as the key. */
function SecretInput({ value, onChange, placeholder, id, focus }: { value: string; onChange: (v: string) => void; placeholder: string; id: string; focus?: boolean }) {
  return (
    <input id={id} className="input" type="password" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
      autoComplete="new-password" data-lpignore="true" data-1p-ignore="" data-bwignore="" data-form-type="other" spellCheck={false} autoFocus={focus} />
  );
}

/** One saved key: a "saved" line with Replace and Remove, or the box to paste one. */
export function SecretField({ label, what, source, placeholder, hint, busy, saveLabel, busyLabel, onSave, onRemove, extra }: {
  label: string; what: string; source: KeySource; placeholder: string; hint?: ReactNode; busy: string; saveLabel: string; busyLabel: string;
  onSave: (v: string) => Promise<boolean>; onRemove: () => void; extra?: ReactNode;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  if (source === "env") return <div className="svc-saved"><Lu.KeyRound size={15} /><span className="grow"><b>{label}</b><small>Set on DORA’s server, so it is changed there.</small></span>{extra}</div>;
  if (source === "saved" && !editing) return (
    <div className="svc-saved">
      <Lu.KeyRound size={15} />
      <span className="grow"><b>{label}</b><small>Saved. It is never shown again.</small></span>
      <span className="svc-acts">
        {extra}
        <button type="button" className="btn sm" disabled={!!busy} onClick={() => setEditing(true)}>Replace</button>
        <button type="button" className="btn ghost danger sm" disabled={!!busy} onClick={onRemove} aria-label={`Remove the ${what}`}>{busy === "remove" ? "Removing…" : "Remove"}</button>
      </span>
    </div>
  );
  return (
    <form className="field" onSubmit={async (e) => { e.preventDefault(); if (value.trim() && await onSave(value.trim())) { setValue(""); setEditing(false); } }}>
      <label className="field-label" htmlFor={id}>{editing ? `New ${what}` : label}</label>
      <div className="svc-line">
        <SecretInput id={id} value={value} onChange={setValue} placeholder={placeholder} focus={editing} />
        <button className="btn primary" disabled={!value.trim() || !!busy}>{busy === "save" ? busyLabel : saveLabel}</button>
        {editing && <button type="button" className="btn ghost" disabled={!!busy} onClick={() => { setValue(""); setEditing(false); }}>Cancel</button>}
      </div>
      {hint && <span className="field-hint">{hint}</span>}
    </form>
  );
}

const Problem = ({ children }: { children: ReactNode }) => <div className="banner error" role="alert">{children}</div>;

/* ------------------------------------------------------------------ Hostinger */
const FEW = 5;

function HostingerCard({ loaded, sites, onSites }: { loaded: Loaded; sites: Site[]; onSites: () => void }) {
  const [h, setH] = useState<HostingerHealth | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [all, setAll] = useState(false);
  useEffect(() => { loaded.then((r) => setH(r.hostinger)).catch((e) => setErr(message(e))); }, [loaded]);

  async function run(kind: string, fn: () => Promise<HostingerHealth>, done: (r: HostingerHealth) => string): Promise<boolean> {
    setBusy(kind); setErr("");
    try { const r = await fn(); setH(r); onSites(); if (r.connected || !r.configured) toast.success(done(r)); return true; }
    catch (e) { setErr(message(e)); if (kind === "save") api.integrations().then((r) => setH(r.hostinger)).catch(() => {}); return false; }
    finally { setBusy(""); }
  }
  async function link(s: Site) {
    setBusy("link:" + s.id); setErr("");
    try { const r = await api.linkHosting(s.id); onSites(); toast.success(`${s.name} linked to ${r.hosting?.domain ?? "its hosting"}`); }
    catch (e) { setErr(message(e)); }
    finally { setBusy(""); }
  }
  async function remove() {
    if (!(await confirmAction({ title: "Remove the Hostinger token?", description: "It is deleted from the backend. Deploying HTML websites and editing theme files stop until you add a token again.", confirmLabel: "Remove token", destructive: true }))) return;
    void run("remove", api.removeHostinger, () => "Hostinger token removed");
  }

  const linked = sites.filter((s) => s.hosting);
  const ordered = [...linked, ...sites.filter((s) => !s.hosting)];
  const shown = all ? ordered : ordered.slice(0, FEW);
  const facts = h?.connected ? [h.websites !== undefined && `${h.websites} website${h.websites === 1 ? "" : "s"} on this account`, h.accounts?.length && h.accounts.join(", ")].filter(Boolean).join(" · ") : "";

  return (
    <ServiceCard icon={<Lu.Server size={19} />} title="Hostinger" text="Puts your changes on the live website, and edits theme files."
      tone={h?.connected ? "success" : h?.configured ? "danger" : "default"} state={!h ? (err ? "Unknown" : null) : h.connected ? "Connected" : h.configured ? "Connection problem" : "Not connected"}>
      {h && <SecretField label="API token" what="Hostinger token" source={h.tokenSource} placeholder="Paste your Hostinger API token" busy={busy} saveLabel="Connect" busyLabel="Connecting…"
        hint={<>Create one in <a href="https://hpanel.hostinger.com/api" target="_blank" rel="noreferrer">Hostinger › API › API tokens</a>, in the account your websites are on.</>}
        onSave={(t) => run("save", () => api.saveHostinger(t), () => "Hostinger connected")} onRemove={() => void remove()}
        extra={h.configured && <button type="button" className="btn sm" disabled={!!busy} onClick={() => void run("test", api.testHostinger, () => "Hostinger answers")}>{busy === "test" ? "Testing…" : "Test"}</button>} />}
      {facts && <p className="svc-facts num">{facts}</p>}
      {h?.configured && !h.connected && h.error && !err && <Problem>{h.error}</Problem>}
      {err && <Problem>{err}</Problem>}

      {h?.connected && sites.length > 0 && (
        <div className="svc-block">
          <div className="svc-block-head"><h4>Websites</h4><span className="num">{linked.length} of {sites.length} linked</span></div>
          <ul className="st-sites">
            {shown.map((s) => (
              <li key={s.id}>
                <SiteGlyph name={s.name} />
                <div className="grow"><b>{s.name}</b><small className="mono">{s.hosting?.domain ?? host(s.url)}</small></div>
                {s.hosting ? <Badge tone="success"><Icon.Check size={12} />Linked</Badge>
                  : <button type="button" className="btn sm" disabled={!!busy} onClick={() => void link(s)} aria-label={`Link ${s.name}`}>{busy === "link:" + s.id ? "Linking…" : "Link"}</button>}
              </li>
            ))}
          </ul>
          {sites.length > FEW && <button type="button" className="btn ghost sm svc-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${sites.length} websites`}</button>}
        </div>
      )}
    </ServiceCard>
  );
}

/* ------------------------------------------------------------------ the assistant's browser (Steel) */
/** What Save / Test says: connected, the browser started (or why not), or what is wrong. */
function steelNote(h: SteelHealth): { ok: boolean; text: string } {
  if (!h.connected) return { ok: false, text: h.error || "The browser server did not answer." };
  if (h.browser === false) return { ok: false, text: `The server answers, but no browser started${h.browserError ? `: ${h.browserError}` : "."}` };
  return { ok: true, text: h.browser ? "Connected: the browser is ready" : "Connected" };
}

function SteelCard({ loaded }: { loaded: Loaded }) {
  const id = useId();
  const [steel, setSteel] = useState<SteelHealth | null>(null);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [proxy, setProxy] = useState(false);
  const [captcha, setCaptcha] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  const take = (h: SteelHealth) => {
    setSteel(h);
    if (h.options) { setProxy(h.options.useProxy); setCaptcha(h.options.solveCaptcha); }
  };
  useEffect(() => {
    loaded.then((r) => { if (r.steel) { take(r.steel); setUrl(r.steel.apiUrl ?? ""); } }).catch((e) => setErr(message(e)));
  }, [loaded]);

  async function run(kind: string, fn: () => Promise<SteelHealth>) {
    setBusy(kind); setErr("");
    try {
      const h = await fn(); take(h);
      if (kind === "save") setKey("");
      if (!h.configured) { toast.success("Saved: DORA uses the browser on its own server"); return; }
      const n = steelNote(h);
      if (n.ok) toast.success(n.text); else setErr(n.text);
    } catch (e) { setErr(message(e)); }
    finally { setBusy(""); }
  }
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run("save", async () => (await api.saveSteelSettings({ apiUrl: url.trim(), ...(key.trim() ? { apiKey: key.trim() } : {}), useProxy: proxy, solveCaptcha: captcha })).steel);
  };
  const fixed = steel?.source === "env";

  return (
    <ServiceCard icon={<Lu.AppWindow size={19} />} title="Assistant’s browser" text="Opens wp-admin and checks pages for the assistant, through Steel Browser."
      tone={steel?.connected ? "success" : steel?.configured ? "danger" : "default"}
      state={!steel ? (err ? "Unknown" : null) : steel.connected ? "Connected" : steel.configured ? "Can’t be reached" : "Using DORA’s server"}>
      {steel?.configured && !steel.connected && !err && <Problem>The browser server does not answer{steel.error ? ` (${steel.error.replace(/\.$/, "")})` : ""}. Check that it is running, then test again.</Problem>}
      {err && <Problem>{err}</Problem>}
      <form className="svc-form" onSubmit={save}>
        <div className="svc-pair">
          <div className="field">
            <label className="field-label" htmlFor={id + "u"}>Server address</label>
            <input id={id + "u"} className="input" type="url" inputMode="url" value={url} disabled={fixed} onChange={(e) => setUrl(e.target.value)} placeholder="https://steel.example.com" autoComplete="off" data-lpignore="true" data-1p-ignore="" spellCheck={false} />
            <span className="field-hint">{fixed ? "Set on DORA’s server, so it is changed there." : "Leave empty to use the browser on DORA’s own server."}</span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={id + "k"}>API key</label>
            <SecretInput id={id + "k"} value={key} onChange={setKey} placeholder={steel?.options?.hasApiKey ? "Saved. Paste to replace" : "Optional"} />
            <span className="field-hint">Your own Steel server usually needs none.</span>
          </div>
        </div>
        <div>
          <label className="st-row"><span className="grow"><b>Use a proxy</b><small>Pages open from Steel’s proxy address instead of the server’s.</small></span><Switch checked={proxy} onCheckedChange={setProxy} aria-label="Use a proxy" /></label>
          <label className="st-row"><span className="grow"><b>Solve CAPTCHAs</b><small>Steel answers a CAPTCHA that stops the browser.</small></span><Switch checked={captcha} onCheckedChange={setCaptcha} aria-label="Solve CAPTCHAs" /></label>
        </div>
        <div className="svc-acts">
          <button className="btn primary" disabled={!steel || !!busy}>{busy === "save" ? "Saving…" : "Save and test"}</button>
          {steel?.configured && <button type="button" className="btn" disabled={!!busy} onClick={() => void run("test", api.testSteel)}>{busy === "test" ? "Testing…" : "Test"}</button>}
        </div>
      </form>
    </ServiceCard>
  );
}

/* ------------------------------------------------------------------ PageSpeed */
function PagespeedCard({ loaded }: { loaded: Loaded }) {
  const [source, setSource] = useState<KeySource | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => { loaded.then((r) => setSource(r.pagespeed?.keySource ?? "none")).catch((e) => setErr(message(e))); }, [loaded]);
  async function run(kind: string, fn: () => Promise<{ pagespeed: { keySource: KeySource } }>, done: string): Promise<boolean> {
    setBusy(kind); setErr("");
    try { setSource((await fn()).pagespeed.keySource); toast.success(done); return true; }
    catch (e) { setErr(message(e)); return false; }
    finally { setBusy(""); }
  }
  return (
    <ServiceCard icon={<Lu.Gauge size={19} />} title="Google PageSpeed" text="Phone and desktop speed scores in chats and health reports."
      tone={source && source !== "none" ? "success" : "default"} state={source === null ? (err ? "Unknown" : null) : source === "none" ? "No key" : "Key set"}>
      {source && <SecretField label="API key" what="PageSpeed key" source={source} placeholder="Paste your PageSpeed API key" busy={busy} saveLabel="Save key" busyLabel="Saving…"
        onSave={(k) => run("save", () => api.savePagespeedKey(k), "PageSpeed key saved")} onRemove={() => void run("remove", () => api.removePagespeedKey(), "PageSpeed key removed")} />}
      {err && <Problem>{err}</Problem>}
    </ServiceCard>
  );
}
