import { clearYouTubeAccessToken, getFirebaseIdToken, getYouTubeAccessToken } from './firebase';
import type {
  AssistantSupervisorState,
  BqiStorageTreeResponse,
  DouyinTrendItem,
  ExperimentRecord,
  LiveExecutionState,
  OptimizationCycleRecord,
  PipelineJobItem,
  ProductionProjectItem,
  PublishScheduleItem,
  SelfHealingCheck,
  SystemAuditReport,
  SystemSnapshotResponse,
  VoiceAssistantActionResult,
  VoiceDictionaryEntry,
  VoiceProfileId,
  WorkspaceSettingsData,
  YouTubeChannelSummary,
} from '../types/nexus';

export interface YouTubeDiagnosticInfo {
  ok: boolean;
  code:
    | 'CONNECTED'
    | 'TOKEN_MISSING'
    | 'YOUTUBE_TOKEN_EXPIRED'
    | 'YOUTUBE_API_DISABLED'
    | 'YOUTUBE_PERMISSION_DENIED'
    | 'YOUTUBE_QUOTA_EXCEEDED'
    | 'NO_CHANNEL'
    | 'NETWORK_ERROR';
  message: string;
  nextAction: string;
  activationUrl: string;
  analyticsActivationUrl: string;
  projectRef: string;
  grantedScopes: string[];
  missingScopes: string[];
  channelTitle?: string;
  channelId?: string;
  subscriberCount?: string;
  playlistCount?: number;
  checkedAt: string;
}

async function buildHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const idToken = await getFirebaseIdToken();
  const ytToken = getYouTubeAccessToken();
  const headers: Record<string, string> = {
    ...(extra || {}),
  };
  if (idToken) {
    headers['X-Firebase-Id-Token'] = idToken;
  }
  if (ytToken) {
    headers['X-YouTube-Access-Token'] = ytToken;
  }
  return headers;
}

async function apiRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const isFormData = init.body instanceof FormData;
  const headers = await buildHeaders(
    isFormData ? undefined : { 'Content-Type': 'application/json' },
  );

  const res = await fetch(url, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text };
  }

  if (!res.ok) {
    const errMsg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
    // Only clear token on true 401 expiration; never wipe OAuth token on 403 YOUTUBE_API_DISABLED
    if (res.status === 401 && /YOUTUBE_TOKEN_EXPIRED|token expired|unauthorized/i.test(errMsg)) {
      clearYouTubeAccessToken();
    }
    throw new Error(errMsg);
  }

  return parsed as T;
}

let cachedMediaTicket: string | null = null;
let cachedMediaTicketExp = 0;

export function clearMediaTicket(): void {
  cachedMediaTicket = null;
  cachedMediaTicketExp = 0;
}

export async function ensureMediaTicket(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedMediaTicket && cachedMediaTicketExp > Date.now() + 60_000) {
    return cachedMediaTicket;
  }
  try {
    const res = await apiRequest<{ ticket: string; expiresAt: number }>('/api/media-ticket');
    cachedMediaTicket = res.ticket;
    cachedMediaTicketExp = res.expiresAt;
    return cachedMediaTicket;
  } catch {
    return forceRefresh ? null : cachedMediaTicket;
  }
}

