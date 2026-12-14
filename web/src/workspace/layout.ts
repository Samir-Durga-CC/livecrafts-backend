/**
 * The workspace's shape: which panes are on screen (the layout), which tab the browser pane shows, which side it is
 * on and how wide it is. Kept per browser; the assistant can change the layout and the tab (show_in_workspace).
 */
export type Layout = "chat" | "split" | "browser" | "focus";
export type PaneTab = "health" | "preview" | "changes" | "browser" | "compare" | "activity";
export type Device = "desktop" | "tablet" | "mobile";

export const LAYOUTS: { id: Layout; label: string; hint: string; key: string }[] = [
  { id: "chat", label: "Chat only", hint: "The conversation, full width", key: "1" },
  { id: "split", label: "Chat and browser", hint: "Side by side", key: "2" },
  { id: "browser", label: "Browser only", hint: "The site, with the chat as a floating prompt", key: "3" },
  { id: "focus", label: "Focus", hint: "Browser only, sidebar hidden", key: "4" },
];

export const PANE_TABS: PaneTab[] = ["health", "preview", "changes", "browser", "compare", "activity"];
export const isLayout = (v: unknown): v is Layout => typeof v === "string" && LAYOUTS.some((l) => l.id === v);
export const isPaneTab = (v: unknown): v is PaneTab => typeof v === "string" && (PANE_TABS as string[]).includes(v);

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export const prefsWs = {
  layout: (): Layout => { const v = read("lc_ws_layout"); return isLayout(v) ? v : "split"; },
  setLayout: (l: Layout) => write("lc_ws_layout", l),
  tab: (): PaneTab => { const v = read("lc_ws_tab"); if (v === "preview") return "browser"; return isPaneTab(v) && v !== "compare" ? v : "browser"; },
  setTab: (t: PaneTab) => write("lc_ws_tab", t),
  swapped: () => read("lc_ws_swap") === "1",
  setSwapped: (on: boolean) => write("lc_ws_swap", on ? "1" : "0"),
  /** Width of the chat pane in pixels (the browser takes the rest); 0 = the default. */
  chatWidth: () => Number(read("lc_ws_chat_w")) || 0,
  setChatWidth: (px: number) => write("lc_ws_chat_w", String(Math.round(px))),
  rail: () => read("lc_ws_rail") !== "off",
  setRail: (on: boolean) => write("lc_ws_rail", on ? "on" : "off"),
  /** Sites whose health was already shown once (the first open of a site lands on Health). */
  seen: (siteId: string) => (read("lc_ws_seen") ?? "").split(",").includes(siteId),
  markSeen: (siteId: string) => { const cur = (read("lc_ws_seen") ?? "").split(",").filter(Boolean); if (!cur.includes(siteId)) write("lc_ws_seen", [...cur, siteId].slice(-200).join(",")); },
};

/** A comment on one element of a page (Comment mode): numbered, sent together with the next message. */
export interface ElementComment {
  n: number;
  text: string;
  url: string;
  device: Device;
  label: string;
  selector: string;
  snippet?: string;
  elementor?: { id: string; type: string; widget?: string };
  screenshotId: string;
  /** Where the element sits on the page picture (CSS px of that device), to draw the badge. */
  box: { x: number; y: number; w: number; h: number };
}

/** The message the comments become: one numbered line per element, with where it is and what to do. */
export function commentsMessage(list: ElementComment[], text: string): string {
  if (!list.length) return text;
  const lines = list.map((c) => {
    const where = c.elementor ? `${c.label} (Elementor id ${c.elementor.id})` : c.label;
    const snippet = c.snippet ? ` "${c.snippet.slice(0, 80)}"` : "";
    const note = c.text.trim() ? `: ${c.text.trim()}` : "";
    return `${c.n}. ${where}${snippet} - selector \`${c.selector}\` on ${c.url} (${c.device})${note}`;
  });
  const pages = [...new Set(list.map((c) => c.screenshotId).filter(Boolean))];
  const pic = pages.length ? `\n(Page picture${pages.length > 1 ? "s" : ""}: ${pages.join(", ")})` : "";
  return `${text.trim() ? text.trim() + "\n\n" : ""}Comments on elements of the page (one change per comment, in this order):\n${lines.join("\n")}${pic}`;
}
