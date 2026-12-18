import { useEffect, useMemo, useState } from "react";
import { Lu } from "../icons";
import { api, type BoxMcpStatus, type SkillRow } from "../api";
import { Badge, EmptyState, Segmented, Skeleton, Switch, confirmAction, toast } from "./ui";

/** Settings › Skills: the agent's SKILL.md guides, switch each on or off, add one from a link or pasted text. */
export function SkillsSection({ canEdit }: { canEdit: boolean }) {
  const [skills, setSkills] = useState<SkillRow[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [mode, setMode] = useState<"url" | "text">("url");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => { api.skills().then((r) => setSkills(r.skills)).catch((e) => setErr((e as Error).message)); }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (skills ?? []).filter((k) => !s || k.name.includes(s) || k.description.toLowerCase().includes(s));
  }, [skills, q]);
  const added = shown.filter((s) => s.source === "added");
  const builtIn = shown.filter((s) => s.source === "built-in");
  const onCount = (skills ?? []).filter((s) => s.on).length;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy("add"); setErr("");
    try {
      const r = await api.addSkill(mode === "url" ? { url } : { text });
      setSkills(r.skills); setUrl(""); setText(""); setAdding(false);
      toast.success(`Added ${r.added}`);
    } catch (x) { setErr((x as Error).message); }
    finally { setBusy(""); }
  }

  async function flip(s: SkillRow, on: boolean) {
    setBusy("sw:" + s.name);
    try { setSkills((await api.switchSkill(s.name, on)).skills); }
    catch (x) { toast.error((x as Error).message); }
    finally { setBusy(""); }
  }

  async function remove(s: SkillRow) {
    if (!(await confirmAction({ title: `Remove ${s.name}?`, description: "The assistant stops using it from the next message. You can add it again from its link.", confirmLabel: "Remove", destructive: true }))) return;
    setBusy("rm:" + s.name);
    try { setSkills((await api.removeSkill(s.name)).skills); toast(`Removed ${s.name}`); }
    catch (x) { toast.error((x as Error).message); }
    finally { setBusy(""); }
  }

  const row = (s: SkillRow) => (
    <li key={s.name} className={s.on ? "sk-row" : "sk-row off"}>
      <div className="grow">
        <div className="sk-name"><code>{s.name}</code>{s.source === "added" && <Badge tone="outline">Added</Badge>}{s.files > 0 && <span className="sk-meta num">+{s.files} reference{s.files === 1 ? "" : "s"}</span>}</div>
        <p className="sk-desc">{s.description || "No description."}</p>
        {s.origin && s.origin !== "pasted" && s.origin !== "agent" && <a className="sk-origin mono" href={s.origin} target="_blank" rel="noreferrer">{s.origin.replace(/^https:\/\//, "")}</a>}
        {s.origin === "agent" && <span className="sk-origin">Saved by the assistant</span>}
      </div>
      <div className="sk-actions">
        {canEdit && s.source === "added" && (
          <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => void remove(s)}>Remove</button>
        )}
        <Switch checked={s.on} disabled={!canEdit || busy === "sw:" + s.name} onCheckedChange={(on) => void flip(s, on)} aria-label={`Use ${s.name}`} />
      </div>
    </li>
  );

  return (
    <>
      <div className="int-head">
        <span className="int-logo"><Lu.Sparkles size={18} /></span>
        <div className="grow">
          <h2>Skills</h2>
          <p className="muted small">Guides the assistant reads before work in their area (SKILL.md, the open Agent Skills format). It sees each one's name and description, and loads the full text only when the request needs it.</p>
        </div>
        {canEdit && !adding && <button type="button" className="btn primary sm" onClick={() => { setAdding(true); setErr(""); }}><Lu.Plus size={14} />Add skill</button>}
      </div>

      {adding && (
        <form className="sk-add" onSubmit={add}>
          <Segmented value={mode} onValueChange={(v) => setMode(v as "url" | "text")} aria-label="Add from"
            items={[{ value: "url", label: "From a link" }, { value: "text", label: "Paste SKILL.md" }]} />
          {mode === "url" ? (
            <label className="field">
              <span className="field-label">Link to the skill</span>
              <input className="input mono" data-autofocus required type="url" value={url} onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/owner/repo/tree/main/skills/my-skill" />
              <span className="field-hint">A GitHub folder of a skill, or a link to its SKILL.md. Only SKILL.md is read; scripts are never run.</span>
            </label>
          ) : (
            <label className="field">
              <span className="field-label">SKILL.md</span>
              <textarea className="textarea mono" data-autofocus required rows={9} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={"---\nname: my-skill\ndescription: When to use it, in one sentence.\n---\n\n# My skill\n..."} />
              <span className="field-hint">Starts with name and description. The assistant picks skills by the description.</span>
            </label>
          )}
          {err && <div className="banner error">{err}</div>}
          <div className="dialog-actions left">
            <button className="btn primary sm" disabled={busy === "add"}>{busy === "add" ? "Adding…" : "Add skill"}</button>
            <button type="button" className="btn sm" onClick={() => { setAdding(false); setErr(""); }}>Cancel</button>
          </div>
        </form>
      )}

      {!skills && !err && <div className="sk-list">{[0, 1, 2, 3].map((i) => <Skeleton key={i} style={{ height: 54, display: "block", marginBottom: 8 }} />)}</div>}
      {!skills && err && <div className="banner error">{err}</div>}
      {skills && (
        <>
          <div className="sk-bar">
            <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills" aria-label="Search skills" />
            <span className="muted small num">{onCount} of {skills.length} on</span>
          </div>
          {shown.length === 0 && <EmptyState compact icon={<Lu.Sparkles size={20} />} title="No skill matches" description={`Nothing named or described like "${q}".`} />}
          {added.length > 0 && <><h3 className="sk-group">Added</h3><ul className="sk-list">{added.map(row)}</ul></>}
          {builtIn.length > 0 && <><h3 className="sk-group">Built in</h3><ul className="sk-list">{builtIn.map(row)}</ul></>}
        </>
      )}
    </>
  );
}

/** Settings › MCP servers: the tools every website box gives its agent (Elementor, Astra). Read only. */
export function BoxMcpCard() {
  const [s, setS] = useState<BoxMcpStatus | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.boxMcp().then(setS).catch((e) => setErr((e as Error).message)); }, []);
  if (err) return null;  // owners and developers only; nothing to show otherwise
  const ready = s?.image.ready;
  const state = !s ? null : !s.available ? { tone: "default" as const, text: "Website boxes are not set up here" }
    : ready === false ? { tone: "warning" as const, text: "Image builds on the next new website (3-4 min)" }
    : { tone: "success" as const, text: "Connected" };
  return (
    <section className="bm-card" aria-label="Built into website boxes">
      <header className="bm-head">
        <div className="grow">
          <h3>Built into every website box</h3>
          <p className="muted small">The assistant in a website box ({s?.agents.join(" and ") ?? "Claude Code and OpenCode"}) talks to the site's own WordPress tools. Nothing to set up.</p>
        </div>
        {state ? <Badge tone={state.tone} dot>{state.text}</Badge> : <Skeleton style={{ width: 90, height: 20 }} />}
      </header>
      <ul className="bm-list">
        {(s?.servers ?? [{ id: "a" }, { id: "b" }] as any[]).map((m) => (
          <li key={m.id} className="bm-row">
            <span className={`sc-dot ${s && s.available && ready !== false ? "ok" : "off"}`} aria-hidden="true" />
            {s ? (
              <div className="grow">
                <b>{m.name}</b> <span className="muted small num">{m.version} · {m.tools} tools</span>
                <small>{m.does}</small>
                <code className="dim small">{m.transport}</code>
              </div>
            ) : <Skeleton style={{ height: 36, flex: 1 }} />}
          </li>
        ))}
      </ul>
      {s?.image.name && <p className="bm-foot muted small">Sandbox image <code>{s.image.name}</code>{ready ? " is built." : ready === false ? " is not built yet." : "."}</p>}
    </section>
  );
}
