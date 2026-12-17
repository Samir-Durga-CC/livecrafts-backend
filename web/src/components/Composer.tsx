import { VoiceWave } from "../widget/VoiceWave";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FloatingMenu } from "./FloatingMenu";
import { api } from "../api";
import { Icon } from "../icons";
import { toast } from "./ui";
import { Dictation, type DictateState } from "../widget/dictation";
import type { UploadedFile } from "../types";

interface Attachment { key: string; name: string; preview: string; state: "uploading" | "ready" | "error"; file?: UploadedFile; error?: string }

export interface Context { pageUrl?: string; selectedTarget?: string }

/** One extra entry in the "+" menu (Comment on the page, New blog post, ...). */
export interface AddItem { key: string; icon: ReactNode; label: string; hint?: string; on?: boolean; disabled?: boolean; onSelect: () => void }

const join = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(" ");

/**
 * The message box.
 *
 * The controls wrap inside the composer when the panel is narrow.
 */
export function Composer({ disabled, placeholder, model, context, draft, externalFile, onClearContext, onSend, extra, footer, chips, canSendExtra, compact, onStop, stopping, onAsk, notice, voice, wave, attachNote, onAddSection, addItems, dictate }: {
  disabled: boolean; placeholder: string; model: string; context: Context; draft?: { text: string; n: number };
  /** A screenshot or file pushed from outside (e.g. "Add screenshot to chat" in the browser pane). */
  externalFile?: { file: UploadedFile; preview: string; n: number };
  /** Older name for `footer` (the widget passes its approval and model pickers here). */
  extra?: ReactNode;
  /** Approval mode, model and context controls. */
  footer?: ReactNode;
  chips?: ReactNode; canSendExtra?: boolean; compact?: boolean;
  /** While the assistant works: Stop sits beside Send. */
  onStop?: () => void; stopping?: boolean;
  /** While the assistant works: what is typed is asked on the side (the work goes on). */
  onAsk?: (text: string) => Promise<void>;
  /** A bar above the input (e.g. "Paused - Continue / note / correction"). */
  notice?: ReactNode;
  /** A voice button of the caller's own (the widget's voice modes). Without it, `dictate` gives the built-in microphone. */
  voice?: ReactNode;
  /** Shown inside the input box itself while the microphone is open (the live level). */
  wave?: ReactNode;
  /** Shown under attached images (e.g. "also save them to the Media Library"). */
  attachNote?: ReactNode;
  /** "+" menu -> Section: opens the Section Gallery (the widget passes it). */
  onAddSection?: () => void;
  /** More entries for the "+" menu. */
  addItems?: AddItem[];
  /** The built-in microphone: speech is written into the box as it is heard; nothing is sent until you press Send. */
  dictate?: { siteId?: string; pageUrl?: string };
  onClearContext: (k: keyof Context) => void; onSend: (text: string, fileIds: string[], files: UploadedFile[]) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [drag, setDrag] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const [sending, setSending] = useState(false);
  const [busyMode, setBusyMode] = useState<"queue" | "ask">("queue");
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const docPicker = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (ta.current && !CSS.supports("field-sizing", "content")) {
      ta.current.style.height = "auto";
      ta.current.style.height = ta.current.scrollHeight + "px";
    }
  }, [text]);
  useEffect(() => { if (draft) { setText(draft.text); ta.current?.focus(); } }, [draft?.n]); // "Edit" on a past message loads it back here
  useEffect(() => {
    if (!externalFile) return;
    const { file, preview } = externalFile;
    setFiles((a) => [...a, { key: `${file.id}-${externalFile.n}`, name: file.filename, preview, state: "ready", file }]);
    ta.current?.focus();
  }, [externalFile?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the built-in microphone (the same streaming dictation the widget uses)
  const [mic, setMic] = useState<DictateState>("off");
  const dict = useRef<Dictation | null>(null);
  const said = useRef({ before: "", done: "" });
  function finishDictation(cancel: boolean) {
    const session = dict.current;
    if (cancel) {
      dict.current = null;
      setText(said.current.before);
      setMic("off");
    }
    session?.stop();
    ta.current?.focus();
  }
  const listening = mic !== "off";
  useEffect(() => () => dict.current?.stop(), []);
  async function toggleMic() {
    if (dict.current?.active) { dict.current.stop(); return; }
    said.current = { before: text, done: "" };
    const d = new Dictation({
      onState: (state) => { if (dict.current === d) setMic(state); },
      onPartial: (t) => dict.current === d && setText(join(said.current.before, said.current.done, t)),
      onFinal: (t) => { if (dict.current !== d) return; said.current.done = join(said.current.done, t); setText(join(said.current.before, said.current.done)); },
      onError: (m) => { if (dict.current === d) { d.stop(); toast.error(m); } },
    });
    dict.current = d;
    if (await d.start({ siteId: dictate?.siteId, pageUrl: dictate?.pageUrl })) {
      if (dict.current !== d) d.stop();
      else ta.current?.focus();
    }
  }

  function add(list: FileList | File[]) {
    for (const f of Array.from(list)) {
      const isImage = f.type.startsWith("image/");
      // Documents are read on the backend; anything else is refused there, so do not queue it at all.
      const isDoc = /\.(pdf|docx|txt|md|csv)$/i.test(f.name || "") || /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|text\/(plain|markdown|csv))$/.test(f.type);
      if (!isImage && !isDoc) continue;
      const key = Math.random().toString(36).slice(2);
      const name = f.name || (isImage ? "pasted-image.png" : "document");
      setFiles((a) => [...a, { key, name, preview: isImage ? URL.createObjectURL(f) : "", state: "uploading" }]);
      api.uploadFile(f.name ? f : new File([f], name, { type: f.type }))
        .then((file) => setFiles((a) => a.map((x) => (x.key === key ? { ...x, state: "ready", file } : x))))
        .catch((e) => setFiles((a) => a.map((x) => (x.key === key ? { ...x, state: "error", error: e.message } : x))));
    }
  }

  const ready = files.filter((f) => f.state === "ready");
  const uploading = files.some((f) => f.state === "uploading");
  const asking = !!onAsk && busyMode === "ask";
  const canSend = !listening && !disabled && !sending && !uploading && (asking ? text.trim().length > 0 : (text.trim().length > 0 || ready.length > 0 || !!canSendExtra));

  async function submit() {
    if (!canSend) return;
    dict.current = null;
    setSending(true);
    try {
      if (asking) {
        await onAsk(text.trim());
      } else {
        const fallback = ready.every((f) => !f.preview) ? "Read the attached document(s)." : "Use the attached file(s).";
        await onSend(text.trim() || (ready.length ? fallback : ""), ready.map((f) => f.file!.id), ready.map((f) => f.file!));
        setFiles((current) => current.filter((f) => !ready.includes(f)));
      }
      setText("");
    } catch {
      // The parent displays the error. Leave the draft and attachments intact.
    } finally {
      setSending(false);
    }
  }

  const below = footer ?? extra;
  const micLabel = mic === "starting" ? "Starting the microphone" : listening ? "Stop dictating" : "Dictate";

  return (
    <div className={`composer cc ${drag ? "drag" : ""} ${disabled ? "off" : ""} ${compact ? "compact" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
      {notice}
      <div className="c-box">
        {(context.selectedTarget || chips) && (
          <div className="chips">
            {chips}
            {context.selectedTarget && <span className="chip"><Icon.Pin size={13} /> <code>{context.selectedTarget}</code><button aria-label="remove" onClick={() => onClearContext("selectedTarget")}><Icon.Close size={12} /></button></span>}
          </div>
        )}
        {files.length > 0 && (
          <div className="attachments">
            {files.map((f) => (
              <div key={f.key} className={`att ${f.state} ${f.preview ? "" : "att-doc"}`} title={f.error ?? f.name}>
                {f.preview
                  ? <img src={f.preview} alt={f.name} />
                  : <span className="att-file"><Icon.Clip size={14} /><small>{f.name.length > 18 ? f.name.slice(0, 15) + "…" : f.name}</small></span>}
                {f.state === "uploading" && <span className="att-badge"><span className="spin" /></span>}
                {f.state === "error" && <span className="att-badge err">!</span>}
                <button className="att-x" aria-label={`Remove ${f.name}`} disabled={sending} onClick={() => setFiles((a) => a.filter((x) => x.key !== f.key))}><Icon.Close size={11} /></button>
              </div>
            ))}
            {attachNote && <div className="att-note">{attachNote}</div>}
          </div>
        )}
        {files.filter((f) => f.state === "error").map((f) => (
          <div className="upload-error" role="alert" key={f.key}>
            {f.name} wasn’t attached. {f.error || "Remove it and try uploading again."}
          </div>
        ))}
        <div className="c-input">
          <textarea ref={ta} rows={1} value={text} disabled={disabled} readOnly={sending || listening} placeholder={listening ? "Listening…" : placeholder}
            aria-label="Message"
            onChange={(e) => { dict.current = null; setText(e.target.value); }}
            onPaste={(e) => { const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/")); if (imgs.length) { e.preventDefault(); add(imgs); } }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
          {wave}
        </div>
        <div className="c-bar">
          <button ref={plus} type="button" className={`c-ico${addOpen ? " on" : ""}`} aria-label="Add" title="Add an image, a file and more"
            onClick={() => setAddOpen(!addOpen)} aria-expanded={addOpen} disabled={disabled}><Icon.Plus size={18} /></button>
          <FloatingMenu anchor={plus} open={addOpen} onClose={() => setAddOpen(false)} align="left">
            <button className="menu-item" onClick={() => { setAddOpen(false); picker.current?.click(); }}>
              <Icon.Image size={16} /><span className="grow"><b>Image</b><small>or drag one in, or paste</small></span>
            </button>
            {/* The backend reads a document's text when it is uploaded and hands it to the assistant with the message. */}
            <button className="menu-item" onClick={() => { setAddOpen(false); docPicker.current?.click(); }}>
              <Icon.Clip size={16} /><span className="grow"><b>File</b><small>pdf, docx, txt, md or csv</small></span>
            </button>
            {onAddSection && (
              <button className="menu-item" onClick={() => { setAddOpen(false); onAddSection(); }}>
                <Icon.Layout size={16} /><span className="grow"><b>Section</b><small>a ready-made section, added as a draft</small></span>
              </button>
            )}
            {addItems?.map((a) => (
              <button key={a.key} className="menu-item" disabled={a.disabled} aria-pressed={a.on} onClick={() => { setAddOpen(false); a.onSelect(); }}>
                {a.icon}<span className="grow"><b>{a.label}</b>{a.hint && <small>{a.hint}</small>}</span>{a.on && <Icon.Check size={14} />}
              </button>
            ))}
          </FloatingMenu>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
          <input ref={docPicker} type="file" accept=".pdf,.docx,.txt,.md,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv" multiple hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
          {below ? <div className="c-foot">{below}</div> : <span className="grow" />}
          {voice ?? (dictate && (listening ? (
            <div className="dictation-float">
              <button type="button" aria-label="Cancel dictation" onClick={() => finishDictation(true)}><Icon.Close size={17} /></button>
              {mic === "starting" ? <span role="status">Connecting…</span> : <VoiceWave agent={dict.current} state={mic} />}
              <button type="button" aria-label="Accept dictation" disabled={mic === "starting"} onClick={() => finishDictation(false)}><Icon.Check size={18} /></button>
            </div>
          ) : (
            <button type="button" className="c-ico c-mic" aria-label={micLabel} title={micLabel}
              disabled={disabled || sending} onClick={() => void toggleMic()}><Icon.Mic size={18} /></button>
          )))}
          {onStop && <button type="button" className="send stop" onClick={onStop} disabled={stopping} aria-label="Pause work" title={stopping ? "Pausing…" : "Pause work and keep progress"}>{stopping ? <span className="spin" /> : <Icon.Stop size={22} />}</button>}
          {onAsk && (text.trim() || ready.length > 0) && (
            <div className="c-busy-mode" role="radiogroup" aria-label="While working">
              <button type="button" role="radio" aria-checked={busyMode === "queue"} className={busyMode === "queue" ? "on" : ""} onClick={() => setBusyMode("queue")} title="Queue to run next">Queue</button>
              <button type="button" role="radio" aria-checked={busyMode === "ask"} className={busyMode === "ask" ? "on" : ""} onClick={() => setBusyMode("ask")} title="Immediate side answer without interrupting">Ask now</button>
            </div>
          )}
          {(!onStop || text.trim() || ready.length > 0) && (
            <button type="button" className="send" onClick={() => void submit()} disabled={!canSend}
              aria-label={asking ? "Ask now" : onAsk ? "Queue message" : "Send"} title={asking ? "Immediate response on the side" : onAsk ? "Queue to run next (Enter)" : "Send (Enter)"}><Icon.Send size={18} /></button>
          )}
        </div>
      </div>
    </div>
  );
}
