import { useEffect } from 'react';
import { PhoneSelectSheet } from './components/PhoneSelectSheet';
import { Toasts } from './components/Toasts';
import { EmptyState } from './components/ui';
import { ModelBuilder } from './pages/ModelBuilder';
import { SketchTo3D } from './pages/SketchTo3D';
import { AppProvider, useApp } from './state/AppContext';

/**
 * Sketch to 3D as a page of its own (/sketch-to-3d): no PMC menu, projects or roles, and nothing is
 * written to a PMC project. The full form is the Model Builder, opened from the sketch and closed
 * back to it. To show the page inside PMC Progress as well, see SKETCH_IN_PMC in config.ts.
 */
export default function SketchApp() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}

function Shell() {
  const { page, session, sessionError } = useApp();
  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelector('.content')?.scrollTo(0, 0);
  }, [page]);
  const allowed = !!session?.sketchTo3d && session.roles.some((r) => r === 'site-engineer' || r === 'pmc-reviewer');
  return (
    <div className="sketch-app">
      <header className="sketch-app-bar">
        <span className="brand-mark" aria-hidden>
          <span className="brand-diamond">◆</span>
          <span className="cube3d">
            <i className="f1" />
            <i className="f2" />
            <i className="f3" />
            <i className="f4" />
            <i className="f5" />
            <i className="f6" />
          </span>
        </span>
        <span className="brand-name">Sketch to 3D</span>
        <span className="spacer" />
        {session && <span className="demo-pill user-pill">{session.fullName}</span>}
      </header>
      <main className="content">
        {!session && !sessionError ? (
          <EmptyState title="Loading…" />
        ) : !allowed ? (
          <EmptyState title="No access to Sketch to 3D">
            {sessionError ?? (session?.sketchTo3d ? 'Your user has no PMC role. Ask the administrator to give you PMC Site Engineer or PMC Reviewer.' : 'Sketch to 3D is not switched on for this site.')}
          </EmptyState>
        ) : page === 'builder' ? (
          <ModelBuilder />
        ) : (
          <SketchTo3D />
        )}
      </main>
      <PhoneSelectSheet />
      <Toasts />
    </div>
  );
}
