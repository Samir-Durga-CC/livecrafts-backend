import { useEffect, useState } from "react";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { AppShell } from "./components/shell/AppShell";
import { useShell } from "./components/shell/ShellContext";
import { EmptyState, PageHeader } from "./components/ui";
import { Lu } from "./icons";
import { replaceUrl } from "./router";
import { TemplatesTab } from "./TemplatesPage";
import { ComponentsGallery } from "./ComponentsPage";
import { SectionUsageTab } from "./SectionUsagePage";

type Tab = "templates" | "components" | "sections";
const TABS: Array<{ value: Tab; label: string; icon: typeof Lu.FileText }> = [
  { value: "templates", label: "Templates", icon: Lu.FileText },
  { value: "components", label: "Components", icon: Lu.LayoutGrid },
  { value: "sections", label: "Section usage", icon: Lu.BarChart },
];
const isTab = (v: unknown): v is Tab => TABS.some((t) => t.value === v);
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * /library - everything the assistant builds pages from, for one website: the templates and where each is used, the
 * component gallery (each section drawn by the site itself), and how often each gallery section was added.
 * The old /templates and /section-usage addresses open their tab here.
 */
export default function LibraryPage() {
  const shell = useShell();
  const sites = shell.sites;
  const [tab, setTab] = useState<Tab>(() => {
    const q = new URLSearchParams(location.search).get("tab");
    return isTab(q) ? q : location.pathname.startsWith("/section-usage") ? "sections" : "templates";
  });
  const [siteId, setSiteId] = useState(() => new URLSearchParams(location.search).get("site") ?? localStorage.getItem("lc_site") ?? "");
  // Templates and components belong to one website; section usage can also count all of them ("").
  const known = sites.some((s) => s.id === siteId);
  const oneSite = known ? siteId : sites[0]?.id ?? "";
  const usageSite = siteId === "" || known ? siteId : "";
  const shownSite = tab === "sections" ? usageSite : oneSite;
  const site = sites.find((s) => s.id === shownSite);

  useEffect(() => {
    const q = new URLSearchParams();
    if (tab !== "templates") q.set("tab", tab);
    if (shownSite) q.set("site", shownSite);
    replaceUrl(`/library${q.size ? `?${q}` : ""}`);
  }, [tab, shownSite]);

  const pick = (id: string) => { setSiteId(id); if (id) try { localStorage.setItem("lc_site", id); } catch { /* private mode */ } };

  return (
    <AppShell active="library">
      <div className="page route-enter lib-page">
        <PageHeader title="Library"
          description={<>The ready-made pieces the assistant builds pages from{site ? <> on <b>{site.name}</b></> : ""}: which templates are in use, what each one looks like, and how often each section was added.</>}
          actions={sites.length > 0 && (
            <label className="lib-site">
              <Lu.Globe size={15} />
              <select className="select-native sm" value={shownSite} onChange={(e) => pick(e.target.value)} aria-label="Website">
                {tab === "sections" && <option value="">All websites</option>}
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name} · {host(s.url)}</option>)}
              </select>
            </label>
          )} />

        {shell.loaded && sites.length === 0 ? (
          <EmptyState icon={<Lu.Layers size={22} />} title="No website connected yet" description="The library lives on a WordPress site with the Livecrafts plugin. Connect one to see its templates and components."
            action={<button type="button" className="btn primary" onClick={() => shell.openDialog("site")}><Lu.Plus size={15} />Connect a WordPress site</button>} />
        ) : (
          <Tabs className="lib-tabs" value={tab} onValueChange={(v) => { if (isTab(v)) setTab(v); }}>
            <TabsList aria-label="Library">
              {TABS.map((t) => <TabsTab key={t.value} value={t.value}><t.icon size={15} />{t.label}</TabsTab>)}
              <TabsIndicator />
            </TabsList>
            <TabsPanel value="templates">{tab === "templates" && oneSite && <TemplatesTab key={oneSite} siteId={oneSite} site={sites.find((s) => s.id === oneSite)} />}</TabsPanel>
            <TabsPanel value="components">{tab === "components" && oneSite && <ComponentsGallery key={oneSite} siteId={oneSite} site={sites.find((s) => s.id === oneSite)} />}</TabsPanel>
            <TabsPanel value="sections">{tab === "sections" && <SectionUsageTab siteId={usageSite} sites={sites} onPick={pick} />}</TabsPanel>
          </Tabs>
        )}
      </div>
    </AppShell>
  );
}
