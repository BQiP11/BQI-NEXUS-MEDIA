import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Bot,
  Calendar,
  CheckCircle2,
  Clapperboard,
  Compass,
  CreditCard,
  FolderOpen,
  Globe,
  Languages,
  Loader2,
  LogOut,
  MapPin,
  Menu,
  Mic,
  MousePointer2,
  Plug,
  Radio,
  RefreshCw,
  ScrollText,
  Settings,
  Sparkles,
  Terminal,
  X,
  Youtube,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveAgentCursors } from './components/LiveAgentCursors';
import { SignedOutGate } from './components/SignedOutGate';
import { VoiceAssistantDock } from './components/VoiceAssistantDock';
import { clearMediaTicket, ensureMediaTicket, nexusApi } from './lib/api';
import {
  getFirebaseInitError,
  getYouTubeAccessToken,
  logoutNexus,
  refreshYouTubeOAuthToken,
  signInWithGoogleAndYouTube,
  subscribeAuth,
  subscribeYouTubeToken,
} from './lib/firebase';

const AnalyticsReportsPage = lazy(() =>
  import('./pages/DistributionAndAnalyticsPages').then((m) => ({ default: m.AnalyticsReportsPage })),
);
const PublishingCalendarPage = lazy(() =>
  import('./pages/DistributionAndAnalyticsPages').then((m) => ({ default: m.PublishingCalendarPage })),
);
const YouTubePublishingPage = lazy(() =>
  import('./pages/DistributionAndAnalyticsPages').then((m) => ({ default: m.YouTubePublishingPage })),
);

const AIWorkforcePage = lazy(() =>
  import('./pages/ExecutiveAndIntelligencePages').then((m) => ({ default: m.AIWorkforcePage })),
);
const ContentIntelligencePage = lazy(() =>
  import('./pages/ExecutiveAndIntelligencePages').then((m) => ({ default: m.ContentIntelligencePage })),
);
const DouyinTrendRadarPage = lazy(() =>
  import('./pages/ExecutiveAndIntelligencePages').then((m) => ({ default: m.DouyinTrendRadarPage })),
);
const ExecutiveCommandCenterPage = lazy(() =>
  import('./pages/ExecutiveAndIntelligencePages').then((m) => ({ default: m.ExecutiveCommandCenterPage })),
);
const VideoDiscoveryPage = lazy(() =>
  import('./pages/ExecutiveAndIntelligencePages').then((m) => ({ default: m.VideoDiscoveryPage })),
);

