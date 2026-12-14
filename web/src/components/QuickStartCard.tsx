import { useEffect, useState } from "react";
import { api, type PluginRelease } from "../api";
import { Icon } from "../icons";
import { Tip, toast } from "./ui";

/**
 * Quick Start card: Step 1 downloads or drags `livecrafts.zip` into WordPress (Plugins -> Add New -> Upload Plugin);
 * Step 2 connects the WordPress site with its Application Password.
 */
export function QuickStartCard({ onConnect, onClose }: { onConnect: () => void; onClose?: () => void }) {
  const [rel, setRel] = useState<PluginRelease | null>(null);
  const [zipUrl, setZipUrl] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let off = false;
    api.pluginRelease().then((r) => { if (!off) setRel(r); }).catch(() => {});
    api.pluginZipUrl().then((u) => { if (!off) setZipUrl(u); }).catch(() => {});
    return () => { off = true; };
  }, []);

  const download = async () => {
    setBusy(true);
    try {
      const v = await api.downloadPlugin();
      toast.success(`Downloaded livecrafts.zip${v ? ` (${v})` : ""}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const zipName = rel?.version ? `livecrafts-${rel.version}.zip` : "livecrafts.zip";

  const onDragStart = (e: React.DragEvent<HTMLElement>) => {
    if (!zipUrl) return;
    e.dataTransfer.effectAllowed = "copy";
    // Chromium/Chrome supports dragging a file directly out of the browser onto desktop or another tab's file dropzone.
    e.dataTransfer.setData("DownloadURL", `application/zip:${zipName}:${zipUrl}`);
    e.dataTransfer.setData("text/uri-list", zipUrl);
  };

  return (
    <div className="qs-card">
      <div className="qs-head">
        <div>
          <h2>Quick start</h2>
          <p className="muted">Install the Livecrafts plugin on WordPress, then connect your site.</p>
        </div>
        {onClose && (
          <Tip content="Close quick start">
            <button type="button" className="icon-btn" aria-label="Close quick start" onClick={onClose}><Icon.Close size={16} /></button>
          </Tip>
        )}
      </div>

      <div className="qs-steps">
        <div className="qs-step">
          <div className="qs-num num">1</div>
          <div className="qs-body">
            <b>Install the WordPress plugin {rel ? <span className="qs-ver">v{rel.version}</span> : null}</b>
            <p className="muted">
              In WordPress, open <b>Plugins → Add New → Upload Plugin</b>. Click <b>Download</b> below, then drag <code>{zipName}</code> from your browser’s Downloads bar onto WordPress’s <b>Choose File</b> button.
            </p>
            <div className="qs-actions">
              <button type="button" className="btn sm" onClick={() => void download()} disabled={busy}>
                <Icon.Download size={14} />{busy ? "Downloading…" : `Download ${zipName}`}
              </button>
              <Tip content="Drag onto your Desktop or a folder (browsers block dragging directly into another tab's Choose File)">
                <a
                  href={zipUrl || "#"}
                  download={zipName}
                  draggable={!!zipUrl}
                  onDragStart={onDragStart}
                  onClick={(e) => { if (!zipUrl) { e.preventDefault(); void download(); } }}
                  className={`qs-drag${zipUrl ? "" : " disabled"}`}
                >
                  <Icon.Plug size={14} />
                  <span>Drag to Desktop</span>
                </a>
              </Tip>
            </div>
          </div>
        </div>

        <div className="qs-step">
          <div className="qs-num num">2</div>
          <div className="qs-body">
            <b>Connect your WordPress site</b>
            <p className="muted">
              Create an Application Password in <b>Users → Profile → Application Passwords</b>, then connect your site here.
            </p>
            <div className="qs-actions">
              <button type="button" className="btn primary sm" onClick={onConnect}>
                <Icon.Plus size={14} /> Connect a site
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
