import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Icon } from "../icons";
import { BrowserPane } from "../workspace/BrowserPane";
import { cx } from "./ui";
import type { Context } from "./Composer";
import { Preview } from "./Preview";
import { RequestChanges } from "./RequestChanges";
import type { RequestGroup } from "../util";

export type PanelTab = "preview" | "browser" | "changes";
export const PANEL_TABS: PanelTab[] = ["preview", "browser", "changes"];

/**
 * The right panel: the live preview of the site, the assistant's own browser (wp-admin, watched live) and the changes
 * of this chat. A panel only exists while its tab is selected, so the browser streams only while someone looks at it.
 */
export function ChangesPanel({ tab, onTab, jobId, groups, context, siteUrl, siteId, reloadKey, navigate, busy, waiting, browserBusy, onRevert, onOpen, onClose }: {
  tab: PanelTab; onTab: (t: PanelTab) => void; jobId: string; groups: RequestGroup[]; context: Context; siteUrl?: string; siteId?: string; reloadKey: number;
  navigate?: { url: string; n: number }; busy: boolean;
  /** The chat waits for the person (an approval). */
  waiting?: boolean;
  /** The assistant is working in its browser right now (a live dot on the tab). */
  browserBusy?: boolean;
  onRevert: (g: RequestGroup) => Promise<void>; onOpen: (url: string) => void; onClose: () => void;
}) {
  const count = groups.filter((g) => g.changes.length).length;
  return (
    <aside className={cx("rpanel", tab !== "changes" && "is-preview", tab === "browser" && "is-browser")}>
      <Tabs className="rp-tabs" value={tab} onValueChange={(v) => { if (v && PANEL_TABS.includes(v as PanelTab)) onTab(v as PanelTab); }}>
        <div className="rpanel-head">
          <TabsList className="rp-tablist" aria-label="Side panel">
            <TabsTab value="preview"><Icon.Eye size={15} /> Preview</TabsTab>
            <TabsTab value="browser"><Icon.Window size={15} /> Browser{browserBusy && <span className="live-dot" aria-label="working" />}</TabsTab>
            <TabsTab value="changes"><Icon.List size={15} /> Changes{count > 0 && <span className="count num">{count}</span>}</TabsTab>
            <TabsIndicator />
          </TabsList>
          <button type="button" className="ghost-icon" onClick={onClose} aria-label="Close panel"><Icon.Close size={18} /></button>
        </div>

        <TabsPanel value="preview" className="rp-panel fill">
          <Preview siteUrl={siteUrl} siteId={siteId} pageUrl={context.pageUrl} reloadKey={reloadKey} navigate={navigate} />
        </TabsPanel>
        <TabsPanel value="browser" className="rp-panel fill">
          <BrowserPane jobId={jobId} running={busy} waiting={waiting} />
        </TabsPanel>
        <TabsPanel value="changes" className="rp-panel">
          {(context.pageUrl || context.selectedTarget) && (
            <div className="ctx-card">
              <div className="ctx-title">Context from the page</div>
              {context.pageUrl && <div className="ctx-line"><Icon.Globe size={14} /> {context.pageUrl.replace(/^https?:\/\//, "")}</div>}
              {context.selectedTarget && <div className="ctx-line"><Icon.Pin size={14} /> <code>{context.selectedTarget}</code></div>}
            </div>
          )}
          <RequestChanges jobId={jobId} groups={groups} busy={busy} onRevert={onRevert} onOpen={onOpen} />
        </TabsPanel>
      </Tabs>
    </aside>
  );
}