export function withMediaTicket(url?: string | null): string | undefined {
  if (!url) return undefined;
  const needsTicket = url.startsWith('/api/media/') || url.startsWith('/api/download/');
  if (!needsTicket || !cachedMediaTicket) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}mt=${encodeURIComponent(cachedMediaTicket)}`;
}

export const nexusApi = {
  getSnapshot: () => apiRequest<SystemSnapshotResponse>('/api/snapshot'),

  scanDouyinTrends: (includeSampleBenchmark = true) =>
    apiRequest<{
      trends: DouyinTrendItem[];
      sourceMode: string;
      notice: string;
    }>('/api/trends/scan', {
      method: 'POST',
      body: JSON.stringify({ includeSampleBenchmark }),
    }),

  adjustTrendCeoPriority: (trendId: string, delta: number, ceoNote: string) =>
    apiRequest<DouyinTrendItem>(`/api/trends/${encodeURIComponent(trendId)}/ceo-priority`, {
      method: 'POST',
      body: JSON.stringify({ delta, ceoNote }),
    }),

  ingestManualTrend: (payload: {
    title: string;
    creator: string;
    category: string;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    sourceUrl: string;
    chineseTranscriptHint: string;
    durationSec: number;
  }) =>
    apiRequest<DouyinTrendItem>('/api/trends/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getExecutionStatus: () => apiRequest<LiveExecutionState>('/api/execution/status'),

  importDouyinUrl: (payload: {
    url: string;
    directStreamUrl?: string;
    existingTrendId?: string;
    title?: string;
    creator?: string;
    category?: string;
    chineseTranscriptHint?: string;
  }) =>
    apiRequest<{
      trend: DouyinTrendItem;
      downloadedVideo: boolean;
      notice: string;
    }>('/api/trends/import-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runOneClickAutonomous: (payload: {
    trendId?: string;
    projectId?: string;
    title?: string;
    sourceTranscriptZh?: string;
    sourceAssetUrl?: string;
    publishImmediately?: boolean;
    async?: boolean;
  } = {}) =>
    apiRequest<{
      accepted?: boolean;
      execution?: LiveExecutionState;
      project?: ProductionProjectItem;
      schedules?: PublishScheduleItem[];
      youtubeAutoPublished?: number;
      youtubePublishErrors?: string[];
      summaryMessage?: string;
    }>('/api/autonomous/run-all', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  searchDouyinTrends: (topic: string, count = 5) =>
    apiRequest<{
      topic: string;
      trends: DouyinTrendItem[];
      downloadedCount: number;
      blockedCount: number;
      notice: string;
    }>('/api/trends/search', {
      method: 'POST',
      body: JSON.stringify({ topic, count }),
    }),

  fetchLongBatchAndAudit: (payload: {
    topics?: string[];
    targetCount?: number;
    minDurationSec?: number;
    maxAgeDays?: number;
    autoDownloadTopCount?: number;
  } = {}) =>
    apiRequest<{
      trends: DouyinTrendItem[];
      batchTrends: DouyinTrendItem[];
      audit: import('../types/nexus').ViralWinnerAuditResult;
      downloadedCount: number;
      notice: string;
    }>('/api/trends/batch-long-discover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runViralWinnerAudit: (payload: {
    trendIds?: string[];
    minDurationSec?: number;
    maxAgeDays?: number;
    topicsRequested?: string[];
  } = {}) =>
    apiRequest<import('../types/nexus').ViralWinnerAuditResult>('/api/trends/viral-audit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  publishViralWinner: (payload: {
    trendId?: string;
    publishImmediately?: boolean;
    async?: boolean;
  } = {}) =>
    apiRequest<{
      accepted?: boolean;
      execution?: LiveExecutionState;
      winnerTrendId?: string;
      project?: ProductionProjectItem;
      summaryMessage?: string;
    }>('/api/trends/publish-winner', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetAllVideos: (clearUsedLedger = true) =>
    apiRequest<{
      ok: boolean;
      clearedProjects: number;
      clearedTrends: number;
      clearedSchedules: number;
      clearedJobs: number;
      clearedAssets: number;
      deletedFiles: number;
      usedLedgerCleared: boolean;
      resetAt: string;
    }>('/api/system/reset-videos', {
      method: 'POST',
      body: JSON.stringify({ clearUsedLedger }),
    }),

  uploadMediaAsset: (
    file: File,
    metadata?: { trendId?: string; douyinUrl?: string; title?: string; creator?: string; category?: string },
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (metadata?.trendId) form.append('trendId', metadata.trendId);
    if (metadata?.douyinUrl) form.append('douyinUrl', metadata.douyinUrl);
    if (metadata?.title) form.append('title', metadata.title);
    if (metadata?.creator) form.append('creator', metadata.creator);
    if (metadata?.category) form.append('category', metadata.category);
    return apiRequest<{
      asset: { id: string; name: string; url: string; durationSec?: number; sizeBytes?: number };
      trend?: DouyinTrendItem;
      bqiRelativePath?: string;
    }>('/api/assets/upload', {
      method: 'POST',
      body: form,
    });
  },

  getStorageTree: () => apiRequest<BqiStorageTreeResponse>('/api/storage/tree'),

  openServerStorageFolder: (relativePath?: string) =>
    apiRequest<{
      supported: boolean;
      environmentMode: 'cloud_server' | 'localhost';
      serverPath: string;
      reason: string;
    }>('/api/storage/open-folder', {
      method: 'POST',
      body: JSON.stringify({ relativePath }),
    }),

  createProject: (payload: {
    trendId?: string;
    rightId?: string;
    title: string;
    sourceTranscriptZh: string;
    voiceProfile: string;
    voiceSpeed: number;
    longDurationMode?: 'adaptive_ai' | 'manual_override';
    voiceSelectionMode?: 'adaptive_ai' | 'manual_override';
    seriesKey?: string;
    sourceAssetUrl?: string;
    longDurationSec?: number;
    shortDurationSec?: number;
  }) =>
    apiRequest<ProductionProjectItem>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  retryJob: (jobId: string) =>
    apiRequest<PipelineJobItem>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  runProjectPipeline: (projectId: string, autoScheduleYouTube = true, runAsync = false) =>
    apiRequest<ProductionProjectItem | { accepted: boolean; execution: LiveExecutionState }>(
      `/api/projects/${encodeURIComponent(projectId)}/run`,
      {
        method: 'POST',
        body: JSON.stringify({ autoScheduleYouTube, async: runAsync }),
      },
    ),

  regenerateScript: (projectId: string, payload: { feedbackNote?: string; sourceTranscriptZh?: string }) =>
    apiRequest<ProductionProjectItem>(`/api/projects/${encodeURIComponent(projectId)}/script`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  redoProjectVoice: (
    projectId: string,
    payload: { feedback: string; voiceProfile?: VoiceProfileId; async?: boolean },
  ) =>
    apiRequest<ProductionProjectItem | { accepted: boolean; execution: LiveExecutionState }>(
      `/api/projects/${encodeURIComponent(projectId)}/redo-voice`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  transcribeAssistantAudio: (audioBlob: Blob, filename = 'voice_command.webm') => {
    const form = new FormData();
    form.append('audio', audioBlob, filename);
    return apiRequest<{ transcript: string }>('/api/assistant/transcribe', {
      method: 'POST',
      body: form,
    });
  },

  sendAssistantCommand: (payload: {
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    activeProjectId?: string;
    speakReply?: boolean;
  }) =>
    apiRequest<{
      replyText: string;
      audioUrl?: string;
      actionResult: VoiceAssistantActionResult;
    }>('/api/assistant/command', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  synthesizeVoicePreview: (payload: { text: string; voiceProfile: string; emotionNote?: string }) =>
    apiRequest<{ publicUrl: string; byteLength: number; providerUsed?: string }>('/api/voice/synthesize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addPronunciationEntry: (payload: { zhTerm: string; viPronunciation: string; notes?: string }) =>
    apiRequest<VoiceDictionaryEntry>('/api/voice/dictionary', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deletePronunciationEntry: (id: string) =>
    apiRequest<{ removed: boolean }>(`/api/voice/dictionary/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  createScheduleSlots: (projectId: string) =>
    apiRequest<PublishScheduleItem[]>(`/api/projects/${encodeURIComponent(projectId)}/schedule`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  diagnoseYouTube: () => apiRequest<YouTubeDiagnosticInfo>('/api/youtube/diagnose'),

  getYouTubeChannel: () => apiRequest<YouTubeChannelSummary | null>('/api/youtube/channel'),

  getDailyTopSelection: () =>
    apiRequest<import('../types/nexus').DailyTopSelectionSummary>('/api/youtube/daily-top'),

  publishDailyTop: (payload: { topN?: number; force?: boolean } = {}) =>
    apiRequest<{
      summary: import('../types/nexus').DailyTopSelectionSummary;
      newlyPublishedCount: number;
      scheduledCount: number;
      errors: string[];
      message: string;
    }>('/api/youtube/publish-daily-top', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  publishSchedule: (
    scheduleId: string,
    payload: {
      publishImmediately: boolean;
      playlistId?: string;
      scheduledAtIso?: string;
      title?: string;
      description?: string;
    },
  ) =>
    apiRequest<PublishScheduleItem>(`/api/schedules/${encodeURIComponent(scheduleId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncReportMetrics: (reportId: string) =>
    apiRequest<Record<string, unknown>>(`/api/reports/${encodeURIComponent(reportId)}/sync`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  createExperiment: (payload: {
    name: string;
    hypothesis: string;
    changedVariables: string[];
    variantVoiceProfile: VoiceProfileId;
    variantVoiceSpeed: number;
    variantHookStyle: string;
    variantPacingStyle: string;
  }) =>
    apiRequest<ExperimentRecord>('/api/experiments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resolveExperiment: (id: string, action: 'promote_winner' | 'rollback') =>
    apiRequest<ExperimentRecord>(`/api/experiments/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  updateSettings: (settings: Partial<WorkspaceSettingsData>) =>
    apiRequest<WorkspaceSettingsData>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  runSelfHeal: () =>
    apiRequest<SelfHealingCheck[]>('/api/system/self-heal', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  runAssistantSelfHeal: () =>
    apiRequest<{
      supervisor: AssistantSupervisorState;
      checks: SelfHealingCheck[];
      repairs: string[];
      youtubeDiag: YouTubeDiagnosticInfo;
    }>('/api/assistant/self-heal', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  runSystemAudit: () =>
    apiRequest<SystemAuditReport>('/api/system/audit', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  runSelfOptimization: () =>
    apiRequest<OptimizationCycleRecord>('/api/system/optimize', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
};

export type { PipelineJobItem };