const ApiIntegrationsPage = lazy(() =>
  import('./pages/OperationsPages').then((m) => ({ default: m.ApiIntegrationsPage })),
);
const AssetLibraryPage = lazy(() =>
  import('./pages/OperationsPages').then((m) => ({ default: m.AssetLibraryPage })),
);
const BillingResourcesPage = lazy(() =>
  import('./pages/OperationsPages').then((m) => ({ default: m.BillingResourcesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/OperationsPages').then((m) => ({ default: m.SettingsPage })),
);
const SystemLogsPage = lazy(() =>
  import('./pages/OperationsPages').then((m) => ({ default: m.SystemLogsPage })),
);

const EditorialStudioPage = lazy(() =>
  import('./pages/ProductionStudioPages').then((m) => ({ default: m.EditorialStudioPage })),
);
const QualityAssurancePage = lazy(() =>
  import('./pages/ProductionStudioPages').then((m) => ({ default: m.QualityAssurancePage })),
);
const TranslationStudioPage = lazy(() =>
  import('./pages/ProductionStudioPages').then((m) => ({ default: m.TranslationStudioPage })),
);
const VideoProductionStudioPage = lazy(() =>
  import('./pages/ProductionStudioPages').then((m) => ({ default: m.VideoProductionStudioPage })),
);
const VoiceStudioPage = lazy(() =>
  import('./pages/ProductionStudioPages').then((m) => ({ default: m.VoiceStudioPage })),
);
import {
  NAV_ITEMS,
  type DouyinTrendItem,
  type NavPageId,
  type SystemSnapshotResponse,
} from './types/nexus';

interface ToastItem {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

const NAV_ICONS: Record<NavPageId, typeof Activity> = {
  'command-center': Globe,
  'ai-workforce': Bot,
  'douyin-radar': Radio,
  'video-discovery': Compass,
  'content-intelligence': Sparkles,
  'editorial-studio': ScrollText,
  'translation-studio': Languages,
  'voice-studio': Mic,
  'video-production': Clapperboard,
  'quality-assurance': CheckCircle2,
  'youtube-publishing': Youtube,
  'publishing-calendar': Calendar,
  'analytics-reports': BarChart3,
  'asset-library': FolderOpen,
  'system-logs': Terminal,
  'api-integrations': Plug,
  settings: Settings,
  'billing-resources': CreditCard,
};

const SECTIONS: Array<'Executive' | 'Intelligence' | 'Production' | 'Distribution' | 'Operations'> = [
  'Executive',
  'Intelligence',
  'Production',
  'Distribution',
  'Operations',
];

const SECTION_LABELS: Record<typeof SECTIONS[number], string> = {
  Executive: 'Điều hành',
  Intelligence: 'Thu thập & Phân tích',
  Production: 'Biên tập & Sản xuất',
  Distribution: 'Phân phối & Dữ liệu',
  Operations: 'Vận hành Hệ thống',
};

function NexusShell() {
  const [user, setUser] = useState<User | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [ytTokenPresent, setYtTokenPresent] = useState(false);

  const [activePage, setActivePage] = useState<NavPageId>('command-center');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [snapshot, setSnapshot] = useState<SystemSnapshotResponse | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const [selectedTrend, setSelectedTrend] = useState<DouyinTrendItem | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dismissedExecId, setDismissedExecId] = useState<string | null>(null);
  const [showLiveCursors, setShowLiveCursors] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem('bqi_live_cursors_enabled');
    return saved === null ? true : saved === 'true';
  });
  const lastExecNotifiedRef = useRef<string>('');

  const toggleLiveCursors = useCallback(() => {
    setShowLiveCursors((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('bqi_live_cursors_enabled', String(next));
      }
      return next;
    });
  }, []);

  const notify = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    window.setTimeout(
      () => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      },
      type === 'error' ? 9500 : 5200,
    );
  }, []);

  const refreshSnapshot = useCallback(async () => {
    setLoadingSnapshot(true);
    setSnapshotError(null);
    try {
      const [data] = await Promise.all([nexusApi.getSnapshot(), ensureMediaTicket()]);
      setSnapshot(data);
      setYtTokenPresent(Boolean(getYouTubeAccessToken()));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể tải dữ liệu hệ thống.';
      setSnapshotError(msg);
    } finally {
      setLoadingSnapshot(false);
    }
  }, []);

  useEffect(() => {
    const initErr = getFirebaseInitError();
    if (initErr) {
      setAuthNotice(`Cảnh báo khởi tạo xác thực: ${initErr}`);
    }
    let resolved = false;
    const safetyTimer = window.setTimeout(() => {
      if (!resolved) {
        setIsCheckingAuth(false);
      }
    }, 5000);
    const unsubAuth = subscribeAuth((nextUser, ytToken) => {
      resolved = true;
      window.clearTimeout(safetyTimer);
      setUser(nextUser);
      if (!nextUser) {
        clearMediaTicket();
      }
      setYtTokenPresent(Boolean(ytToken || getYouTubeAccessToken()));
      setIsCheckingAuth(false);
    });
    const unsubYt = subscribeYouTubeToken((tok) => {
      setYtTokenPresent(Boolean(tok));
    });
    return () => {
      window.clearTimeout(safetyTimer);
      unsubAuth();
      unsubYt();
    };
  }, []);

  const isExecutionRunning =
    snapshot?.liveExecution?.status === 'running' ||
    (snapshot?.jobs.some((j) => j.status === 'running') ?? false);

  useEffect(() => {
    if (!user) {
      setSnapshot(null);
      return;
    }
    void refreshSnapshot();
  }, [user, refreshSnapshot]);

  useEffect(() => {
    if (!user) return;
    const intervalMs = isExecutionRunning ? 1000 : 12000;
    const timer = window.setInterval(() => {
      void refreshSnapshot();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [user, isExecutionRunning, refreshSnapshot]);

  useEffect(() => {
    const le = snapshot?.liveExecution;
    if (!le || le.status === 'idle') return;
    const key = `${le.executionId}:${le.status}:${le.currentStepIndex}:${le.currentAction}`;
    if (lastExecNotifiedRef.current === key) return;
    lastExecNotifiedRef.current = key;

    if (le.status === 'running') {
      notify(`Đang xử lý [${le.currentLocation}]: ${le.currentAction} (${le.progressPct}%)`, 'info');
    } else if (le.status === 'completed') {
      notify(le.currentAction, 'success');
    } else if (le.status === 'error') {
      notify(le.currentAction, 'error');
    }
  }, [snapshot?.liveExecution, notify]);

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    try {
      const { accessToken } = await signInWithGoogleAndYouTube();
      setYtTokenPresent(Boolean(accessToken));
      if (!accessToken) {
        setAuthNotice('Đã đăng nhập Firebase, nhưng quyền YouTube OAuth chưa được cấp trong popup.');
      }
    } catch (err) {
      setAuthNotice(err instanceof Error ? err.message : 'Đăng nhập Google thất bại.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleRefreshYouTubeToken = async () => {
    try {
      const token = await refreshYouTubeOAuthToken();
      setYtTokenPresent(Boolean(token));
      notify(
        token ? 'Đã làm mới phiên YouTube OAuth thành công.' : 'Không nhận được YouTube access token.',
        token ? 'success' : 'error',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Làm mới YouTube OAuth thất bại.', 'error');
    }
  };

  const handleNavigate = (page: NavPageId) => {
    setActivePage(page);
    setMobileMenuOpen(false);
  };

  const handleSelectTrendForStudio = (trend: DouyinTrendItem) => {
    setSelectedTrend(trend);
    setActivePage('editorial-studio');
    setMobileMenuOpen(false);
    notify(`Đã chuyển xu hướng "${trend.title}" sang Phòng Biên tập.`, 'info');
  };

  if (isCheckingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050811] text-slate-300">
        <div className="flex items-center gap-3 font-mono text-xs">
          <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
          Đang khởi tạo BQI NEXUS MEDIA OS...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <SignedOutGate
        onSignIn={() => void handleSignIn()}
        isSigningIn={isSigningIn}
        notice={authNotice}
      />
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === activePage) || NAV_ITEMS[0];
  const runningJobs = snapshot?.jobs.filter((j) => j.status === 'running').length || 0;
  const liveExec = snapshot?.liveExecution;
  const showLiveBanner =
    Boolean(liveExec) &&
    liveExec?.status !== 'idle' &&
    (liveExec?.status === 'running' || dismissedExecId !== liveExec?.executionId);

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col">
      <div className="border-b border-white/10 px-5 py-4">
        <div className="font-display text-base font-bold tracking-tight text-white">
          BQI NEXUS MEDIA
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-cyan-400">
          Hệ Thống Truyền Thông AI Tự Hành
        </div>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Điều hướng chính">
        {SECTIONS.map((section) => {
          const items = NAV_ITEMS.filter((i) => i.section === section);
          return (
            <div key={section}>
              <div className="px-2.5 pb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {SECTION_LABELS[section]}
              </div>
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = NAV_ICONS[item.id];
                  const active = activePage === item.id;
                  const agentTargetMap: Partial<Record<NavPageId, string>> = {
                    'douyin-radar': 'research',
                    'content-intelligence': 'compliance',
                    'editorial-studio': 'editorial',
                    'voice-studio': 'translation_voice',
                    'video-production': 'production',
                    'quality-assurance': 'qa',
                    'youtube-publishing': 'publishing',
                  };
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-agent-target={agentTargetMap[item.id]}
                      onClick={() => handleNavigate(item.id)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                        active
                          ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-400/30'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-cyan-400' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3 text-xs">
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
          <div className="truncate font-medium text-white">{user.displayName || user.email}</div>
          <div className="truncate font-mono text-[11px] text-slate-400">{user.email}</div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void handleRefreshYouTubeToken()}
              className={`font-mono text-[11px] hover:underline ${
                ytTokenPresent ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {ytTokenPresent ? 'YouTube Sẵn sàng' : 'Kết nối YouTube'}
            </button>
            <button
              type="button"
              onClick={() => void logoutNexus()}
              className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-400"
              title="Đăng xuất"
            >
              <LogOut className="h-3.5 w-3.5" />
              Thoát
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const renderActiveWorkspace = () => {
    if (!snapshot) {
      return (
        <div className="nexus-surface flex min-h-[360px] flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center">
          {snapshotError ? (
            <>
              <p className="text-sm text-rose-300">{snapshotError}</p>
              <button
                type="button"
                onClick={() => void refreshSnapshot()}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                Thử tải lại dữ liệu
              </button>
            </>
          ) : (
            <>
              <RefreshCw className="h-6 w-6 animate-spin text-cyan-400" />
              <p className="font-mono text-xs text-slate-400">
                Đang đồng bộ trạng thái 9 phòng ban AI &amp; dây chuyền sản xuất...
              </p>
            </>
          )}
        </div>
      );
    }

    const sharedProps = {
      snapshot,
      onRefresh: refreshSnapshot,
      onNavigate: handleNavigate,
      onNotify: notify,
      onSelectTrendForStudio: handleSelectTrendForStudio,
      onSelectProject: setSelectedProjectId,
    };

    switch (activePage) {
      case 'command-center':
        return <ExecutiveCommandCenterPage {...sharedProps} />;
      case 'ai-workforce':
        return <AIWorkforcePage {...sharedProps} />;
      case 'douyin-radar':
        return <DouyinTrendRadarPage {...sharedProps} />;
      case 'video-discovery':
        return <VideoDiscoveryPage {...sharedProps} />;
      case 'content-intelligence':
        return <ContentIntelligencePage {...sharedProps} />;
      case 'editorial-studio':
        return (
          <EditorialStudioPage
            snapshot={snapshot}
            selectedTrend={selectedTrend}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'translation-studio':
        return (
          <TranslationStudioPage
            snapshot={snapshot}
            selectedTrend={selectedTrend}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'voice-studio':
        return (
          <VoiceStudioPage
            snapshot={snapshot}
            selectedTrend={selectedTrend}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'video-production':
        return (
          <VideoProductionStudioPage
            snapshot={snapshot}
            selectedTrend={selectedTrend}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'quality-assurance':
        return (
          <QualityAssurancePage
            snapshot={snapshot}
            selectedTrend={selectedTrend}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'youtube-publishing':
        return (
          <YouTubePublishingPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
            onSelectProject={setSelectedProjectId}
          />
        );
      case 'publishing-calendar':
        return (
          <PublishingCalendarPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'analytics-reports':
        return (
          <AnalyticsReportsPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'asset-library':
        return (
          <AssetLibraryPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'system-logs':
        return (
          <SystemLogsPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'api-integrations':
        return (
          <ApiIntegrationsPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'settings':
        return (
          <SettingsPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      case 'billing-resources':
        return (
          <BillingResourcesPage
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNavigate={handleNavigate}
            onNotify={notify}
          />
        );
      default:
        return <ExecutiveCommandCenterPage {...sharedProps} />;
    }
  };

  return (
    <div className="flex min-h-screen bg-[#050811] text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-white/10 bg-[#070b17] lg:block">
        <div className="sticky top-0 h-screen">{renderSidebarContent()}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/80"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 h-full w-72 border-r border-white/10 bg-[#070b17]">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1.5 text-slate-400 hover:text-white"
              aria-label="Đóng menu"
            >
              <X className="h-5 w-5" />
            </button>
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-white/10 bg-[#050811]/95 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-800 p-2 text-slate-300 hover:border-cyan-400/50 lg:hidden"
              aria-label="Mở menu điều hướng"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="font-mono text-[11px] text-cyan-400">
                {SECTION_LABELS[currentNav.section]} · Trạm điều hành
              </div>
              <div className="truncate text-sm font-semibold text-white">{currentNav.label}</div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {!ytTokenPresent && (
              <button
                type="button"
                onClick={() => void handleRefreshYouTubeToken()}
                className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25 whitespace-nowrap"
              >
                <Youtube className="h-3.5 w-3.5" />
                <span>Kết nối YouTube</span>
              </button>
            )}
            <div className="hidden font-mono text-xs text-slate-400 sm:block tabular-nums">
              {liveExec?.status === 'running' || runningJobs > 0 ? (
                <span className="text-cyan-300">
                  Đang xử lý ({liveExec?.progressPct ?? 0}%)
                </span>
              ) : (
                <span>Dây chuyền sẵn sàng</span>
              )}{' '}
              · {snapshot?.projects.length ?? 0} dự án
            </div>

            <button
              type="button"
              onClick={toggleLiveCursors}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition ${
                showLiveCursors
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-400/40'
              }`}
              title="Bật/tắt các con trỏ chuột AI di chuyển theo từng bước xử lý"
            >
              <MousePointer2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Con trỏ AI</span>
            </button>

            <button
              type="button"
              onClick={() => void refreshSnapshot()}
              disabled={loadingSnapshot}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400/50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingSnapshot ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Đồng bộ</span>
            </button>
          </div>
        </header>

        {/* Live Execution Process Bar */}
        {showLiveBanner && liveExec && (
          <div
            className={`border-b px-4 py-2.5 sm:px-6 ${
              liveExec.status === 'error'
                ? 'border-rose-500/30 bg-rose-950/60 text-rose-100'
                : liveExec.status === 'completed'
                  ? 'border-emerald-500/30 bg-emerald-950/50 text-emerald-100'
                  : 'border-cyan-500/30 bg-[#081326] text-slate-100'
            }`}
          >
            <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {liveExec.status === 'running' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-cyan-400" />
                ) : liveExec.status === 'completed' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <Activity className="h-4 w-4 shrink-0 text-rose-400" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-cyan-300">
                      <MapPin className="h-3.5 w-3.5" />
                      Vị trí xử lý: {liveExec.currentLocation}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      Bước {Math.min(liveExec.totalSteps, liveExec.currentStepIndex + 1)}/{liveExec.totalSteps} · {liveExec.progressPct}%
                    </span>
                    {liveExec.projectTitle && (
                      <span className="truncate font-mono text-[11px] text-indigo-300">
                        Dự án: {liveExec.projectTitle}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-slate-200">
                    <span className="font-semibold text-white">Đang làm gì:</span> {liveExec.currentAction}
                  </p>
                  <div className="h-1.5 w-full max-w-xl overflow-hidden rounded-full bg-black/50">
                    <div
                      className={`h-full transition-all duration-300 ${
                        liveExec.status === 'error'
                          ? 'bg-rose-500'
                          : liveExec.status === 'completed'
                            ? 'bg-emerald-400'
                            : 'bg-cyan-400'
                      }`}
                      style={{ width: `${liveExec.progressPct}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {liveExec.status === 'completed' && (liveExec.projectId || snapshot?.projects[0]?.id) && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = liveExec.projectId || snapshot?.projects[0]?.id;
                      if (targetId) {
                        setSelectedProjectId(targetId);
                      }
                      handleNavigate('video-production');
                    }}
                    className="rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-300 whitespace-nowrap"
                  >
                    Xem video ngay
                  </button>
                )}
                {liveExec.status === 'error' && activePage !== 'video-discovery' && (
                  <button
                    type="button"
                    onClick={() => handleNavigate('video-discovery')}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap"
                  >
                    Nạp URL / Tải MP4
                  </button>
                )}
                {activePage !== 'command-center' && (
                  <button
                    type="button"
                    onClick={() => handleNavigate('command-center')}
                    className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                  >
                    Xem không gian 3D
                  </button>
                )}
                {liveExec.status !== 'running' && (
                  <button
                    type="button"
                    onClick={() => setDismissedExecId(liveExec.executionId)}
                    className="rounded-lg p-1 text-slate-400 hover:text-white"
                    aria-label="Ẩn thanh tiến trình"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6">
          <Suspense
            fallback={
              <div className="nexus-surface flex min-h-[320px] items-center justify-center gap-3 rounded-2xl p-8 font-mono text-xs text-slate-400">
                <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                <span>Đang tải khu vực làm việc...</span>
              </div>
            }
          >
            {renderActiveWorkspace()}
          </Suspense>
        </main>
      </div>

      {/* Multi-Cursor Live Agent Observation Overlay */}
      <LiveAgentCursors
        snapshot={snapshot}
        enabled={showLiveCursors}
        onToggle={toggleLiveCursors}
      />

      {/* Global AI Voice & Text Copilot (Background Watchdog 24/7) */}
      <VoiceAssistantDock
        activeProjectId={selectedProjectId || snapshot?.projects[0]?.id || null}
        supervisor={snapshot?.assistantSupervisor}
        onRefresh={refreshSnapshot}
        onNavigate={handleNavigate}
        onNotify={notify}
      />

      {/* Non-blocking Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-20 right-4 z-50 flex max-w-sm flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`flex items-start justify-between gap-2 rounded-xl border px-4 py-3 text-xs shadow-xl ${
                t.type === 'error'
                  ? 'border-rose-500/40 bg-rose-950/95 text-rose-100'
                  : t.type === 'success'
                    ? 'border-emerald-500/40 bg-emerald-950/95 text-emerald-100'
                    : 'border-cyan-500/40 bg-slate-900/95 text-slate-100'
              }`}
            >
              <span>{t.message}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="shrink-0 text-current/70 hover:text-current"
                aria-label="Đóng thông báo"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <NexusShell />
    </ErrorBoundary>
  );
}
