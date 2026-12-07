import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PlatformId, ThemePreference, Work } from '@creatorflow/shared';
import { ToastProvider } from './components/ui/Toast';
import { AppProvider, useApp } from './context/AppContext';
import { Sidebar, NavSection } from './components/Sidebar';
import { CommandPalette } from './components/CommandPalette';
import { CreateWorkModal } from './components/CreateWorkModal';
import { EnqueuePublishModal } from './components/EnqueuePublishModal';
import { TransferWorkAccountModal } from './components/TransferWorkAccountModal';
import { WorksView } from './views/WorksView';
import { WorkEditor } from './views/WorkEditor';
import { QueueView } from './views/QueueView';
import { AccountsView } from './views/AccountsView';
import { TemplatesView } from './views/TemplatesView';
import { LogsView } from './views/LogsView';
import { SettingsView } from './views/SettingsView';
import { SettingsCategory } from './views/settings/types';
import { useTheme } from './hooks/useTheme';

function DesktopShell() {
  const { works, activeAccountId, settings, settingsLoaded, apiOnline, saveSettings } = useApp();
  const { mode: themeMode, resolvedDark, setMode } = useTheme();

  const [section, setSection] = useState<NavSection>('works');
  const [settingsCategory, setSettingsCategory] =
    useState<SettingsCategory>('general');
  const [activeWorkId, setActiveWorkId] = useState<string | null>(null);
  const [editorPlatform, setEditorPlatform] = useState<PlatformId>('bilibili');

  const [commandOpen, setCommandOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [enqueueOpen, setEnqueueOpen] = useState(false);
  const [enqueueWork, setEnqueueWork] = useState<Work | null>(null);
  const [transferWorks, setTransferWorks] = useState<Work[]>([]);
  const [createPrefill, setCreatePrefill] = useState<{
    videoPath?: string;
    title?: string;
  }>({});

  // Clear open work editor when switching account workspaces so strict isolation is preserved
  useEffect(() => {
    setActiveWorkId(null);
  }, [activeAccountId]);

  const openEnqueueModal = useCallback((work?: Work | null) => {
    setEnqueueWork(work ?? null);
    setEnqueueOpen(true);
  }, []);

  const openTransferModal = useCallback((items: Work[]) => {
    if (items.length === 0) return;
    setTransferWorks(items);
  }, []);

  // Sync persisted backend `settings.theme` into `useTheme` whenever backend settings load or change
  const lastBackendThemeRef = useRef<ThemePreference | null>(null);
  useEffect(() => {
    if (!settingsLoaded || !settings.theme) return;
    if (settings.theme !== lastBackendThemeRef.current) {
      lastBackendThemeRef.current = settings.theme;
      setMode(settings.theme);
    }
  }, [settingsLoaded, settings.theme, setMode]);

  const handleChangeTheme = useCallback(
    (next: ThemePreference) => {
      lastBackendThemeRef.current = next;
      setMode(next);
      if (apiOnline) {
        saveSettings({ theme: next }).catch(() => {
          // Non-fatal if offline or transient error; localStorage still persists immediately
        });
      }
    },
    [setMode, apiOnline, saveSettings],
  );

  const handleToggleTheme = useCallback(() => {
    handleChangeTheme(resolvedDark ? 'light' : 'dark');
  }, [resolvedDark, handleChangeTheme]);

  const activeWork = activeWorkId
    ? works.find((w) => w.id === activeWorkId) ?? null
    : null;

  const openWorkEditor = useCallback(
    (work: Work, initialPlatform: PlatformId = 'bilibili') => {
      setActiveWorkId(work.id);
      setEditorPlatform(initialPlatform);
      setSection('works');
    },
    [],
  );

  const openNewWorkModal = useCallback(
    (prefill?: { videoPath?: string; title?: string }) => {
      setCreatePrefill(prefill ?? {});
      setCreateOpen(true);
    },
    [],
  );

  const handleSelectSection = useCallback(
    (next: NavSection, category?: SettingsCategory) => {
      if (next === 'settings' && category) {
        setSettingsCategory(category);
      }
      setSection(next);
      setActiveWorkId(null);
    },
    [],
  );

  // Global Keyboard Shortcuts:
  // Cmd/Ctrl+N (New Work), Cmd/Ctrl+K (Quick Search), Cmd/Ctrl+, (Settings)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      } else if (key === 'n') {
        e.preventDefault();
        openNewWorkModal();
      } else if (e.key === ',') {
        e.preventDefault();
        setCommandOpen(false);
        handleSelectSection('settings');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openNewWorkModal, handleSelectSection]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-canvas text-ink">
      <Sidebar
        activeSection={section}
        onSelectSection={(s) => handleSelectSection(s)}
        onOpenNewWork={() => openNewWorkModal()}
        onOpenCommandPalette={() => setCommandOpen(true)}
        resolvedDark={resolvedDark}
        onToggleTheme={handleToggleTheme}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        {section === 'works' && activeWork ? (
          <WorkEditor
            work={activeWork}
            initialPlatform={editorPlatform}
            onBack={() => setActiveWorkId(null)}
            onOpenWork={(w) => openWorkEditor(w)}
            onEnqueuePublish={(w) => openEnqueueModal(w)}
            onTransferAccount={(w) => openTransferModal([w])}
          />
        ) : section === 'works' ? (
          <WorksView
            onEditWork={openWorkEditor}
            onOpenNewWork={openNewWorkModal}
            onGoSettings={() => handleSelectSection('settings', 'api')}
            onEnqueuePublish={(w) => openEnqueueModal(w)}
            onTransferWorks={(items) => openTransferModal(items)}
          />
        ) : section === 'queue' ? (
          <QueueView
            onOpenWork={(w, pid) => openWorkEditor(w, pid ?? 'bilibili')}
            onOpenEnqueueModal={() => openEnqueueModal(null)}
          />
        ) : section === 'accounts' ? (
          <AccountsView />
        ) : section === 'templates' ? (
          <TemplatesView onOpenWork={(w) => openWorkEditor(w)} />
        ) : section === 'logs' ? (
          <LogsView
            onOpenWork={(w, pid) => openWorkEditor(w, pid ?? 'bilibili')}
          />
        ) : (
          <SettingsView
            initialCategory={settingsCategory}
            themeMode={themeMode}
            onChangeTheme={handleChangeTheme}
            onOpenLogs={() => handleSelectSection('logs')}
          />
        )}
      </main>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onSelectWork={(w) => openWorkEditor(w)}
        onNavigate={handleSelectSection}
        onCreateNew={() => openNewWorkModal()}
        resolvedDark={resolvedDark}
        onToggleTheme={handleToggleTheme}
      />

      <CreateWorkModal
        open={createOpen}
        initialVideoPath={createPrefill.videoPath}
        initialTitle={createPrefill.title}
        onClose={() => setCreateOpen(false)}
        onCreated={(work) => openWorkEditor(work)}
      />

      <EnqueuePublishModal
        open={enqueueOpen}
        initialWork={enqueueWork}
        onClose={() => setEnqueueOpen(false)}
        onEnqueued={() => handleSelectSection('queue')}
      />

      <TransferWorkAccountModal
        open={transferWorks.length > 0}
        works={transferWorks}
        onClose={() => setTransferWorks([])}
        onGoAccounts={() => handleSelectSection('accounts')}
        onTransferred={({ mode }) => {
          if (
            mode === 'move' &&
            activeWorkId &&
            transferWorks.some((w) => w.id === activeWorkId)
          ) {
            setActiveWorkId(null);
          }
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppProvider>
        <DesktopShell />
      </AppProvider>
    </ToastProvider>
  );
}
