import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Icon } from "../icons";
import { SECTION_LABEL, clearNotes, desktopOn, desktopPromptNeeded, desktopSupported, disableDesktop, enableDesktop, markRead, unreadBy, useNotes, type Note, type Section } from "../notify";
import { Tip, cx } from "./ui";

const SECTIONS: Section[] = ["escalation", "team", "autopilot", "chat", "health", "changes", "browser"];
const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

/** The bell in the top bar: everything that happened, grouped by section, with the system-notification switch. */
export function NotificationBell({ onOpen }: { onOpen: (url?: string, section?: Section) => void }) {
  const notes = useNotes();
  const unread = notes.filter((n) => !n.read).length;
  const on = desktopOn();
  const needPrompt = desktopPromptNeeded();
  return (
    <Popover onOpenChange={(o) => { if (!o) markRead(); }}>
      <Tip content={unread ? `Notifications (${unread} new)` : needPrompt ? "Notifications (turn on desktop alerts)" : "Notifications"}>
        <PopoverTrigger className="icon-btn nb-trigger" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}>
          <Icon.Bell size={17} />{unread > 0 && <span className="nb-count num">{unread > 9 ? "9+" : unread}</span>}
          {unread === 0 && needPrompt && <span className="nb-count" style={{ width: 7, height: 7, minWidth: 7, padding: 0, background: "var(--warn, #d97706)" }} aria-hidden="true" />}
        </PopoverTrigger>
      </Tip>
      <PopoverContent side="bottom" align="end" sideOffset={8} className="nb-panel">
        <div className="nb-head">
          <PopoverTitle>Notifications</PopoverTitle>
          <span className="grow" />
          {notes.length > 0 && <button type="button" className="btn ghost sm" onClick={clearNotes}>Clear</button>}
        </div>
        {desktopSupported() && (
          <div className="nb-desktop">
            <span className="grow">{on ? "Desktop alerts are on, even when Livecrafts is in the background." : "Get an alert on this computer (even out of the browser) when a session, routine, or escalation happens."}</span>
            {on ? <button type="button" className="btn ghost sm" onClick={disableDesktop}>Turn off</button>
              : <button type="button" className="btn primary sm" onClick={() => void enableDesktop()}>Turn on</button>}
          </div>
        )}
        {notes.length === 0 && <p className="nb-empty">Nothing yet. Finished chats, approvals, speed tests and changes to review show here.</p>}
        {SECTIONS.map((s) => {
          const list = notes.filter((n) => n.section === s).slice(0, 6);
          if (!list.length) return null;
          const u = unreadBy(notes, s);
          return (
            <section key={s} className="nb-sec">
              <h4>{SECTION_LABEL[s]}{u > 0 && <span className="nb-sec-count num">{u}</span>}</h4>
              <ul>{list.map((n: Note) => (
                <li key={n.id}>
                  <button type="button" className={cx("nb-item", !n.read && "new", n.tone)} onClick={() => onOpen(n.url, n.section)}>
                    <span className="nb-dot" />
                    <span className="grow"><b>{n.title}</b>{n.body && <small>{n.body}</small>}</span>
                    <time className="num">{ago(n.at)}</time>
                  </button>
                </li>
              ))}</ul>
            </section>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
