import { api } from "../api";
import { useContext } from "react";
import { PreviewSite, needsGuest, openExternal } from "../workspace/guest";
import { Icon } from "../icons";
import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Code block with a language label and a copy button (like ChatGPT / Claude). */
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const child: any = Array.isArray(children) ? children[0] : children;
  const lang = /language-([\w-]+)/.exec(child?.props?.className ?? "")?.[1] ?? "text";
  const code = String(child?.props?.children ?? "").replace(/\n$/, "");
  return (
    <div className="codeblock">
      <div className="cb-head">
        <span>{lang}</span>
        <button onClick={() => navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); })}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

/**
 * Where a link in an answer opens: the chat page registers its Browser pane (a new tab there), so a link the assistant
 * gives opens beside the chat. Ctrl/Cmd/Shift-click, or no pane (the widget), opens a browser tab as usual.
 */
let linkOpener: ((url: string) => void) | null = null;
export function setLinkOpener(f: ((url: string) => void) | null) { linkOpener = f; }

export function openChatLink(url: string) {
  if (linkOpener) { linkOpener(url); return true; }
  return false;
}

/** The bot's answer: Markdown (bold, lists, links, tables, code), no raw HTML, with a typing caret while it streams. */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const site = useContext(PreviewSite);
  return (
    <div className={`md ${streaming ? "streaming" : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: CodeBlock,
          a: ({ node: _n, ...p })  => /^\/jobs\/[\w-]+\/meshes\/[a-f0-9-]{36}\.glb$/.test(p.href ?? "") ?
            <button type="button" className="fd-link" onClick={() => void api.downloadMesh(p.href!).catch(() => window.alert("Could not download this mesh. Check your access and try again."))}>{p.children}</button>
          : needsGuest(site, p.href ?? "") ? <span>
            <button type="button" className="fd-link" onClick={() => linkOpener?.(p.href!)}>{/^https?:/.test(String(p.children)) ? "Draft preview" : p.children} · Open</button>
            <button type="button" className="ghost-icon xs" aria-label="Open in browser" title="Open in browser" onClick={() => openExternal(site, p.href!)}><Icon.External size={13} /></button>
          </span> : <a {...p} target="_blank" rel="noreferrer" onClick={(e) => {
            const href = String(p.href ?? "");
            if (!linkOpener || !/^https?:\/\//i.test(href) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault(); linkOpener(href);
          }} title={linkOpener && /^https?:\/\//i.test(String(p.href ?? "")) ? "Opens in the Browser tab (Ctrl-click: a new browser tab)" : undefined} />,
          table: ({ node: _n, ...p }) => <div className="table-wrap"><table {...p} /></div>,
        }}
      >
        {text}
      </ReactMarkdown>
      {streaming && <span className="caret" aria-hidden="true" />}
    </div>
  );
}
