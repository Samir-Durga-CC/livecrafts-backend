import { useEffect, useRef, useState } from "react";
import { Icon, Lu } from "../icons";
import type { Device, ElementComment } from "./layout";

type Values = { text: string; color: string; backgroundColor: string; opacity: string; fontFamily: string; fontSize: string };
type Pick = Omit<ElementComment, "n" | "text"> & { tag: string; original: Values; left: number; top: number };
const fields: Record<keyof Values, string> = {
  text: "Text", color: "Text color", backgroundColor: "Background", opacity: "Opacity", fontFamily: "Font", fontSize: "Font size",
};

// The page copy runs in an opaque sandbox. Only the selected node is changed, never the live WordPress page.
const bridge = `<script>(() => {
  let el, original, children, css;
  function restore() {
    if (!el) return;
    el.style.cssText = css;
    el.replaceChildren(...children);
    el = null;
  }
  window.addEventListener('message', e => {
    if (e.source !== parent || !e.data) return;
    const {type, selector, edits} = e.data;
    if (type === 'lc-reset') return restore();
    if (type === 'lc-read') {
      restore();
      try { el = document.querySelector(selector); } catch { return; }
      if (!el || !el.style) return;
      css = el.style.cssText;
      children = Array.from(el.childNodes);
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      original = {text: el.innerText || '', color:s.color, backgroundColor:s.backgroundColor,
        opacity:s.opacity, fontFamily:s.fontFamily, fontSize:s.fontSize};
      parent.postMessage({type:'lc-values', selector, original, tag:el.localName, left:r.left, top:r.bottom}, '*');
      el.style.outline = '2px solid #1688ff';
      el.style.outlineOffset = '2px';
    }
    if (type === 'lc-update' && el) {
      if (edits.text === original.text) el.replaceChildren(...children);
      else el.textContent = edits.text;
      for (const key of ['color','backgroundColor','opacity','fontFamily','fontSize']) {
        el.style[key] = edits[key];
      }
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') parent.postMessage({type:'lc-cancel'}, '*');
  });
})();</script>`;

function swatch(value: string) {
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  const parts = value.match(/\d+/g);
  return parts && parts.length >= 3 ? "#" + parts.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("") : "#000000";
}

export function PageInspector({ html, url, device, width, height, scale, comments, onComment, onDone }: {
  html: string; url: string; device: Device; width: number; height: number; scale: number;
  comments: ElementComment[]; onComment: (c: Omit<ElementComment, "n">, n?: number) => void; onDone: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<Omit<ElementComment, "n" | "text"> | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [values, setValues] = useState<Values | null>(null);
  const [note, setNote] = useState("");
  const [expanded, setExpanded] = useState(false);
  const send = (type: string, data = {}) => frame.current?.contentWindow?.postMessage({ type, ...data }, "*");
  const cancel = () => {
    send("lc-reset");
    setPick(null); setValues(null); setNote(""); setExpanded(false);
    pending.current = null;
  };
  useEffect(() => {
    const escape = () => { if (pending.current) cancel(); else onDone(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") escape(); };
    const receive = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data) return;
      const d = e.data;
      if (d.type === "lc-cancel") escape();
      if (d.type === "lc-element-picked" && typeof d.selector === "string" && d.selector) {
        pending.current = { url, device, selector: d.selector, screenshotId: "", label: String(d.label || "Element"),
          snippet: String(d.snippet || ""), elementor: d.elementor, box: d.box };
        send("lc-read", { selector: d.selector });
      }
      if (d.type === "lc-values" && pending.current && pending.current.selector === d.selector &&
          Object.keys(fields).every(k => typeof d.original?.[k] === "string")) {
        setPick({ ...pending.current, original: d.original, tag: String(d.tag), left: Number(d.left), top: Number(d.top) });
        setValues(d.original); setNote(""); setExpanded(false);
      }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("message", receive);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("message", receive); };
  }, [device, url, onDone]);

  function update(key: keyof Values, value: string) {
    if (!values) return;
    const edits = { ...values, [key]: value };
    setValues(edits);
    send("lc-update", { edits });
  }
  function confirm() {
    if (!pick || !values || !pending.current) return;
    const changes = (Object.keys(fields) as (keyof Values)[]).filter(k => values[k] !== pick.original[k])
      .map(k => fields[k] + ": " + JSON.stringify(values[k]));
    onComment({ ...pending.current, text: [note.trim(), ...changes].filter(Boolean).join(" · ") });
    cancel();
  }

  return <div className="page-inspector">
    <div className="pv2-frame" style={{ width, height, transform: `translateX(-50%) scale(${scale})` }}>
      <iframe ref={frame} srcDoc={html + bridge} title="Comment on page" sandbox="allow-scripts" />
    </div>
    {pick && values && (
      <form className={expanded ? "element-card expanded" : "element-card"}
        style={{ left: Math.max(8, Math.min(pick.left * scale, width * scale - 348)),
          top: Math.max(8, Math.min(pick.top * scale + 9, height * scale - (expanded ? 390 : 110))) }}
        onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <div className="bp-ann-head">
          <button className="ghost-icon xs" type="button" aria-label="Edit element properties" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Lu.Sliders size={16} /></button>
          <input key={pick.selector} autoFocus aria-label="Element comment" className="bp-ann-input" placeholder="Add a comment…" value={note} onChange={e => setNote(e.target.value)} />
          <button type="button" className="ghost-icon xs" aria-label="Cancel comment" title="Cancel comment" onClick={cancel}><Icon.Close size={15} /></button>
          {!expanded && <button className="bp-ann-ok" title="Add to chat" aria-label="Add to chat"><Icon.Check size={15} /></button>}
        </div>
        {expanded && <>
          <div className="element-fields">
            <div className="element-tag">&lt;{pick.tag}&gt; · Preview only</div>
            {(Object.keys(fields) as (keyof Values)[]).map(k => (
              <div className="bp-prop-row" key={k}>
                <span>{fields[k]}</span>
                <span className="bp-color-wrap">
                  {(k === "color" || k === "backgroundColor") && <input type="color" aria-label={fields[k] + " picker"} value={swatch(values[k])} onChange={e => update(k, e.target.value)} />}
                  <input className="input sm" aria-label={fields[k]} value={values[k]} onChange={e => update(k, e.target.value)}
                    {...(k === "opacity" ? { type: "number", min: 0, max: 1, step: 0.01 } : {})} />
                </span>
              </div>
            ))}
          </div>
          <div className="bp-ann-foot"><button type="button" className="btn ghost sm" onClick={cancel}>Cancel</button>
            <button className="btn primary sm"><Icon.Check size={14} />Add to chat</button></div>
        </>}
      </form>
    )}
    <div className="inspector-toolbar">
      <Icon.Cursor size={15} />{comments.length ? `${comments.length} added to chat` : "Select an element"}
      <button type="button" onClick={onDone}>Done</button>
    </div>
  </div>;
}
