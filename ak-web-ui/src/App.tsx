import React from "react";
import { AppShell, Button, Panel } from "./components";
import { AppProvider, useApp } from "./store/appStore";
import BoxSaveView from "./views/BoxSaveView";
import GachaSandboxView from "./views/GachaSandboxView";
import ModSandboxView from "./views/ModSandboxView";
import OverviewView from "./views/OverviewView";
import RelicsView from "./views/RelicsView";
import Rlv2BuildView from "./views/Rlv2BuildView";
import SlotsIllustsView from "./views/SlotsIllustsView";
import SnapshotsView from "./views/SnapshotsView";
import SpecialOpsView from "./views/SpecialOpsView";
import StudioBundleView from "./views/StudioBundleView";
import StudioCharView from "./views/StudioCharView";
import StudioLevelView from "./views/StudioLevelView";
import StudioMapView from "./views/StudioMapView";
import StudioReportsView from "./views/StudioReportsView";
import StudioStoryView from "./views/StudioStoryView";
import TrainerView from "./views/TrainerView";

interface BoundaryState {
  error: Error | null;
}

class ViewErrorBoundary extends React.Component<
  { viewKey: string; children: React.ReactNode },
  BoundaryState
> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: { viewKey: string }) {
    if (prevProps.viewKey !== this.props.viewKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <Panel title="视图渲染异常" code="PRTS // FAULT" accent="crimson">
          <p className="text-[12.5px] text-[var(--text-secondary)] mb-3">
            当前工作台遇到未捕获异常：
          </p>
          <pre className="ak-mono text-[11.5px] p-3 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] overflow-x-auto text-[var(--accent-crimson)] mb-3">
            {this.state.error.message}
          </pre>
          <Button variant="secondary" size="sm" onClick={() => this.setState({ error: null })}>
            重试加载视图
          </Button>
        </Panel>
      );
    }
    return this.props.children;
  }
}

const ActiveViewRouter: React.FC = () => {
  const { activeView } = useApp();

  const renderView = () => {
    switch (activeView) {
      case "overview":
        return <OverviewView />;
      case "rlv2-build":
        return <Rlv2BuildView />;
      case "relics":
        return <RelicsView />;
      case "snapshots":
        return <SnapshotsView />;
      case "special-ops":
        return <SpecialOpsView />;
      case "trainer":
        return <TrainerView />;
      case "mod-sandbox":
        return <ModSandboxView />;
      case "box-save":
        return <BoxSaveView />;
      case "gacha-sandbox":
        return <GachaSandboxView />;
      case "slots-illusts":
        return <SlotsIllustsView />;
      case "studio-level":
        return <StudioLevelView />;
      case "studio-map":
        return <StudioMapView />;
      case "studio-story":
        return <StudioStoryView />;
      case "studio-char":
        return <StudioCharView />;
      case "studio-bundle":
        return <StudioBundleView />;
      case "studio-reports":
        return <StudioReportsView />;
      default:
        return <OverviewView />;
    }
  };

  return <ViewErrorBoundary viewKey={activeView}>{renderView()}</ViewErrorBoundary>;
};

export default function App() {
  return (
    <AppProvider>
      <AppShell>
        <ActiveViewRouter />
      </AppShell>
    </AppProvider>
  );
}
