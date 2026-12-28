import { StrictMode, lazy, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import DashboardPage from "./DashboardPage";
import ChatsPage from "./ChatsPage";
import LibraryPage from "./LibraryPage";
import ComponentsPage from "./ComponentsPage";
import UsagePage from "./UsagePage";
import WorkspacePage from "./WorkspacePage";
import ResourcesPage from "./ResourcesPage";
import AdminPage from "./AdminPage";
import TasksPage from "./TasksPage";
import AutopilotPage from "./AutopilotPage";
import RunPage from "./RunPage";
import SupportPage from "./SupportPage";
import { Shell } from "./components/shell/Shell";
import { ShellProvider } from "./components/shell/ShellContext";
import { AppShell } from "./components/shell/AppShell";
import { EmptyState } from "./components/ui";
import { Icon } from "./icons";
import { useRoute, type Route } from "./router";
import { applyTheme } from "./components/ui/theme";
import "./theme.css";
import "./styles.css";
import "./phase2.css";
import "./ui.css";
import "./tasks.css";
import "./workspace/workspace.css";
import "./shell.css";
import "./chat.css";
import "./workspace/browser-panel.css";
import "./automation.css";
import "./polish.css";
import "./look.css";
import "./websites.css";
import "./central.css";
import "./automation/flow.css";
import "./workspaces.css";

// The saved light/dark choice, before the first paint.
applyTheme();

// ?embed=1 = the chat inside the WordPress widget (iframe); /components = the component gallery; otherwise the app.
const WidgetApp = lazy(() => import("./widget/WidgetApp"));
const embed = new URLSearchParams(location.search).has("embed");
if (embed) document.documentElement.classList.add("embed");

/** The page for an address. Each page keeps its state while you stay on it; the chat stays mounted across chats. */
function page(route: Route): ReactNode {
  switch (route.key) {
    case "dashboard": return <DashboardPage />;
    case "chat": return <App route={route} />;
    case "chats": return <ChatsPage />;
    case "autopilot": return <AutopilotPage />;
    case "run": return <RunPage />;
    case "support": return <SupportPage />;
    case "tasks": return <TasksPage />;
    case "admin": return <AdminPage />;
    case "usage": return <UsagePage />;
    case "workspace": return <WorkspacePage />;
    case "resources": return <ResourcesPage />;
    case "library": return <LibraryPage />;
    default: return (
      <AppShell active="dashboard">
        <div className="page route-enter">
          <EmptyState icon={<Icon.Info size={22} />} title="This page does not exist" description="The address may be old or mistyped."
            action={<a className="btn primary" href="/">Go to your websites</a>} />
        </div>
      </AppShell>
    );
  }
}

function Routes() {
  const route = useRoute();
  return <Shell route={route}><div key={route.key ?? "none"} className="app-page">{page(route)}</div></Shell>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {embed ? <Suspense fallback={null}><WidgetApp /></Suspense>
      : /^\/components\/?$/.test(location.pathname) ? <ComponentsPage />
      : <ShellProvider><Routes /></ShellProvider>}
  </StrictMode>,
);
