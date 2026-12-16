import { useEffect, useRef } from "react";
import { Icon } from "../icons";

export function BrowserTabs({ tabs, active, onSelect, onClose, onAdd, onHide, locked }: {
  tabs: { id: string; title: string }[]; active: string;
  onSelect: (id: string) => void; onClose?: (id: string) => void;
  onAdd?: () => void; onHide: () => void; locked?: boolean;
}) {
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => { selected.current?.scrollIntoView({ inline: "nearest", block: "nearest" }); }, [active]);
  return (
    <div className="browser-tabs">
      <div className="bp-tabs-inline" aria-label="Browser tabs">
        {tabs.map(({ id, title }) => (
          <div key={id} ref={id === active ? selected : null} className={id === active ? "bp-tab-pill on" : "bp-tab-pill"}>
            <button type="button" className="bp-tab-main" aria-pressed={id === active} disabled={locked && id !== active}
              title={title} onClick={() => { if (id !== active) onSelect(id); }}>
              {id === "admin" ? <span className="bp-fav wp">W</span> : <Icon.Globe size={13} />}
              <span className="bp-tab-text">{title}</span>
            </button>
            {onClose && <button type="button" className="bp-tab-x" aria-label={`Close ${title}`} onClick={() => onClose(id)}><Icon.Close size={12} /></button>}
          </div>
        ))}
      </div>
      {onAdd && <button type="button" className="ghost-icon xs" title="New tab" aria-label="New tab" onClick={onAdd}><Icon.Plus size={16} /></button>}
      <button type="button" className="ghost-icon xs" title="Hide tabs" aria-label="Hide tabs" onClick={onHide}><Icon.ChevronUp size={15} /></button>
    </div>
  );
}
