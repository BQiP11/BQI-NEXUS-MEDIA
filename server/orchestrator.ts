import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  AssistantSupervisorEvent,
  AssistantSupervisorState,
  AutopilotRecommendation,
  DailyExecutiveReport,
  DailyTopSelectionSummary,
  DailyTopVideoCandidate,
  DepartmentId,
  DouyinTrendItem,
  ErrorCategory,
  LiveExecutionState,
  LiveExecutionStep,
  PipelineJobItem,
  PipelineStage,
  ProductionProjectItem,
  PublishScheduleItem,
  SelfHealingCheck,
  VoiceProfileId,
} from '../src/types/nexus.ts';
import {
  clearUsedDouyinIds,
  downloadAndIngestDouyinUrl,
  extractSeriesEpisodeInfo,
  fetchLongMultiTopicBatchAndAudit,
  loadUsedDouyinIds,
  markDouyinIdUsed,
  purgeLegacyFakeDouyinFiles,
  resolveTrendSourceFilePath,
  runDouyinRadarScan,
  searchDouyinVideosByTopic,
  upsertSeriesWatchlistFromTrend,
  validateVideoFileWithFFprobe,
} from './douyinAdapter.ts';
import {
  mixVietnameseVoiceWithBackgroundBed,
  separateVocalsAndBackground,
} from './audioSeparator.ts';
import {
  analyzeAdaptiveProductionPlanWithGemini,
  buildSceneEditingPlanWithGemini,
  buildVietnameseDualScriptsWithGemini,
  cleanExtractedTranscriptLines,
  extractExactVideoDialogueWithGemini,
  generatePerformanceInsightWithGemini,
  isAllInaudibleOrNoSpeech,
  isNoSpeechTranscript,
  refineVoiceoverScriptWithGemini,
  stripInaudibleMarkersForTTS,
  verifyTranslationAgainstSourceAudioWithGemini,
  verifyVideoCandidateContentWithGemini,
} from './geminiService.ts';
import {
  createSilentWavTrack,
  synthesizeTimestampedDialogueTrack,
  synthesizeWithProviderFailover,
} from './voiceProviderAdapter.ts';
import {
  getResourceManagerSnapshot,
  pauseNonEssentialJobsOnExhaustion,
  resumeDueRetryingJobs,
  resumePausedJobsIfQuotaRecovered,
} from './resourceManager.ts';
import {
  AUDIO_DIR,
  BQI_FOLDERS,
  DATA_ROOT,
  mirrorToOutputDir,
  nexusStorage,
  OUTPUT_DIR,
  RENDERS_DIR,
  resolveContentGroup,
  SUBS_DIR,
  syncFileToBqiFolder,
  syncFileToBqiFolderIfNeeded,
  syncGroupedVideoToBqiFolder,
  THUMBS_DIR,
  UPLOADS_DIR,
  writeJsonToBqiFolder,
} from './storage.ts';
import {
  getMediaDurationSec,
  probeVideoFileDetailed,
  purgeOriginalAudioTrack,
  renderIndependentDualVideos,
  runQualityAssuranceAudit,
  syncSrtFileToDuration,
  verifyPlayableOutputMp4,
  writeSrtFile,
} from './videoEngine.ts';
import { fetchYouTubeVideoMetrics, hasAvailableQuota, uploadVideoToYouTube } from './youtubeService.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: readonly string[],
  opts?: { timeout?: number; maxBuffer?: number },
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
    ...(opts || {}),
  });

let workerBusy = false;
let selfHealBusy = false;
let lastAutoDouyinReplenishMs = 0;
let lastAutoProductionCycleMs = 0;
let lastAutoDiscoveryEmptyMs = 0;
let lastDailyTopPublishCheckMs = 0;
let latestSessionYouTubeToken: string | null = null;
// Zero rest between completed videos (only brief 2-minute backoff on discovery/network errors)
const AUTO_PRODUCTION_COOLDOWN_MS = 0;
const AUTO_EMPTY_DISCOVERY_COOLDOWN_MS = 2 * 60_000;
const AUTO_REPLENISH_COOLDOWN_MS = 5 * 60_000;
const MAX_AUTO_BG_RETRIES = 2;
const bgAutoRetryCounts = new Map<string, number>();
const activeProjectRuns = new Set<string>();

export function captureLastYouTubeToken(token?: string): void {
  if (token && token.trim().length > 10) {
    latestSessionYouTubeToken = token.trim();
  }
}

function getLocalDateParts(timeZone: string, date = new Date()): {
  dateLocal: string;
  hour: number;
  minute: number;
  timeStr: string;
} {
  let tz = timeZone || 'Asia/Ho_Chi_Minh';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(date);
  } catch {
    tz = 'Asia/Ho_Chi_Minh';
  }
  const dateLocal = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(timeParts.find((p) => p.type === 'hour')?.value || '0');
  const minute = Number(timeParts.find((p) => p.type === 'minute')?.value || '0');
  const second = timeParts.find((p) => p.type === 'second')?.value || '00';
  return {
    dateLocal,
    hour: hour === 24 ? 0 : hour,
    minute,
    timeStr: `${String(hour === 24 ? 0 : hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${second}`,
  };
}

const BQI_AUTO_TOPICS = [
  'phim trung quốc hiện đại',
  'phim ngắn',
  'tình cảm',
  'hài hước',
  'hoạt hình',
  'giải trí',
];

function countFreshlyProducedLongProjectsToday(): number {
  const state = nexusStorage.getState();
  const tz = state.settings.timezone || 'Asia/Ho_Chi_Minh';
  const todayLocal = getLocalDateParts(tz).dateLocal;
  return state.projects.filter(
    (p) =>
      (p.status === 'ready_to_publish' || p.status === 'published' || p.status === 'scheduled') &&
      Boolean(p.trendId) &&
      Boolean(p.sourceVideoPath) &&
      (p.longDurationSec || 0) >= 120 &&
      getLocalDateParts(tz, new Date(p.createdAt || Date.now())).dateLocal === todayLocal,
  ).length;
}

const assistantSupervisorState: AssistantSupervisorState = {
  active: true,
  mode: 'background_autonomous',
  heartbeatAt: new Date().toISOString(),
  cycleCount: 0,
  autoHealedTotal: 0,
  activeIssuesCount: 0,
  currentWatchSummary: 'Trợ lý Nền 24/7 đang theo dõi hệ thống, kho Douyin MP4 & kết nối YouTube API.',
  events: [
    {
      id: `sup_boot_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'watch',
      severity: 'info',
      message: 'Trợ lý Điều phối Nền BQI.P11 đã kích hoạt chế độ tự động giám sát & khắc phục lỗi 24/7.',
    },
  ],
};

export function recordAssistantSupervisorEvent(
  event: Omit<AssistantSupervisorEvent, 'id' | 'timestamp'>,
): void {
  const entry: AssistantSupervisorEvent = {
    id: `sup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...event,
  };
  assistantSupervisorState.events = [entry, ...assistantSupervisorState.events].slice(0, 30);
}

export function updateSupervisorYouTubeStatus(
  status: AssistantSupervisorState['lastYouTubeStatus'],
): void {
  if (!status) return;
  const prevCode = assistantSupervisorState.lastYouTubeStatus?.code;
  assistantSupervisorState.lastYouTubeStatus = status;
  if (prevCode !== status.code) {
    recordAssistantSupervisorEvent({
      type: 'youtube_diag',
      severity: status.ok ? 'success' : status.code === 'YOUTUBE_API_DISABLED' ? 'error' : 'warning',
      message: status.message,
      actionTaken: status.ok
        ? `Đã xác minh kênh YouTube "${status.channelTitle || 'OK'}".`
        : status.activationUrl
          ? 'Đã tạo liên kết kích hoạt YouTube Data API v3 trực tiếp trên Google Cloud.'
          : 'Chờ kết nối YouTube OAuth.',
    });
  }
}

export function getAssistantSupervisorState(): AssistantSupervisorState {
  return {
    ...assistantSupervisorState,
    lastYouTubeStatus: assistantSupervisorState.lastYouTubeStatus
      ? { ...assistantSupervisorState.lastYouTubeStatus }
      : undefined,
    events: assistantSupervisorState.events.map((e) => ({ ...e })),
  };
}

const CANONICAL_STATIONS: Array<{
  department: DepartmentId;
  locationName: string;
  stageLabel: string;
}> = [
  { department: 'research', locationName: 'Trạm Radar Douyin (Phòng Nghiên cứu)', stageLabel: 'Thu thập & chấm điểm Douyin 7 ngày' },
  { department: 'compliance', locationName: 'Buồng Xóa Âm Thanh Gốc (-an)', stageLabel: 'Tách & xóa 100% âm thanh gốc + nhận dạng thoại' },
  { department: 'editorial', locationName: 'Phòng Biên Tập & Phân Cảnh AI', stageLabel: 'Phân tích Adaptive AI & viết kịch bản Long/Shorts' },
  { department: 'translation_voice', locationName: 'Phòng Thu Âm TTS Tiếng Việt', stageLabel: 'Tổng hợp giọng thuyết minh tiếng Việt WAV' },
  { department: 'production', locationName: 'Xưởng Render FFmpeg 16:9 & 9:16', stageLabel: 'Dựng song song Video Dài 1080p & Shorts 9:16' },
  { department: 'qa', locationName: 'Phòng Kiểm Định FFprobe 5 Tầng', stageLabel: 'Kiểm định hình ảnh, âm lượng & đồng bộ phụ đề' },
  { department: 'publishing', locationName: 'Trạm Xuất Bản YouTube Data API', stageLabel: 'Xếp lịch & đẩy video lên kênh YouTube' },
  { department: 'analytics', locationName: 'Trung Tâm Đồng Bộ & Tự Tối Ưu', stageLabel: 'Cập nhật báo cáo điều hành & tự kiểm tra' },
];

function createDefaultSteps(): LiveExecutionStep[] {
  return CANONICAL_STATIONS.map((s, idx) => ({
    index: idx,
    department: s.department,
    locationName: s.locationName,
    stageLabel: s.stageLabel,
    status: 'pending',
    detail: 'Đang chờ đến lượt xử lý',
  }));
}

let liveExecution: LiveExecutionState = {
  executionId: 'exec_idle',
  status: 'idle',
  mode: 'one_click_autopilot',
  currentDepartment: 'executive',
  currentLocation: 'Trung Tâm Điều Hành CEO',
  currentAction: 'Hệ thống đang sẵn sàng — bấm 1-Click để khởi chạy toàn bộ dây chuyền.',
  progressPct: 0,
  currentStepIndex: 0,
  totalSteps: CANONICAL_STATIONS.length,
  updatedAt: new Date().toISOString(),
  steps: createDefaultSteps(),
};

export function getLiveExecutionState(): LiveExecutionState {
  return {
    ...liveExecution,
    steps: liveExecution.steps.map((s) => ({ ...s })),
  };
}

export function isExecutionBusy(): boolean {
  return liveExecution.status === 'running' || activeProjectRuns.size > 0;
}

function initLiveExecution(
  mode: LiveExecutionState['mode'],
  projectTitle?: string,
  projectId?: string,
  initialAction?: string,
): void {
  const now = new Date().toISOString();
  liveExecution = {
    executionId: `exec_${Date.now()}`,
    status: 'running',
    mode,
    projectId,
    projectTitle,
    currentDepartment: 'research',
    currentLocation: CANONICAL_STATIONS[0].locationName,
    currentAction: initialAction || 'Khởi tạo quy trình tự hành BQI NEXUS MEDIA...',
    progressPct: 4,
    currentStepIndex: 0,
    totalSteps: CANONICAL_STATIONS.length,
    startedAt: now,
    updatedAt: now,
    steps: createDefaultSteps(),
  };
}

function updateLiveExecutionStep(
  department: DepartmentId,
  currentAction: string,
  progressPct: number,
  options: { projectId?: string; projectTitle?: string; markPreviousDone?: boolean } = {},
): void {
  const now = new Date().toISOString();
  const idx = Math.max(
    0,
    liveExecution.steps.findIndex((s) => s.department === department),
  );
  const station = liveExecution.steps[idx] || CANONICAL_STATIONS[0];

  if (options.markPreviousDone !== false) {
    for (let i = 0; i < idx; i++) {
      if (liveExecution.steps[i].status !== 'completed') {
        liveExecution.steps[i].status = 'completed';
        liveExecution.steps[i].completedAt = liveExecution.steps[i].completedAt || now;
        if (liveExecution.steps[i].detail === 'Đang chờ đến lượt xử lý') {
          liveExecution.steps[i].detail = 'Đã hoàn tất bước xử lý';
        }
      }
    }
  }

  liveExecution.steps[idx] = {
    ...liveExecution.steps[idx],
    status: 'running',
    startedAt: liveExecution.steps[idx].startedAt || now,
    detail: currentAction,
  };

  liveExecution.status = 'running';
  liveExecution.currentDepartment = department;
  liveExecution.currentLocation = station.locationName;
  liveExecution.currentAction = currentAction;
  liveExecution.progressPct = Math.max(0, Math.min(100, Math.round(progressPct)));
  liveExecution.currentStepIndex = idx;
  if (options.projectId) liveExecution.projectId = options.projectId;
  if (options.projectTitle) liveExecution.projectTitle = options.projectTitle;
  liveExecution.updatedAt = now;
  const activeProjId = options.projectId || liveExecution.projectId;
  if (activeProjId) {
    const p = nexusStorage.getState().projects.find((item) => item.id === activeProjId);
    if (p) {
      p.stageTimestamps = p.stageTimestamps || {};
      p.stageTimestamps[department] = {
        startedAt: p.stageTimestamps[department]?.startedAt || now,
        completedAt: p.stageTimestamps[department]?.completedAt,
        detail: currentAction,
      };
    }
  }
}

function completeLiveStep(department: DepartmentId, detail: string): void {
  const now = new Date().toISOString();
  const step = liveExecution.steps.find((s) => s.department === department);
  if (step) {
    step.status = 'completed';
    step.detail = detail;
    step.completedAt = now;
  }
  liveExecution.updatedAt = now;
  if (liveExecution.projectId) {
    const p = nexusStorage.getState().projects.find((item) => item.id === liveExecution.projectId);
    if (p) {
      p.stageTimestamps = p.stageTimestamps || {};
      p.stageTimestamps[department] = {
        startedAt: p.stageTimestamps[department]?.startedAt || now,
        completedAt: now,
        detail,
      };
    }
  }
}

function finishLiveExecution(summaryAction: string, projectId?: string, projectTitle?: string): void {
  const now = new Date().toISOString();
  for (const step of liveExecution.steps) {
    if (step.status !== 'completed') {
      step.status = 'completed';
      step.completedAt = step.completedAt || now;
      if (step.detail === 'Đang chờ đến lượt xử lý') {
        step.detail = 'Hoàn tất';
      }
    }
  }
  liveExecution.status = 'completed';
  liveExecution.currentDepartment = 'analytics';
  liveExecution.currentLocation = CANONICAL_STATIONS[CANONICAL_STATIONS.length - 1].locationName;
  liveExecution.currentAction = summaryAction;
  liveExecution.progressPct = 100;
  liveExecution.currentStepIndex = CANONICAL_STATIONS.length - 1;
  if (projectId) liveExecution.projectId = projectId;
  if (projectTitle) liveExecution.projectTitle = projectTitle;
  liveExecution.updatedAt = now;
}

function failLiveExecution(errorMessage: string): void {
  const now = new Date().toISOString();
  const curr = liveExecution.steps[liveExecution.currentStepIndex];
  if (curr && curr.status === 'running') {
    curr.status = 'failed';
    curr.detail = errorMessage;
  }
  liveExecution.status = 'error';
  liveExecution.errorMessage = errorMessage;
  liveExecution.currentAction = `Dừng do lỗi tại ${liveExecution.currentLocation}: ${errorMessage}`;
  liveExecution.updatedAt = now;
}

export function classifyPipelineError(err: unknown): ErrorCategory {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('quota') || msg.includes('429') || msg.includes('rate limit') || msg.includes('zero-cost gate')) {
    return 'quota_error';
  }
  if (msg.includes('oauth') || msg.includes('token') || msg.includes('401') || msg.includes('unauthorized') || msg.includes('403')) {
    return 'authentication_error';
  }
  if (msg.includes('gemini_api_key') || msg.includes('not configured') || msg.includes('missing in secrets') || msg.includes('compliance gate')) {
    return 'configuration_error';
  }
  if (msg.includes('enospc') || msg.includes('out of memory') || msg.includes('disk') || msg.includes('resource')) {
    return 'resource_exhaustion';
  }
  if (msg.includes('ffmpeg') || msg.includes('ffprobe') || msg.includes('audio stream') || msg.includes('qa failed') || msg.includes('black-frame')) {
    return 'media_processing_error';
  }
  if (msg.includes('timeout') || msg.includes('econnreset') || msg.includes('etimedout') || msg.includes('503') || msg.includes('502') || msg.includes('temporarily')) {
    return 'temporary_error';
  }
  return 'permanent_integration_error';
}

function createJob(
  projectId: string,
  stage: PipelineStage,
  agentName: string,
  department: DepartmentId,
  inputSummary: string,
): PipelineJobItem {
  const now = new Date().toISOString();
  const job: PipelineJobItem = {
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId,
    stage,
    agentName,
    department,
    status: 'queued',
    progress: 0,
    checkpointStage: stage,
    isDeadLetter: false,
    retryCount: 0,
    maxRetries: 3,
    inputSummary,
    outputSummary: '',
    createdAt: now,
    updatedAt: now,
  };
  nexusStorage.getState().jobs.unshift(job);
  nexusStorage.save();
  return job;
}

function completeJob(
  job: PipelineJobItem,
  outputSummary: string,
  startedAtMs: number,
  resourceDelta: { geminiCalls?: number; ttsChars?: number; diskBytes?: number } = {},
): void {
  const durationMs = Math.max(1, Date.now() - startedAtMs);
  job.status = 'completed';
  job.progress = 100;
  job.outputSummary = outputSummary;
  job.errorCode = undefined;
  job.errorDescription = undefined;
  job.errorCategory = undefined;
  job.resourceUsage = {
    durationMs,
    geminiCalls: resourceDelta.geminiCalls || 0,
    ttsChars: resourceDelta.ttsChars || 0,
    diskBytes: resourceDelta.diskBytes || 0,
  };
  job.updatedAt = new Date().toISOString();

  const state = nexusStorage.getState();
  state.quota.totalProcessingTimeMs += durationMs;
  state.quota.processedJobsCount += 1;
  nexusStorage.save();
}

function failJobWithRecoveryPolicy(job: PipelineJobItem, err: unknown, errorCode: string): ErrorCategory {
  const msg = err instanceof Error ? err.message : String(err);
  const category = classifyPipelineError(err);
  job.errorCategory = category;
  job.errorCode = errorCode;
  job.errorDescription = msg;
  job.updatedAt = new Date().toISOString();

  if (category === 'quota_error') {
    job.status = 'paused_quota';
    pauseNonEssentialJobsOnExhaustion(msg);
  } else if (
    (category === 'temporary_error' || category === 'media_processing_error') &&
    job.retryCount < job.maxRetries
  ) {
    job.retryCount += 1;
    job.status = 'retrying';
    const backoffMs = Math.min(60_000, 3_000 * Math.pow(2, job.retryCount));
    job.nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
  } else {
    job.status = 'dead_letter';
    job.isDeadLetter = true;
  }

  nexusStorage.save();
  return category;
}

function markCheckpoint(project: ProductionProjectItem, stage: PipelineStage): void {
  const current = new Set(project.completedStages || []);
  current.add(stage);
  project.completedStages = [...current];
  project.updatedAt = new Date().toISOString();
  nexusStorage.save();
}

function upsertProjectAsset(
  assets: ReturnType<typeof nexusStorage.getState>['assets'],
  entry: ReturnType<typeof nexusStorage.getState>['assets'][number],
): void {
  const existingIdx = assets.findIndex((a) => a.id === entry.id);
  if (existingIdx >= 0) {
    assets.splice(existingIdx, 1);
  }
  assets.unshift(entry);
}

function reconcileSupersededJobsForProject(projectId: string): number {
  const state = nexusStorage.getState();
  const nowIso = new Date().toISOString();
  let cleaned = 0;
  for (const job of state.jobs) {
    if (
      job.projectId === projectId &&
      (job.status === 'queued' || job.status === 'retrying' || job.status === 'paused_quota')
    ) {
      job.status = 'completed';
      job.progress = 100;
      job.isDeadLetter = false;
      job.nextRetryAt = undefined;
      job.errorCode = undefined;
      job.errorDescription = undefined;
      job.errorCategory = undefined;
      job.outputSummary = 'Superseded by subsequent successful QA pass.';
      job.updatedAt = nowIso;
      cleaned += 1;
    }
  }
  return cleaned;
}

export async function recoverCatalogFromDiskArtifacts(): Promise<{
  recoveredTrends: number;
  recoveredProjects: number;
}> {
  const state = nexusStorage.getState();
  let recoveredTrends = 0;
  let recoveredProjects = 0;
  const now = new Date().toISOString();

  // 1. Recover real Douyin source MP4s present in BQI_P11/01_DOUYIN_SOURCES/ (skip legacy/mock test clips)
  if (fs.existsSync(BQI_FOLDERS.DOUYIN_SOURCES)) {
    const mp4Files = fs
      .readdirSync(BQI_FOLDERS.DOUYIN_SOURCES)
      .filter(
        (f) =>
          /\.mp4$/i.test(f) &&
          !/^douyin_dy_eval_/i.test(f) &&
          !/^douyin_partner_auto_/i.test(f),
      )
      .sort()
      .reverse();

    for (const fileName of mp4Files) {
      const fullPath = path.join(BQI_FOLDERS.DOUYIN_SOURCES, fileName);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size < 20_000) continue;
      } catch {
        continue;
      }

      const alreadyTracked = state.trends.some(
        (t) =>
          t.sourceFileName === fileName ||
          (t.storageRelativePath && path.basename(t.storageRelativePath) === fileName) ||
          (t.localVideoUrl && t.localVideoUrl.endsWith(`/${fileName}`)),
      );
      if (alreadyTracked) continue;

      const metaPath = fullPath.replace(/\.mp4$/i, '_meta.json');
      let meta: Record<string, unknown> = {};
      if (fs.existsSync(metaPath)) {
        try {
          meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
        } catch {
          meta = {};
        }
      }

      const idMatch = fileName.match(/^douyin_([a-zA-Z0-9]+)_/);
      const douyinId = String(meta.douyinId || idMatch?.[1] || fileName.replace(/\.mp4$/i, ''));
      const trendId = `trend_${douyinId}`;
      if (state.trends.some((t) => t.id === trendId)) continue;

      const probe = await validateVideoFileWithFFprobe(fullPath).catch(() => null);
      if (!probe || !probe.valid || probe.durationSec <= 0) continue;

      const durationSec = Math.round(probe.durationSec);
      const title = String(meta.title || `Douyin Source ${douyinId} (${durationSec}s)`);
      const creator = String(meta.creator || 'Douyin Creator');
      const category = String(meta.category || 'Phim ngắn');
      const grp = resolveContentGroup(category, title, false);

      const recovered: DouyinTrendItem = {
        id: trendId,
        douyinId,
        title,
        creator,
        category,
        contentGroup: grp.label,
        durationSec,
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        growthRatePct: 0,
        engagementRatePct: 0,
        ageHours: Math.max(1, Math.round((Date.now() - stat.mtimeMs) / 3_600_000)),
        vnYouthScore: 70,
        competitionScore: 65,
        localizationScore: 75,
        potentialScore: durationSec >= 120 ? 78 : 52,
        productionPriority: durationSec >= 120 ? 'normal' : 'hold',
        priorityLabel: durationSec >= 120 ? 'Đạt >= 2 phút' : 'Video nguồn ngắn (< 2 phút)',
        discoveredAt: String(meta.fetchedAt || stat.birthtime.toISOString()),
        filterStatus: durationSec >= 120 ? 'approved' : 'pending',
        filterReason:
          durationSec >= 120
            ? 'Khôi phục từ tệp MP4 thật trong BQI_P11/01_DOUYIN_SOURCES/.'
            : `Khôi phục tệp MP4 thật (${durationSec}s). Lưu ý: chế độ tự động CHẠY chỉ chọn video >= 2 phút.`,
        dataCompleteness: 'partial_history',
        sourceOrigin: 'Khôi phục từ BQI_P11/01_DOUYIN_SOURCES/',
        sourceUrl: typeof meta.sourceUrl === 'string' ? meta.sourceUrl : '',
        localVideoUrl: `/api/media/bqi/01_DOUYIN_SOURCES/${fileName}`,
        sourceAcquisitionStatus: 'downloaded',
        sourceFileName: fileName,
        sourceFileSizeBytes: stat.size,
        fetchedAt: String(meta.fetchedAt || stat.mtime.toISOString()),
        storageRelativePath: `BQI_P11/01_DOUYIN_SOURCES/${fileName}`,
        snapshots: [],
        updatedAt: now,
      };

      state.trends.push(recovered);
      recoveredTrends += 1;
    }
  }

  // 2. Restore any surviving finished MP4s from BQI_P11/06_FINAL_VIDEOS/ into ./output/ (handles container wake/restore)
  for (const dir of [BQI_FOLDERS.FINAL_LONG, BQI_FOLDERS.FINAL_SHORTS]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!/^(long|short)_.+\.mp4$/i.test(f)) continue;
      const src = path.join(dir, f);
      const dst = path.join(OUTPUT_DIR, f);
      try {
        if (!fs.existsSync(dst) && fs.statSync(src).size > 10_000) {
          mirrorToOutputDir(src, f);
        }
      } catch {
        // Ignore single-file mirror failure
      }
    }
  }

  // 2b. Recover real finished MP4s present in ./output/ (never fabricate missing pairs)
  if (fs.existsSync(OUTPUT_DIR)) {
    const outFiles = fs
      .readdirSync(OUTPUT_DIR)
      .filter((f) => /^(long|short)_.+\.mp4$/i.test(f))
      .sort()
      .reverse();

    const byProject = new Map<string, { longFile?: string; shortFile?: string }>();
    for (const f of outFiles) {
      const m = f.match(/^(long|short)_(.+)\.mp4$/i);
      if (!m) continue;
      const kind = m[1].toLowerCase() as 'long' | 'short';
      const pid = m[2];
      const bucket = byProject.get(pid) || {};
      if (kind === 'long') bucket.longFile = f;
      else bucket.shortFile = f;
      byProject.set(pid, bucket);
    }

    for (const [pid, pair] of byProject.entries()) {
      if (state.projects.some((p) => p.id === pid)) continue;

      const longPath = pair.longFile ? path.join(OUTPUT_DIR, pair.longFile) : undefined;
      const shortPath = pair.shortFile ? path.join(OUTPUT_DIR, pair.shortFile) : undefined;
      const longCheck = longPath ? await verifyPlayableOutputMp4(longPath, { allowSilentAudio: true }) : null;
      const shortCheck = shortPath ? await verifyPlayableOutputMp4(shortPath, { allowSilentAudio: true }) : null;

      if (!longCheck?.playable && !shortCheck?.playable) continue;

      const hasAudibleVerifiedOutput = Boolean(
        (longCheck?.playable && !longCheck.silentAudio) ||
          (shortCheck?.playable && !shortCheck.silentAudio),
      );
      const refStat = fs.statSync(longPath && longCheck?.playable ? longPath : shortPath!);
      const proj: ProductionProjectItem = {
        id: pid,
        ownerId: 'operator',
        trendId: '',
        rightId: '',
        title: hasAudibleVerifiedOutput
          ? `Thành phẩm ${pid} (khôi phục từ output/)`
          : `Thành phẩm ${pid} (bản cũ không có âm thanh — khôi phục từ output/)`,
        vnTitle: hasAudibleVerifiedOutput ? `Thành phẩm ${pid}` : `Thành phẩm ${pid} (câm)`,
        sourceTranscriptZh: '',
        vnLongScript: '',
        vnShortScript: '',
        hookText: '',
        longSubtitles: '',
        shortSubtitles: '',
        voiceProfile: state.settings.defaultVoiceProfile || 'storytelling',
        voiceSpeed: state.settings.defaultVoiceSpeed || 1.04,
        longVideoUrl: longCheck?.playable ? `/api/media/output/${pair.longFile}` : undefined,
        shortVideoUrl: shortCheck?.playable ? `/api/media/output/${pair.shortFile}` : undefined,
        outputLongPath: longCheck?.playable ? longPath : undefined,
        outputShortPath: shortCheck?.playable ? shortPath : undefined,
        outputLongUrl: longCheck?.playable ? `/api/media/output/${pair.longFile}` : undefined,
        outputShortUrl: shortCheck?.playable ? `/api/media/output/${pair.shortFile}` : undefined,
        outputLongDownloadUrl: longCheck?.playable ? `/api/download/output/${pair.longFile}` : undefined,
        outputShortDownloadUrl: shortCheck?.playable ? `/api/download/output/${pair.shortFile}` : undefined,
        outputVerifiedPlayable: hasAudibleVerifiedOutput,
        longDurationSec: Math.round(longCheck?.durationSec || 0),
        shortDurationSec: Math.round(shortCheck?.durationSec || 0),
        status: 'ready_to_publish',
        originalAudioPurged: true,
        estimatedCostUsd: 0,
        createdAt: refStat.birthtime.toISOString(),
        updatedAt: refStat.mtime.toISOString(),
      };

      state.projects.push(proj);
      if (longPath && longCheck?.playable) {
        syncFileToBqiFolderIfNeeded(longPath, 'FINAL_LONG', pair.longFile);
        upsertProjectAsset(state.assets, {
          id: `asset_vid_l_${pid}`,
          name: pair.longFile!,
          type: 'long_render',
          url: `/api/media/output/${pair.longFile}`,
          sizeBytes: longCheck.sizeBytes,
          durationSec: Math.round(longCheck.durationSec),
          projectId: pid,
          createdAt: refStat.mtime.toISOString(),
        });
      }
      if (shortPath && shortCheck?.playable) {
        syncFileToBqiFolderIfNeeded(shortPath, 'FINAL_SHORTS', pair.shortFile);
        upsertProjectAsset(state.assets, {
          id: `asset_vid_s_${pid}`,
          name: pair.shortFile!,
          type: 'short_render',
          url: `/api/media/output/${pair.shortFile}`,
          sizeBytes: shortCheck.sizeBytes,
          durationSec: Math.round(shortCheck.durationSec),
          projectId: pid,
          createdAt: refStat.mtime.toISOString(),
        });
      }
      recoveredProjects += 1;
    }
  }

  if (recoveredTrends > 0 || recoveredProjects > 0) {
    state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
    state.projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'success',
      code: 'DISK_CATALOG_RECOVERED',
      agent: 'Executive CEO Agent',
      message: `Đã tự động khôi phục ${recoveredTrends} video nguồn Douyin và ${recoveredProjects} dự án thành phẩm MP4 có sẵn trên ổ đĩa.`,
    });
  }

  return { recoveredTrends, recoveredProjects };
}

export async function reconcileOutputDirFromProjects(): Promise<number> {
  await recoverCatalogFromDiskArtifacts().catch(() => {});
  const state = nexusStorage.getState();
  let mirrored = 0;

  for (const project of state.projects) {
    const pid = project.id;
    const longName = `long_${pid}.mp4`;
    const shortName = `short_${pid}.mp4`;

    const longCandidates = [
      path.join(OUTPUT_DIR, longName),
      path.join(RENDERS_DIR, longName),
      path.join(BQI_FOLDERS.FINAL_LONG, longName),
    ];
    const shortCandidates = [
      path.join(OUTPUT_DIR, shortName),
      path.join(RENDERS_DIR, shortName),
      path.join(BQI_FOLDERS.FINAL_SHORTS, shortName),
    ];

    const foundLong = longCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).size > 10_000);
    const foundShort = shortCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).size > 10_000);

    if (foundLong) {
      const m = mirrorToOutputDir(foundLong, longName);
      if (m) {
        project.outputLongPath = m.serverPath;
        project.outputLongUrl = `/api/media/output/${longName}`;
        project.outputLongDownloadUrl = `/api/download/output/${longName}`;
        project.longVideoUrl = `/api/media/output/${longName}`;
        syncFileToBqiFolderIfNeeded(m.serverPath, 'FINAL_LONG', longName);
        if (foundLong !== m.serverPath) mirrored += 1;
      }
    }
    if (foundShort) {
      const m = mirrorToOutputDir(foundShort, shortName);
      if (m) {
        project.outputShortPath = m.serverPath;
        project.outputShortUrl = `/api/media/output/${shortName}`;
        project.outputShortDownloadUrl = `/api/download/output/${shortName}`;
        project.shortVideoUrl = `/api/media/output/${shortName}`;
        syncFileToBqiFolderIfNeeded(m.serverPath, 'FINAL_SHORTS', shortName);
        if (foundShort !== m.serverPath) mirrored += 1;
      }
    }

    const allowSilent = project.audioSeparation?.method === 'no_audio_source';
    if (project.outputLongPath && fs.existsSync(project.outputLongPath)) {
      const longCheck = await verifyPlayableOutputMp4(project.outputLongPath, { allowSilentAudio: allowSilent });
      const shortCheck =
        project.outputShortPath && fs.existsSync(project.outputShortPath)
          ? await verifyPlayableOutputMp4(project.outputShortPath, { allowSilentAudio: allowSilent })
          : { playable: false };
      project.outputVerifiedPlayable = longCheck.playable || shortCheck.playable;
    } else if (project.outputShortPath && fs.existsSync(project.outputShortPath)) {
      const shortCheck = await verifyPlayableOutputMp4(project.outputShortPath, { allowSilentAudio: allowSilent });
      project.outputVerifiedPlayable = shortCheck.playable;
    }
  }

  if (mirrored > 0) {
    nexusStorage.save();
  }
  return mirrored;
}

function reconcileBqiMirrorFromProjects(): number {
  const state = nexusStorage.getState();
  let restored = 0;

  // 1. Reconcile all Douyin trend source videos between .nexus-data/uploads and BQI_P11/01_DOUYIN_SOURCES
  for (const trend of state.trends) {
    if (!trend.localVideoUrl && !trend.sourceFileName && !trend.storageRelativePath) continue;
    const baseName = path.basename(
      trend.sourceFileName ||
        (trend.localVideoUrl ? trend.localVideoUrl.split('?')[0] : '') ||
        trend.storageRelativePath ||
        '',
    );
    if (!baseName || /^douyin_dy_eval_/.test(baseName)) continue;

    const inUploads = path.resolve(UPLOADS_DIR, baseName);
    const inBqi = path.resolve(BQI_FOLDERS.DOUYIN_SOURCES, baseName);

    if (fs.existsSync(inUploads) && (!fs.existsSync(inBqi) || fs.statSync(inBqi).size !== fs.statSync(inUploads).size)) {
      if (syncFileToBqiFolderIfNeeded(inUploads, 'DOUYIN_SOURCES', baseName)) {
        restored += 1;
      }
    } else if (fs.existsSync(inBqi) && !fs.existsSync(inUploads)) {
      try {
        fs.copyFileSync(inBqi, inUploads);
        restored += 1;
      } catch {
        // Ignore copy failure
      }
    }

    if (fs.existsSync(inBqi)) {
      const expectedRel = `BQI_P11/01_DOUYIN_SOURCES/${baseName}`;
      const expectedUrl = `/api/media/bqi/01_DOUYIN_SOURCES/${baseName}`;
      if (trend.storageRelativePath !== expectedRel) trend.storageRelativePath = expectedRel;
      if (trend.sourceFileName !== baseName) trend.sourceFileName = baseName;
      if (!trend.localVideoUrl || trend.localVideoUrl.startsWith('/api/media/uploads/')) {
        trend.localVideoUrl = expectedUrl;
      }
    }
  }

  // 2. Reconcile all completed project outputs & backfill missing sourceVideoPath pointers
  for (const project of state.projects) {
    if (!project.sourceVideoPath || !fs.existsSync(project.sourceVideoPath)) {
      const linkedTrend = project.trendId
        ? state.trends.find((t) => t.id === project.trendId)
        : undefined;
      const recoveredSrc = resolveTrendSourceFilePath(linkedTrend);
      if (recoveredSrc && fs.existsSync(recoveredSrc)) {
        project.sourceVideoPath = recoveredSrc;
        restored += 1;
      }
    }

    if (project.status !== 'ready_to_publish' && project.status !== 'published') continue;
    const pid = project.id;
    const longMp4 = path.join(RENDERS_DIR, `long_${pid}.mp4`);
    const shortMp4 = path.join(RENDERS_DIR, `short_${pid}.mp4`);
    const purgedMp4 = path.join(RENDERS_DIR, `purged_video_${pid}.mp4`);
    const longThumb = path.join(THUMBS_DIR, `thumb_long_${pid}.png`);
    const shortThumb = path.join(THUMBS_DIR, `thumb_short_${pid}.png`);
    const longWav = path.join(AUDIO_DIR, `vi_long_${pid}.wav`);
    const shortWav = path.join(AUDIO_DIR, `vi_short_${pid}.wav`);
    const longSrt = path.join(SUBS_DIR, `long_${pid}.srt`);
    const shortSrt = path.join(SUBS_DIR, `short_${pid}.srt`);

    if (project.sourceVideoPath && fs.existsSync(project.sourceVideoPath)) {
      if (syncFileToBqiFolderIfNeeded(project.sourceVideoPath, 'DOUYIN_SOURCES')) restored += 1;
    }
    if (syncFileToBqiFolderIfNeeded(purgedMp4, 'EDITING')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(longWav, 'VOICE')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(shortWav, 'VOICE')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(longSrt, 'TRANSLATION')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(shortSrt, 'TRANSLATION')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(longMp4, 'FINAL_LONG')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(shortMp4, 'FINAL_SHORTS')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(longThumb, 'FINAL_LONG')) restored += 1;
    if (syncFileToBqiFolderIfNeeded(shortThumb, 'FINAL_SHORTS')) restored += 1;

    const grp = resolveContentGroup(
      project.detectedGenre || project.contentGroup,
      project.vnTitle || project.title,
      Boolean(project.episodeNumber),
    );
    if (fs.existsSync(longMp4)) {
      const targetLong = path.join(BQI_FOLDERS.FINAL_GROUPS, grp.slug, 'Long_Videos', path.basename(longMp4));
      if (!fs.existsSync(targetLong) || fs.statSync(targetLong).size !== fs.statSync(longMp4).size) {
        syncGroupedVideoToBqiFolder(longMp4, grp.slug, 'Long_Videos');
        restored += 1;
      }
    }
    if (fs.existsSync(shortMp4)) {
      const targetShort = path.join(BQI_FOLDERS.FINAL_GROUPS, grp.slug, 'Shorts', path.basename(shortMp4));
      if (!fs.existsSync(targetShort) || fs.statSync(targetShort).size !== fs.statSync(shortMp4).size) {
        syncGroupedVideoToBqiFolder(shortMp4, grp.slug, 'Shorts');
        restored += 1;
      }
    }
  }
  return restored;
}

function pruneOldTempAudioFiles(maxAgeMs = 24 * 3600_000): number {
  if (!fs.existsSync(AUDIO_DIR)) return 0;
  const nowMs = Date.now();
  let removed = 0;
  try {
    for (const file of fs.readdirSync(AUDIO_DIR)) {
      if (!/^(?:preview_|assistant_reply_|dlg_ext_|dlg_proxy_)/.test(file)) continue;
      const full = path.join(AUDIO_DIR, file);
      const stat = fs.statSync(full);
      if (stat.isFile() && nowMs - stat.mtimeMs > maxAgeMs) {
        fs.unlinkSync(full);
        removed += 1;
      }
    }
  } catch {
    // Non-fatal temp cleanup
  }
  return removed;
}

export async function runFullProductionPipeline(
  projectId: string,
  options: { youtubeAccessToken?: string; autoScheduleYouTube?: boolean; managedByParent?: boolean } = {},
): Promise<ProductionProjectItem> {
  if (activeProjectRuns.has(projectId)) {
    throw new Error(`Duplicate execution prevented: Project ${projectId} is already running.`);
  }
  activeProjectRuns.add(projectId);

  const ownsLiveExecution = !options.managedByParent && liveExecution.status !== 'running';

  try {
    const state = nexusStorage.getState();
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) {
      throw new Error(`Project ${projectId} not found.`);
    }

    if (ownsLiveExecution) {
      initLiveExecution(
        'project_pipeline',
        project.vnTitle || project.title,
        project.id,
        `Bắt đầu dây chuyền sản xuất cho "${project.vnTitle || project.title}"`,
      );
      completeLiveStep('research', `Đã chọn nguồn: "${project.title}"`);
    }

    const trend = state.trends.find((t) => t.id === project.trendId);
    if (!project.sourceVideoPath || !fs.existsSync(project.sourceVideoPath)) {
      const resolved = resolveTrendSourceFilePath(trend);
      if (resolved) {
        project.sourceVideoPath = resolved;
      }
    } else if (
      project.sourceVideoPath.startsWith(UPLOADS_DIR) &&
      /^douyin_dy_eval_/.test(path.basename(project.sourceVideoPath))
    ) {
      project.sourceVideoPath = undefined;
    }

    if (!project.sourceVideoPath || !fs.existsSync(project.sourceVideoPath)) {
      throw new Error(
        'Chưa có file video Douyin thực tế (MP4) trong BQI_P11/01_DOUYIN_SOURCES/. Hệ thống nghiêm cấm tạo video giả lập thay thế Douyin — hãy tìm kiếm/tải từ URL Douyin hoặc tải tệp .mp4 lên trước.',
      );
    }

    const sourceProbe = await validateVideoFileWithFFprobe(project.sourceVideoPath);
    if (!sourceProbe.valid) {
      throw new Error(
        `File video nguồn "${path.basename(project.sourceVideoPath)}" không hợp lệ theo FFprobe: ${sourceProbe.error || 'Hỏng định dạng'}`,
      );
    }

    // Mirror verified source file cleanly into BQI_P11/01_DOUYIN_SOURCES
    if (!project.sourceVideoPath.startsWith(BQI_FOLDERS.DOUYIN_SOURCES + path.sep)) {
      syncFileToBqiFolder(project.sourceVideoPath, 'DOUYIN_SOURCES');
    }

    const checkpoints = new Set(project.completedStages || []);
    const purgedExpectedPath = path.join(RENDERS_DIR, `purged_video_${project.id}.mp4`);
    const sourceRef = project.sourceVideoPath;

    nexusStorage.appendLog({
      level: 'info',
      code: 'REAL_DOUYIN_SOURCE_VERIFIED',
      agent: 'Executive CEO Agent',
      message: `Xác thực video nguồn thật "${path.basename(sourceRef)}" (${sourceProbe.width}x${sourceProbe.height}, ${sourceProbe.durationSec}s) -> bắt đầu sản xuất.`,
    });

    // Step 1: Source Ingestion & Audio Purge (Checkpoint-aware)
    updateLiveExecutionStep(
      'compliance',
      `Đang nạp video nguồn thật & xóa 100% âm thanh gốc (-an) cho "${project.title}"`,
      22,
      { projectId: project.id, projectTitle: project.vnTitle || project.title },
    );
    let silentSourcePath = '';
    if (checkpoints.has('VIDEO_INGESTION') && project.originalAudioPurged && fs.existsSync(purgedExpectedPath)) {
      silentSourcePath = purgedExpectedPath;
      syncFileToBqiFolder(silentSourcePath, 'EDITING');
      completeLiveStep('compliance', 'Đã tái sử dụng video sạch audio gốc từ checkpoint.');
      nexusStorage.appendLog({
        level: 'info',
        code: 'CHECKPOINT_RESUMED',
        agent: 'Production Department',
        message: `Skipped completed VIDEO_INGESTION checkpoint for "${project.title}".`,
      });
    } else {
      const t0 = Date.now();
      const ingestJob = createJob(project.id, 'VIDEO_INGESTION', 'Production Agent', 'production', sourceRef);
      ingestJob.status = 'running';
      ingestJob.progress = 20;
      project.status = 'analyzing';
      nexusStorage.save();

      try {
        const needsDialogueExtraction = isCaptionLikeTranscript(project.sourceTranscriptZh, project.title)
          || isCaptionLikeTranscript(project.sourceTranscriptZh, trend?.title);

        if (needsDialogueExtraction) {
          updateLiveExecutionStep(
            'compliance',
            'Đang nghe âm thanh & đọc thoại nhân vật thực tế trong video bằng Gemini...',
            25,
          );
          let extractedTranscript = '';
          let lastExtractErr: unknown = null;
          // Retry once automatically when source has audio so spoken dialogue is never skipped by a transient error
          const maxAttempts = sourceProbe.hasAudio ? 2 : 1;
          for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            try {
              const extracted = await extractExactVideoDialogueWithGemini({
                videoPath: project.sourceVideoPath,
                hasAudio: sourceProbe.hasAudio,
              });
              extractedTranscript = cleanExtractedTranscriptLines(extracted.transcript);
              lastExtractErr = null;
              if (extracted.speechDetected && !isNoSpeechTranscript(extractedTranscript)) {
                break;
              }
            } catch (extractErr) {
              lastExtractErr = extractErr;
              if (attempt < maxAttempts) {
                await new Promise((r) => setTimeout(r, 1500));
              }
            }
          }
          if (extractedTranscript && !isNoSpeechTranscript(extractedTranscript)) {
            project.sourceTranscriptZh = extractedTranscript;
          } else {
            project.sourceTranscriptZh = '[NO_SPEECH]';
            if (lastExtractErr) {
              nexusStorage.appendLog({
                level: 'warn',
                code: 'DIALOGUE_EXTRACT_EMPTY',
                agent: 'Translation & Voice Dept',
                message: `Không trích xuất được lời thoại nhân vật cho "${project.title}" sau ${maxAttempts} lần thử: ${lastExtractErr instanceof Error ? lastExtractErr.message : String(lastExtractErr)}`,
              });
            }
          }
        }
        updateLiveExecutionStep('compliance', 'Đang chạy FFmpeg (-an) xóa hoàn toàn luồng audio gốc khỏi video Douyin...', 28);
        silentSourcePath = await purgeOriginalAudioTrack(project.sourceVideoPath, project.id);
        syncFileToBqiFolder(silentSourcePath, 'EDITING');

        project.originalAudioPurged = true;
        markCheckpoint(project, 'VIDEO_INGESTION');
        completeJob(ingestJob, `Purged source audio -> ${path.basename(silentSourcePath)}`, t0, {
          diskBytes: fs.existsSync(silentSourcePath) ? fs.statSync(silentSourcePath).size : 0,
        });
        completeLiveStep('compliance', `Đã xóa 100% âm thanh gốc -> ${path.basename(silentSourcePath)}`);
      } catch (err) {
        const category = failJobWithRecoveryPolicy(ingestJob, err, 'INGEST_PURGE_ERR');
        project.status = category === 'quota_error' ? 'paused_quota' : 'needs_intervention';
        nexusStorage.save();
        throw err;
      }
    }

    // Step 1.5: Adaptive Long Video & Adaptive Voice Intelligence (Sections IV & V)
    updateLiveExecutionStep(
      'editorial',
      `Adaptive AI đang phân tích nhịp truyện, chọn giọng đọc & lập kế hoạch phân cảnh cho "${project.title}"`,
      36,
    );
    const epParsed = extractSeriesEpisodeInfo(project.vnTitle || project.title, project.sourceTranscriptZh);
    if (epParsed.isEpisodic) {
      project.seriesKey = project.seriesKey || epParsed.seriesKey;
      project.episodeNumber = project.episodeNumber || epParsed.episodeNumber;
    }

    const useAdaptiveDuration = (project.longDurationMode || state.settings.longDurationMode || 'adaptive_ai') === 'adaptive_ai';
    const lockOriginalVoice = state.settings.lockOriginalVoice !== false;
    const useAdaptiveVoice =
      !lockOriginalVoice &&
      (project.voiceSelectionMode || state.settings.voiceSelectionMode || 'adaptive_ai') === 'adaptive_ai';
    if (lockOriginalVoice && project.voiceSelectionMode !== 'manual_override') {
      project.voiceProfile = state.settings.defaultVoiceProfile || 'storytelling';
    }
    let adaptiveEmotionNote = '';

    if (checkpoints.has('CONTENT_ANALYSIS') && project.adaptivePlanReason) {
      nexusStorage.appendLog({
        level: 'info',
        code: 'CHECKPOINT_RESUMED',
        agent: 'Phòng Biên Tập & Giọng Đọc',
        message: `Tái sử dụng kế hoạch phân tích (${project.longDurationSec}s, giọng: ${project.voiceProfile}).`,
      });
    } else if (useAdaptiveDuration || useAdaptiveVoice) {
      const tAnalysis = Date.now();
      const analysisJob = createJob(
        project.id,
        'CONTENT_ANALYSIS',
        'Chiến Lược Gia Kịch Bản & Giọng Đọc',
        'editorial',
        `Đang phân tích thể loại & nhịp truyện cho "${project.title}"`,
      );
      analysisJob.status = 'running';
      analysisJob.progress = 35;
      nexusStorage.save();

      try {
        const srcMediaDur = fs.existsSync(silentSourcePath) ? await getMediaDurationSec(silentSourcePath) : undefined;
        const existingSeriesVoices = state.projects
          .filter((p) => p.id !== project.id && p.seriesKey)
          .map((p) => ({ seriesKey: p.seriesKey || '', voiceProfile: p.voiceProfile }));

        const verifiedTranscript =
          !isCaptionLikeTranscript(project.sourceTranscriptZh, project.title) &&
          !isCaptionLikeTranscript(project.sourceTranscriptZh, trend?.title)
            ? project.sourceTranscriptZh
            : '[NO_SPEECH]';

        const plan = await analyzeAdaptiveProductionPlanWithGemini({
          sourceTitle: project.title,
          sourceCategory: trend?.category || 'Kể chuyện / Giải trí',
          chineseTranscript: verifiedTranscript,
          sourceMediaDurationSec: srcMediaDur,
          existingSeriesVoices,
        });

        project.detectedGenre = plan.detectedGenre;
        project.seriesKey = project.seriesKey || plan.seriesKey;
        project.contentGroup = resolveContentGroup(
          project.detectedGenre || trend?.category,
          project.vnTitle || project.title,
          Boolean(project.episodeNumber || epParsed.isEpisodic),
        ).label;
        project.adaptivePlanReason = plan.rationale;
        adaptiveEmotionNote = plan.recommendedEmotionNote;

        if (srcMediaDur && srcMediaDur >= 6) {
          // Always lock Long duration strictly to exact original source video length (up to 20 min)
          project.longDurationSec = Math.max(6, Math.min(1200, Math.round(srcMediaDur)));
          project.shortDurationSec = Math.max(6, Math.min(48, Math.round(Math.min(srcMediaDur, plan.recommendedShortDurationSec || 16))));
        } else if (useAdaptiveDuration) {
          project.longDurationSec = Math.max(6, Math.min(1200, plan.recommendedLongDurationSec));
          project.shortDurationSec = plan.recommendedShortDurationSec;
        }
        if (useAdaptiveVoice) {
          project.voiceProfile = plan.recommendedVoiceProfile;
        } else if (lockOriginalVoice && project.voiceSelectionMode !== 'manual_override') {
          project.voiceProfile = state.settings.defaultVoiceProfile || 'storytelling';
        }

        // Section 4: Scene-Level Intelligent Editing Plan (cached)
        if (!project.scenePlan) {
          project.scenePlan = await buildSceneEditingPlanWithGemini({
            sourceTitle: project.title,
            chineseTranscript: verifiedTranscript,
            targetDurationLongSec: project.longDurationSec,
            targetDurationShortSec: project.shortDurationSec,
          });
        }

        writeJsonToBqiFolder('ANALYSIS', `${project.id}_analysis.json`, {
          projectId: project.id,
          title: project.title,
          sourceVideoPath: project.sourceVideoPath,
          sourceProbe,
          sourceTranscriptZh: project.sourceTranscriptZh,
          detectedGenre: project.detectedGenre,
          seriesKey: project.seriesKey,
          recommendedVoiceProfile: project.voiceProfile,
          longDurationSec: project.longDurationSec,
          shortDurationSec: project.shortDurationSec,
          adaptivePlanReason: project.adaptivePlanReason,
          scenePlan: project.scenePlan,
          analyzedAt: new Date().toISOString(),
        });

        markCheckpoint(project, 'CONTENT_ANALYSIS');
        completeJob(
          analysisJob,
          `Genre: ${plan.detectedGenre} · Long: ${project.longDurationSec}s · Voice: ${project.voiceProfile} · Scenes: ${project.scenePlan?.scenes.length ?? 0}`,
          tAnalysis,
          { geminiCalls: 1 },
        );
        nexusStorage.appendLog({
          level: 'ai',
          code: 'ADAPTIVE_PLAN_LOCKED',
          agent: 'Adaptive AI Engine',
          message: `Adaptive plan: ${project.longDurationSec}s Long / ${project.shortDurationSec}s Shorts, voice=${project.voiceProfile} (${plan.detectedGenre}).`,
        });
      } catch (err) {
        const category = failJobWithRecoveryPolicy(analysisJob, err, 'ADAPTIVE_PLAN_ERR');
        if (category === 'quota_error') {
          project.status = 'paused_quota';
          nexusStorage.save();
          throw err;
        }
      }
    }

    // Step 2: Editorial + Translation Dual Scripts (Checkpoint-aware)
    updateLiveExecutionStep(
      'editorial',
      `Đang dịch sát lời thoại tiếng Trung → kịch bản tiếng Việt độc lập (16:9 & 9:16)...`,
      48,
    );
    const longSrtPath = path.join(SUBS_DIR, `long_${project.id}.srt`);
    const shortSrtPath = path.join(SUBS_DIR, `short_${project.id}.srt`);

    if (
      checkpoints.has('VIETNAMESE_SCRIPT') &&
      ((project.vnLongScript.trim() && project.vnShortScript.trim()) || Boolean(project.noSpeechVerified)) &&
      fs.existsSync(longSrtPath) &&
      fs.existsSync(shortSrtPath)
    ) {
      completeLiveStep('editorial', `Đã tải kịch bản tiếng Việt (${project.vnTitle}).`);
      nexusStorage.appendLog({
        level: 'info',
        code: 'CHECKPOINT_RESUMED',
        agent: 'Phòng Biên Tập & Dịch Thuật',
        message: `Đã khôi phục kịch bản tiếng Việt cho "${project.vnTitle}".`,
      });
    } else {
      const tScript = Date.now();
      const scriptJob = createJob(
        project.id,
        'VIETNAMESE_SCRIPT',
        'Editorial & Translation Agents',
        'editorial',
        project.sourceTranscriptZh.slice(0, 120),
      );
      scriptJob.status = 'running';
      scriptJob.progress = 50;
      project.status = 'scripting';
      nexusStorage.save();

      try {
        const verifiedDialogue =
          !isCaptionLikeTranscript(project.sourceTranscriptZh, project.title) &&
          !isCaptionLikeTranscript(project.sourceTranscriptZh, trend?.title)
            ? project.sourceTranscriptZh
            : '[NO_SPEECH]';

        const longDurTarget = Math.max(6, project.longDurationSec || 24);
        const shortDurTarget = Math.max(6, Math.min(48, project.shortDurationSec || 16));

        const dualPkg = await buildVietnameseDualScriptsWithGemini({
          sourceTitle: project.title,
          sourceCategory: project.detectedGenre || trend?.category || 'Giải trí viral',
          chineseTranscript: verifiedDialogue,
          targetDurationLongSec: longDurTarget,
          targetDurationShortSec: shortDurTarget,
        });

        let finalLongCues = dualPkg.dialogueCues || [];
        let finalShortCues = dualPkg.shortDialogueCues || [];
        let finalLongScript = dualPkg.longScript || '';
        let finalShortScript = dualPkg.shortScript || '';
        let finalHookText = dualPkg.hookText || '';
        let noSpeechVerified =
          isNoSpeechTranscript(verifiedDialogue) ||
          (finalLongCues.length === 0 && isAllInaudibleOrNoSpeech(finalLongScript));

        // Cross-check translation directly against the actual source audio BEFORE voice synthesis & video export
        if (!noSpeechVerified && project.sourceVideoPath && fs.existsSync(project.sourceVideoPath) && finalLongCues.length > 0) {
          updateLiveExecutionStep(
            'editorial',
            `Đang đối chiếu bản dịch tiếng Việt trực tiếp với âm thanh gốc trước khi xuất video...`,
            56,
          );
          const check = await verifyTranslationAgainstSourceAudioWithGemini({
            videoPath: project.sourceVideoPath,
            hasAudio: sourceProbe?.hasAudio,
            sourceTranscriptZh: verifiedDialogue,
            dialogueCues: finalLongCues,
            shortDialogueCues: finalShortCues,
            targetDurationLongSec: longDurTarget,
            targetDurationShortSec: shortDurTarget,
          });
          project.translationAudit = check.audit;
          if (check.audit.noSpeechVerified) {
            noSpeechVerified = true;
            finalLongCues = [];
            finalShortCues = [];
            finalLongScript = '';
            finalShortScript = '';
            finalHookText = '';
          } else if (check.audit.verified) {
            finalLongCues = check.correctedDialogueCues;
            finalShortCues = check.correctedShortDialogueCues;
            finalLongScript = finalLongCues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
            finalShortScript = finalShortCues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
            finalHookText =
              finalLongCues.map((c) => stripInaudibleMarkersForTTS(c.text)).find((t) => t.length > 0) || '';
          }
          writeJsonToBqiFolder('TRANSLATION', `${project.id}_translation_audit.json`, {
            projectId: project.id,
            audit: project.translationAudit,
            correctedDialogueCues: finalLongCues,
            correctedShortDialogueCues: finalShortCues,
          });
          nexusStorage.appendLog({
            level: check.audit.verified ? 'ai' : 'warn',
            code: 'TRANSLATION_AUDIO_AUDIT',
            agent: 'Kiểm Định Bản Dịch Âm Thanh Gốc',
            message: `${check.audit.verified ? 'Đã đối chiếu' : 'Chưa đối chiếu xong'} (${check.audit.accuracyScore}/100): xóa ${check.audit.removedFabrications.length} câu bịa, sửa ${check.audit.correctedLines.length} câu, đánh dấu ${check.audit.inaudibleCount} đoạn [KHÔNG NGHE RÕ].`,
          });
        } else if (noSpeechVerified) {
          project.translationAudit = {
            verified: true,
            accuracyScore: 100,
            removedFabrications: [],
            correctedLines: [],
            inaudibleCount: 0,
            noSpeechVerified: true,
            notes: 'Video gốc không có lời thoại rõ ràng — không tạo lời dẫn chuyện ngoài nội dung gốc.',
            checkedAt: new Date().toISOString(),
          };
          writeJsonToBqiFolder('TRANSLATION', `${project.id}_translation_audit.json`, {
            projectId: project.id,
            audit: project.translationAudit,
            correctedDialogueCues: [],
            correctedShortDialogueCues: [],
          });
        }

        project.noSpeechVerified = noSpeechVerified;
        project.vnTitle = dualPkg.vnTitle || project.title;
        project.hookText = finalHookText;
        project.vnLongScript = finalLongScript;
        project.vnShortScript = finalShortScript;
        project.longDialogueCues = finalLongCues;
        project.shortDialogueCues = finalShortCues;
        project.longMetadata = dualPkg.longMetadata;
        project.shortMetadata = dualPkg.shortMetadata;

        const finalLongSubs =
          finalLongCues.length > 0
            ? finalLongCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
            : noSpeechVerified
              ? []
              : dualPkg.longSubtitles || [];
        const finalShortSubs =
          finalShortCues.length > 0
            ? finalShortCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
            : noSpeechVerified
              ? []
              : dualPkg.shortSubtitles || [];

        writeSrtFile(`long_${project.id}`, finalLongSubs);
        writeSrtFile(`short_${project.id}`, finalShortSubs);
        project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
        project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');

        syncFileToBqiFolder(longSrtPath, 'TRANSLATION');
        syncFileToBqiFolder(shortSrtPath, 'TRANSLATION');
        writeJsonToBqiFolder('TRANSLATION', `${project.id}_vn_scripts.json`, {
          projectId: project.id,
          vnTitle: project.vnTitle,
          hookText: project.hookText,
          vnLongScript: project.vnLongScript,
          vnShortScript: project.vnShortScript,
          longDialogueCues: project.longDialogueCues,
          shortDialogueCues: project.shortDialogueCues,
          noSpeechVerified: project.noSpeechVerified,
          translationAudit: project.translationAudit,
          longMetadata: project.longMetadata,
          shortMetadata: project.shortMetadata,
          updatedAt: new Date().toISOString(),
        });

        markCheckpoint(project, 'VIETNAMESE_SCRIPT');
        completeJob(
          scriptJob,
          noSpeechVerified
            ? 'Video không có lời thoại rõ ràng — giữ trống thuyết minh để đảm bảo trung thực tuyệt đối.'
            : `Đã dịch & đối chiếu âm thanh gốc: Long (${project.vnLongScript.length} ký tự) & Shorts (${project.vnShortScript.length} ký tự).`,
          tScript,
          { geminiCalls: noSpeechVerified ? 0 : 2 },
        );
        nexusStorage.appendLog({
          level: 'ai',
          code: 'AI_TRANSLATION_COMPLETED',
          agent: 'Editorial & Translation Dept',
          message: noSpeechVerified
            ? `Giữ trống lời thoại cho "${project.vnTitle}" do video gốc không có lời nói rõ ràng.`
            : `Localized & audio-verified "${project.vnTitle}" into faithful 16:9 & 9:16 Vietnamese dialogue.`,
        });
        completeLiveStep(
          'editorial',
          noSpeechVerified
            ? `Video không có lời thoại — không tự bịa lời dẫn.`
            : `Đã dịch & đối chiếu âm thanh gốc cho "${project.vnTitle}".`,
        );
      } catch (err) {
        const category = failJobWithRecoveryPolicy(scriptJob, err, 'SCRIPT_GEN_ERR');
        project.status = category === 'quota_error' ? 'paused_quota' : 'needs_intervention';
        nexusStorage.save();
        throw err;
      }
    }

    // Autonomous guard: never waste minutes & disk rendering undubbed music-only/no-speech videos
    if (project.noSpeechVerified && project.ownerId === 'autonomous_agent') {
      const skipMsg =
        'Video nguồn chỉ có nhạc/hát hoặc không có lời thoại nói chuyện rõ ràng — chế độ tự hành đã dừng trước khâu dựng để chuyển sang video có lời thoại khác.';
      if (trend) {
        trend.filterStatus = 'rejected';
        trend.filterReason = 'Chỉ có giọng hát/nhạc nền hoặc không có lời thoại nói chuyện rõ ràng để thuyết minh.';
      }
      const fileDouyinId = project.sourceVideoPath
        ? path.basename(project.sourceVideoPath).match(/^douyin_([a-zA-Z0-9]+)_/)?.[1]
        : undefined;
      markDouyinIdUsed(trend?.douyinId || fileDouyinId, trend?.id || project.trendId);
      project.status = 'needs_intervention';
      project.updatedAt = new Date().toISOString();
      nexusStorage.appendLog({
        level: 'warn',
        code: 'AUTOPILOT_SKIPPED_NO_SPEECH',
        agent: 'Executive CEO Agent',
        message: `${skipMsg} (${project.title})`,
      });
      nexusStorage.save();
      throw new Error(skipMsg);
    }

    // Step 3: Vietnamese Voice Synthesis (Long & Shorts) (Checkpoint-aware)
    updateLiveExecutionStep(
      'translation_voice',
      `Đang tổng hợp giọng đọc thuyết minh tiếng Việt WAV (hồ sơ ${project.voiceProfile}) cho Long & Shorts...`,
      62,
      { projectTitle: project.vnTitle || project.title },
    );
    const longWavPath = path.join(AUDIO_DIR, `vi_long_${project.id}.wav`);
    const shortWavPath = path.join(AUDIO_DIR, `vi_short_${project.id}.wav`);

    if (
      checkpoints.has('VOICE_GENERATION') &&
      fs.existsSync(longWavPath) &&
      fs.existsSync(shortWavPath) &&
      fs.statSync(longWavPath).size > 1000 &&
      fs.statSync(shortWavPath).size > 1000
    ) {
      completeLiveStep('translation_voice', `Đã tái sử dụng tệp thu âm WAV (${project.voiceProfile}).`);
      nexusStorage.appendLog({
        level: 'info',
        code: 'CHECKPOINT_RESUMED',
        agent: 'Translation & Voice Dept',
        message: `Skipped completed VOICE_GENERATION checkpoint (${project.voiceProfile}).`,
      });
    } else {
      const tVoice = Date.now();
      const voiceJob = createJob(
        project.id,
        'VOICE_GENERATION',
        'Voice Synthesis Agent',
        'translation_voice',
        `Profile: ${project.voiceProfile} (${adaptiveEmotionNote || 'standard'})`,
      );
      voiceJob.status = 'running';
      voiceJob.progress = 68;
      project.status = 'voicing';
      nexusStorage.save();

      try {
        const longNoSpeakable =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnLongScript);
        const shortNoSpeakable =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnShortScript);

        const useTimestampedLongDub =
          !longNoSpeakable &&
          Array.isArray(project.longDialogueCues) &&
          project.longDialogueCues.length >= 1;

        const longVoice = longNoSpeakable
          ? await createSilentWavTrack(`vi_long_${project.id}`, project.longDurationSec || 12)
          : useTimestampedLongDub
            ? await synthesizeTimestampedDialogueTrack({
                cues: project.longDialogueCues || [],
                targetDurationSec: project.longDurationSec || 24,
                voiceProfile: project.voiceProfile as VoiceProfileId,
                outputBasename: `vi_long_${project.id}`,
                emotionNote: adaptiveEmotionNote || undefined,
              })
            : await synthesizeWithProviderFailover({
                text: project.vnLongScript,
                voiceProfile: project.voiceProfile as VoiceProfileId,
                outputBasename: `vi_long_${project.id}`,
                emotionNote: adaptiveEmotionNote || undefined,
                allowSilentIfEmpty: true,
                targetDurationSec: project.longDurationSec || 24,
              });

        const shortVoice = shortNoSpeakable
          ? await createSilentWavTrack(`vi_short_${project.id}`, project.shortDurationSec || 12)
          : Array.isArray(project.shortDialogueCues) && project.shortDialogueCues.length >= 2
            ? await synthesizeTimestampedDialogueTrack({
                cues: project.shortDialogueCues || [],
                targetDurationSec: project.shortDurationSec || 16,
                voiceProfile: project.voiceProfile as VoiceProfileId,
                outputBasename: `vi_short_${project.id}`,
                emotionNote: 'Natural concise Shorts delivery faithful to original dialogue',
              })
            : await synthesizeWithProviderFailover({
                text: project.vnShortScript,
                voiceProfile: project.voiceProfile as VoiceProfileId,
                outputBasename: `vi_short_${project.id}`,
                emotionNote: 'Natural concise Shorts delivery faithful to original dialogue',
                allowSilentIfEmpty: true,
                targetDurationSec: project.shortDurationSec || 16,
              });

        project.longAudioUrl = longVoice.publicUrl;
        project.shortAudioUrl = shortVoice.publicUrl;
        project.ttsProviderUsed = longVoice.providerUsed;

        syncFileToBqiFolder(longVoice.filePath, 'VOICE');
        syncFileToBqiFolder(shortVoice.filePath, 'VOICE');

        upsertProjectAsset(state.assets, {
          id: `asset_aud_l_${project.id}`,
          name: `vi_long_${project.id}.wav`,
          type: 'audio_vi',
          url: longVoice.publicUrl,
          sizeBytes: longVoice.byteLength,
          projectId: project.id,
          createdAt: new Date().toISOString(),
        });
        upsertProjectAsset(state.assets, {
          id: `asset_aud_s_${project.id}`,
          name: `vi_short_${project.id}.wav`,
          type: 'audio_vi',
          url: shortVoice.publicUrl,
          sizeBytes: shortVoice.byteLength,
          projectId: project.id,
          createdAt: new Date().toISOString(),
        });

        markCheckpoint(project, 'VOICE_GENERATION');
        completeJob(
          voiceJob,
          `Synthesized Vietnamese WAV via ${longVoice.providerUsed} (${Math.round((longVoice.byteLength + shortVoice.byteLength) / 1024)} KB).`,
          tVoice,
          {
            geminiCalls: 2,
            ttsChars: project.vnLongScript.length + project.vnShortScript.length,
            diskBytes: longVoice.byteLength + shortVoice.byteLength,
          },
        );
        nexusStorage.appendLog({
          level: 'ai',
          code: 'VI_VOICE_SYNTHESIS',
          agent: 'Translation & Voice Dept',
          message: `Generated Vietnamese TTS audio tracks via ${longVoice.providerUsed} (${project.voiceProfile}).`,
        });
        completeLiveStep('translation_voice', `Đã xuất 2 tệp giọng đọc WAV qua ${longVoice.providerUsed}.`);
      } catch (err) {
        const category = failJobWithRecoveryPolicy(voiceJob, err, 'VOICE_SYNTH_ERR');
        project.status = category === 'quota_error' ? 'paused_quota' : 'needs_intervention';
        nexusStorage.save();
        throw err;
      }
    }

    // Step 4: Dual Independent FFmpeg Renders (Checkpoint-aware)
    updateLiveExecutionStep(
      'production',
      `FFmpeg đang dựng song song Video Dài 16:9 (1080p) & YouTube Shorts 9:16 sạch khung hình (không phụ đề)...`,
      78,
    );
    const expectedLongPath = path.join(RENDERS_DIR, `long_${project.id}.mp4`);
    const expectedShortPath = path.join(RENDERS_DIR, `short_${project.id}.mp4`);
    const expectedLongThumbPath = path.join(THUMBS_DIR, `thumb_long_${project.id}.png`);
    const expectedShortThumbPath = path.join(THUMBS_DIR, `thumb_short_${project.id}.png`);

    let renders: Awaited<ReturnType<typeof renderIndependentDualVideos>>;
    const expectedOutLongPath = path.join(OUTPUT_DIR, `long_${project.id}.mp4`);
    const expectedOutShortPath = path.join(OUTPUT_DIR, `short_${project.id}.mp4`);
    if (
      checkpoints.has('LONG_VIDEO_PRODUCTION') &&
      project.qaResult?.passed !== false &&
      fs.existsSync(expectedLongPath) &&
      fs.existsSync(expectedShortPath) &&
      Boolean(project.audioSeparation)
    ) {
      const mLong = mirrorToOutputDir(expectedLongPath, `long_${project.id}.mp4`);
      const mShort = mirrorToOutputDir(expectedShortPath, `short_${project.id}.mp4`);
      const outLongP = mLong?.serverPath || expectedOutLongPath;
      const outShortP = mShort?.serverPath || expectedOutShortPath;
      const longPlay = await verifyPlayableOutputMp4(outLongP);
      const shortPlay = await verifyPlayableOutputMp4(outShortP);

      project.outputLongPath = outLongP;
      project.outputShortPath = outShortP;
      project.outputLongUrl = `/api/media/output/long_${project.id}.mp4`;
      project.outputShortUrl = `/api/media/output/short_${project.id}.mp4`;
      project.outputLongDownloadUrl = `/api/download/output/long_${project.id}.mp4`;
      project.outputShortDownloadUrl = `/api/download/output/short_${project.id}.mp4`;
      project.outputVerifiedPlayable = longPlay.playable && shortPlay.playable;

      renders = {
        longVideoPath: expectedLongPath,
        shortVideoPath: expectedShortPath,
        outputLongPath: outLongP,
        outputShortPath: outShortP,
        longVideoUrl: project.outputLongUrl,
        shortVideoUrl: project.outputShortUrl,
        outputLongUrl: project.outputLongUrl,
        outputShortUrl: project.outputShortUrl,
        outputLongDownloadUrl: project.outputLongDownloadUrl,
        outputShortDownloadUrl: project.outputShortDownloadUrl,
        outputVerifiedPlayable: project.outputVerifiedPlayable,
        longThumbUrl: fs.existsSync(expectedLongThumbPath)
          ? project.longThumbUrl || `/api/media/thumbs/thumb_long_${project.id}.png`
          : '',
        shortThumbUrl: fs.existsSync(expectedShortThumbPath)
          ? project.shortThumbUrl || `/api/media/thumbs/thumb_short_${project.id}.png`
          : '',
        longDurationSec: project.longDurationSec || Math.round(await getMediaDurationSec(expectedLongPath)),
        shortDurationSec: project.shortDurationSec || Math.round(await getMediaDurationSec(expectedShortPath)),
      };
      completeLiveStep('production', `Đã tái sử dụng 2 bản render Long & Shorts (output/).`);
      nexusStorage.appendLog({
        level: 'info',
        code: 'CHECKPOINT_RESUMED',
        agent: 'Production Department',
        message: `Skipped completed LONG_VIDEO_PRODUCTION checkpoint for "${project.vnTitle}".`,
      });
    } else {
      const tRender = Date.now();
      const renderJob = createJob(
        project.id,
        'LONG_VIDEO_PRODUCTION',
        'FFmpeg Render Engine',
        'production',
        'Separating vocals/BGM, mixing Vietnamese dub, rendering H.264/AAC to output/',
      );
      renderJob.status = 'running';
      renderJob.progress = 80;
      project.status = 'rendering';
      nexusStorage.save();

      try {
        // BQI.P11 Audio Source Separation: DO NOT delete all original audio!
        // Separate character vocals from background music/ambience/SFX bed first.
        updateLiveExecutionStep(
          'production',
          'Đang tách giọng nói tiếng Trung khỏi nhạc nền & hiệu ứng âm thanh gốc (giữ nguyên âm nền)...',
          79,
        );
        const separationReport = await separateVocalsAndBackground({
          sourceVideoPath: project.sourceVideoPath!,
          projectId: project.id,
          dialogueCues: project.longDialogueCues,
        });
        project.audioSeparation = separationReport;
        if (fs.existsSync(separationReport.backgroundBedPath)) {
          syncFileToBqiFolder(separationReport.backgroundBedPath, 'VOICE');
        }
        writeJsonToBqiFolder('VOICE', `${project.id}_audio_separation.json`, separationReport);

        const srcDurationReal = Math.max(5.5, await getMediaDurationSec(silentSourcePath));
        const shortDurationReal = Math.max(5.5, Math.min(58, srcDurationReal));
        const longNoSpeakable =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnLongScript);
        const shortNoSpeakable =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnShortScript);

        updateLiveExecutionStep(
          'production',
          'Đang phối trộn giọng thuyết minh tiếng Việt với nhạc nền & hiệu ứng âm thanh gốc...',
          82,
        );
        const mixedLong = await mixVietnameseVoiceWithBackgroundBed({
          backgroundBedPath: separationReport.backgroundBedPath,
          vietnameseVoiceWavPath: longWavPath,
          targetDurationSec: srcDurationReal,
          voiceSpeed: project.voiceSpeed,
          outputBasename: `mixed_vi_long_${project.id}`,
          hasVietnameseSpeech: !longNoSpeakable,
        });
        const mixedShort = await mixVietnameseVoiceWithBackgroundBed({
          backgroundBedPath: separationReport.backgroundBedPath,
          vietnameseVoiceWavPath: shortWavPath,
          targetDurationSec: shortDurationReal,
          voiceSpeed: project.voiceSpeed,
          outputBasename: `mixed_vi_short_${project.id}`,
          hasVietnameseSpeech: !shortNoSpeakable,
        });

        renders = await renderIndependentDualVideos({
          projectId: project.id,
          silentSourceVideoPath: silentSourcePath,
          longAudioWavPath: mixedLong.filePath,
          shortAudioWavPath: mixedShort.filePath,
          longSrtPath,
          shortSrtPath,
          voiceSpeed: project.voiceSpeed,
          audioAlreadyMixed: true,
          allowSilentAudio: separationReport.method === 'no_audio_source',
        });

        project.longVideoUrl = renders.outputLongUrl;
        project.shortVideoUrl = renders.outputShortUrl;
        project.outputLongPath = renders.outputLongPath;
        project.outputShortPath = renders.outputShortPath;
        project.outputLongUrl = renders.outputLongUrl;
        project.outputShortUrl = renders.outputShortUrl;
        project.outputLongDownloadUrl = renders.outputLongDownloadUrl;
        project.outputShortDownloadUrl = renders.outputShortDownloadUrl;
        project.outputVerifiedPlayable = renders.outputVerifiedPlayable;
        project.longThumbUrl = renders.longThumbUrl;
        project.shortThumbUrl = renders.shortThumbUrl;
        project.longDurationSec = Math.round(renders.longDurationSec);
        project.shortDurationSec = Math.round(renders.shortDurationSec);
        if (fs.existsSync(longSrtPath)) project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
        if (fs.existsSync(shortSrtPath)) project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');

        const longBytes = fs.statSync(renders.longVideoPath).size;
        const shortBytes = fs.statSync(renders.shortVideoPath).size;
        const groupInfo = resolveContentGroup(
          project.detectedGenre || trend?.category,
          project.vnTitle || project.title,
          Boolean(project.episodeNumber || epParsed.isEpisodic),
        );
        project.contentGroup = groupInfo.label;

        // Mirror final renders and grouped folders into BQI_P11/
        syncFileToBqiFolder(renders.longVideoPath, 'FINAL_LONG');
        syncFileToBqiFolder(renders.shortVideoPath, 'FINAL_SHORTS');
        const groupedLong = syncGroupedVideoToBqiFolder(renders.longVideoPath, groupInfo.slug, 'Long_Videos');
        const groupedShort = syncGroupedVideoToBqiFolder(renders.shortVideoPath, groupInfo.slug, 'Shorts');
        if (fs.existsSync(expectedLongThumbPath)) syncFileToBqiFolder(expectedLongThumbPath, 'FINAL_LONG');
        if (fs.existsSync(expectedShortThumbPath)) syncFileToBqiFolder(expectedShortThumbPath, 'FINAL_SHORTS');
        syncFileToBqiFolder(longSrtPath, 'TRANSLATION');
        syncFileToBqiFolder(shortSrtPath, 'TRANSLATION');
        writeJsonToBqiFolder('EDITING', `${project.id}_editing_project.json`, {
          projectId: project.id,
          contentGroup: groupInfo.label,
          contentGroupSlug: groupInfo.slug,
          episodeNumber: project.episodeNumber,
          sourceVideoPath: project.sourceVideoPath,
          silentSourcePath,
          longVideoPath: path.join(BQI_FOLDERS.FINAL_LONG, `long_${project.id}.mp4`),
          shortVideoPath: path.join(BQI_FOLDERS.FINAL_SHORTS, `short_${project.id}.mp4`),
          groupedLongPath: groupedLong.serverPath,
          groupedShortPath: groupedShort.serverPath,
          voiceProfile: project.voiceProfile,
          voiceSpeed: project.voiceSpeed,
          scenePlan: project.scenePlan,
          renderedAt: new Date().toISOString(),
        });

        if (trend) {
          trend.contentGroup = groupInfo.label;
          upsertSeriesWatchlistFromTrend(trend);
        }

        upsertProjectAsset(state.assets, {
          id: `asset_vid_l_${project.id}`,
          name: `long_${project.id}.mp4`,
          type: 'long_render',
          url: renders.longVideoUrl,
          sizeBytes: longBytes,
          durationSec: renders.longDurationSec,
          projectId: project.id,
          contentGroup: groupInfo.label,
          createdAt: new Date().toISOString(),
        });
        upsertProjectAsset(state.assets, {
          id: `asset_vid_s_${project.id}`,
          name: `short_${project.id}.mp4`,
          type: 'short_render',
          url: renders.shortVideoUrl,
          sizeBytes: shortBytes,
          durationSec: renders.shortDurationSec,
          projectId: project.id,
          contentGroup: groupInfo.label,
          createdAt: new Date().toISOString(),
        });

        markCheckpoint(project, 'LONG_VIDEO_PRODUCTION');
        completeJob(
          renderJob,
          `Video Dài ${renders.longDurationSec}s (1920x1080) & Shorts ${renders.shortDurationSec}s (1080x1920) · Nhóm: ${groupInfo.label}`,
          tRender,
          { diskBytes: longBytes + shortBytes },
        );
        completeLiveStep(
          'production',
          `Đã dựng 16:9 (${renders.longDurationSec}s) & Shorts 9:16 (${renders.shortDurationSec}s) · Nhóm: ${groupInfo.label}.`,
        );
      } catch (err) {
        const category = failJobWithRecoveryPolicy(renderJob, err, 'FFMPEG_RENDER_ERR');
        project.status = category === 'quota_error' ? 'paused_quota' : 'needs_intervention';
        nexusStorage.save();
        throw err;
      }
    }

    // Step 5: 5-Level Multi-Layer Quality Assurance + Bounded Self-Repair Routing
    updateLiveExecutionStep(
      'qa',
      `FFprobe đang kiểm định 5 tầng (độ phân giải, khung hình đen, âm lượng -dB, khung hình sạch không phụ đề & 0% audio gốc)...`,
      90,
    );
    const tQa = Date.now();
    const qaJob = createJob(project.id, 'QUALITY_ASSURANCE', 'QA Auditor Agent', 'qa', 'Running 5-level video/audio/visual/content/acceptance QA');
    qaJob.status = 'running';
    qaJob.progress = 94;
    project.status = 'qa_review';
    nexusStorage.save();

    let qaResult = await runQualityAssuranceAudit({
      longVideoPath: renders.longVideoPath,
      shortVideoPath: renders.shortVideoPath,
      originalAudioPurged: project.originalAudioPurged,
      longSrtContent: project.longSubtitles,
      shortSrtContent: project.shortSubtitles,
      hookText: project.hookText,
      longScript: project.vnLongScript,
      shortScript: project.vnShortScript,
      scenePlan: project.scenePlan,
      noSpeechVerified: Boolean(project.noSpeechVerified),
      audioSeparation: project.audioSeparation,
    });

    if (!qaResult.passed && qaResult.routedDepartment) {
      const firstIssues = [...qaResult.issues];
      nexusStorage.appendLog({
        level: 'warn',
        code: 'QA_REPAIR_ROUTED',
        agent: 'Executive CEO Agent',
        message: `QA routed failed output back to ${qaResult.routedDepartment} for bounded self-repair.`,
      });

      try {
        const prevLongScript = project.vnLongScript;
        const prevShortScript = project.vnShortScript;

        if (qaResult.routedDepartment === 'editorial') {
          const verifiedDialogueForQa =
            !isCaptionLikeTranscript(project.sourceTranscriptZh, project.title) &&
            !isCaptionLikeTranscript(project.sourceTranscriptZh, trend?.title)
              ? project.sourceTranscriptZh
              : '[NO_SPEECH]';

          const repairedPkg = await buildVietnameseDualScriptsWithGemini({
            sourceTitle: project.title,
            sourceCategory: project.detectedGenre || trend?.category || 'Giải trí viral',
            chineseTranscript: verifiedDialogueForQa,
            targetDurationLongSec: Math.max(6, project.longDurationSec || 24),
            targetDurationShortSec: Math.max(6, Math.min(48, project.shortDurationSec || 16)),
            feedbackNote: `QA repair required: ${firstIssues.join('; ')}. Keep faithful strictly to character dialogue (DO NOT fabricate lines or narrator text), preserve [KHÔNG NGHE RÕ], and ensure SRT timestamps fit within duration.`,
          });
          project.vnTitle = repairedPkg.vnTitle || project.vnTitle;
          project.hookText = repairedPkg.hookText || '';
          project.vnLongScript = repairedPkg.longScript || '';
          project.vnShortScript = repairedPkg.shortScript || '';
          project.longDialogueCues = repairedPkg.dialogueCues || [];
          project.shortDialogueCues = repairedPkg.shortDialogueCues || [];
          project.noSpeechVerified =
            isNoSpeechTranscript(verifiedDialogueForQa) ||
            (project.longDialogueCues.length === 0 && isAllInaudibleOrNoSpeech(project.vnLongScript));
          project.longMetadata = repairedPkg.longMetadata || project.longMetadata;
          project.shortMetadata = repairedPkg.shortMetadata || project.shortMetadata;

          writeSrtFile(`long_${project.id}`, repairedPkg.longSubtitles || []);
          writeSrtFile(`short_${project.id}`, repairedPkg.shortSubtitles || []);
          project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
          project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');
        }

        const scriptsChanged =
          project.vnLongScript !== prevLongScript || project.vnShortScript !== prevShortScript;
        if (qaResult.routedDepartment === 'translation_voice' || scriptsChanged) {
          const healLongSilent =
            Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnLongScript);
          const healShortSilent =
            Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnShortScript);

          const healedLong = healLongSilent
            ? await createSilentWavTrack(`vi_long_${project.id}`, project.longDurationSec || 12)
            : Array.isArray(project.longDialogueCues) && project.longDialogueCues.length >= 1
              ? await synthesizeTimestampedDialogueTrack({
                  cues: project.longDialogueCues || [],
                  targetDurationSec: project.longDurationSec || 24,
                  voiceProfile: project.voiceProfile as VoiceProfileId,
                  outputBasename: `vi_long_${project.id}`,
                  emotionNote: adaptiveEmotionNote || undefined,
                })
              : await synthesizeWithProviderFailover({
                  text: project.vnLongScript,
                  voiceProfile: project.voiceProfile as VoiceProfileId,
                  outputBasename: `vi_long_${project.id}`,
                  emotionNote: adaptiveEmotionNote || undefined,
                  allowSilentIfEmpty: true,
                  targetDurationSec: project.longDurationSec || 24,
                });
          const healedShort = healShortSilent
            ? await createSilentWavTrack(`vi_short_${project.id}`, project.shortDurationSec || 12)
            : Array.isArray(project.shortDialogueCues) && project.shortDialogueCues.length >= 2
              ? await synthesizeTimestampedDialogueTrack({
                  cues: project.shortDialogueCues || [],
                  targetDurationSec: project.shortDurationSec || 16,
                  voiceProfile: project.voiceProfile as VoiceProfileId,
                  outputBasename: `vi_short_${project.id}`,
                  emotionNote: 'Natural concise Shorts delivery faithful to original dialogue',
                })
              : await synthesizeWithProviderFailover({
                  text: project.vnShortScript,
                  voiceProfile: project.voiceProfile as VoiceProfileId,
                  outputBasename: `vi_short_${project.id}`,
                  emotionNote: 'Natural concise Shorts delivery faithful to original dialogue',
                  allowSilentIfEmpty: true,
                  targetDurationSec: project.shortDurationSec || 16,
                });
          project.longAudioUrl = healedLong.publicUrl;
          project.shortAudioUrl = healedShort.publicUrl;
          project.ttsProviderUsed = healedLong.providerUsed;
          syncFileToBqiFolder(healedLong.filePath, 'VOICE');
          syncFileToBqiFolder(healedShort.filePath, 'VOICE');
        }

        const healSep =
          project.audioSeparation && fs.existsSync(project.audioSeparation.backgroundBedPath)
            ? project.audioSeparation
            : await separateVocalsAndBackground({
                sourceVideoPath: project.sourceVideoPath!,
                projectId: project.id,
                dialogueCues: project.longDialogueCues,
              });
        project.audioSeparation = healSep;
        const healSrcDur = Math.max(5.5, await getMediaDurationSec(silentSourcePath));
        const healShortDur = Math.max(5.5, Math.min(58, healSrcDur));
        const healLongSilentFlag =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnLongScript);
        const healShortSilentFlag =
          Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnShortScript);

        const healedMixLong = await mixVietnameseVoiceWithBackgroundBed({
          backgroundBedPath: healSep.backgroundBedPath,
          vietnameseVoiceWavPath: longWavPath,
          targetDurationSec: healSrcDur,
          voiceSpeed: project.voiceSpeed,
          outputBasename: `mixed_vi_long_${project.id}`,
          hasVietnameseSpeech: !healLongSilentFlag,
        });
        const healedMixShort = await mixVietnameseVoiceWithBackgroundBed({
          backgroundBedPath: healSep.backgroundBedPath,
          vietnameseVoiceWavPath: shortWavPath,
          targetDurationSec: healShortDur,
          voiceSpeed: project.voiceSpeed,
          outputBasename: `mixed_vi_short_${project.id}`,
          hasVietnameseSpeech: !healShortSilentFlag,
        });

        renders = await renderIndependentDualVideos({
          projectId: project.id,
          silentSourceVideoPath: silentSourcePath,
          longAudioWavPath: healedMixLong.filePath,
          shortAudioWavPath: healedMixShort.filePath,
          longSrtPath,
          shortSrtPath,
          voiceSpeed: project.voiceSpeed,
          audioAlreadyMixed: true,
        });

        project.longVideoUrl = renders.outputLongUrl;
        project.shortVideoUrl = renders.outputShortUrl;
        project.outputLongPath = renders.outputLongPath;
        project.outputShortPath = renders.outputShortPath;
        project.outputLongUrl = renders.outputLongUrl;
        project.outputShortUrl = renders.outputShortUrl;
        project.outputLongDownloadUrl = renders.outputLongDownloadUrl;
        project.outputShortDownloadUrl = renders.outputShortDownloadUrl;
        project.outputVerifiedPlayable = renders.outputVerifiedPlayable;
        project.longThumbUrl = renders.longThumbUrl;
        project.shortThumbUrl = renders.shortThumbUrl;
        project.longDurationSec = Math.round(renders.longDurationSec);
        project.shortDurationSec = Math.round(renders.shortDurationSec);
        if (fs.existsSync(longSrtPath)) {
          project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
          syncFileToBqiFolder(longSrtPath, 'TRANSLATION');
        }
        if (fs.existsSync(shortSrtPath)) {
          project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');
          syncFileToBqiFolder(shortSrtPath, 'TRANSLATION');
        }
        syncFileToBqiFolder(renders.longVideoPath, 'FINAL_LONG');
        syncFileToBqiFolder(renders.shortVideoPath, 'FINAL_SHORTS');

        qaResult = await runQualityAssuranceAudit({
          longVideoPath: renders.longVideoPath,
          shortVideoPath: renders.shortVideoPath,
          originalAudioPurged: project.originalAudioPurged,
          longSrtContent: project.longSubtitles,
          shortSrtContent: project.shortSubtitles,
          hookText: project.hookText,
          longScript: project.vnLongScript,
          shortScript: project.vnShortScript,
          scenePlan: project.scenePlan,
          noSpeechVerified: Boolean(project.noSpeechVerified),
          audioSeparation: project.audioSeparation,
          repairedFromIssues: firstIssues,
        });

        if (qaResult.passed) {
          state.quota.autoHealedCount += 1;
        }
      } catch {
        // Keep original failure for dead-letter triage
      }
    }

    project.qaResult = qaResult;

    if (!qaResult.passed) {
      // Clear stale checkpoints for the routed department so retries do not reuse failing artifacts forever
      const toInvalidate = new Set<PipelineStage>();
      if (qaResult.routedDepartment === 'editorial') {
        toInvalidate.add('VIETNAMESE_SCRIPT');
        toInvalidate.add('VOICE_GENERATION');
        toInvalidate.add('LONG_VIDEO_PRODUCTION');
      } else if (qaResult.routedDepartment === 'translation_voice') {
        toInvalidate.add('VOICE_GENERATION');
        toInvalidate.add('LONG_VIDEO_PRODUCTION');
      } else if (qaResult.routedDepartment === 'production') {
        toInvalidate.add('LONG_VIDEO_PRODUCTION');
      }
      if (toInvalidate.size > 0) {
        project.completedStages = (project.completedStages || []).filter((st) => !toInvalidate.has(st));
      }
      failJobWithRecoveryPolicy(qaJob, new Error(`QA Failed: ${qaResult.issues.join('; ')}`), 'QA_STREAM_FAILURE');
      project.status = 'needs_intervention';
      nexusStorage.save();
      throw new Error(`QA Failed: ${qaResult.issues.join('; ')}`);
    }

    markCheckpoint(project, 'QUALITY_ASSURANCE');
    completeJob(qaJob, 'Passed 5-level file, audio, visual, content, and final acceptance checks.', tQa);
    completeLiveStep('qa', 'Đạt chuẩn kiểm định QA 5 tầng (16:9 + 9:16 + 0% audio gốc).');

    // Step 6: Compliance Final Gate & Schedule Preparation (Zero-Cost = $0.000 on free-tier)
    project.status = 'ready_to_publish';
    reconcileSupersededJobsForProject(project.id);
    project.estimatedCostUsd =
      state.settings.costPolicy === 'free_services_first'
        ? 0
        : Number((project.estimatedCostUsd + 0.045).toFixed(3));
    project.updatedAt = new Date().toISOString();

    if (options.autoScheduleYouTube) {
      updateLiveExecutionStep('publishing', 'Đang tạo lịch xuất bản YouTube (Long 16:9 + Shorts 9:16)...', 95);
      ensureSchedulesForProject(project);
      completeLiveStep('publishing', 'Đã lên lịch xuất bản Long & Shorts trên hàng đợi YouTube.');
    }

    nexusStorage.save();
    if (ownsLiveExecution) {
      finishLiveExecution(
        `Hoàn tất sản xuất & kiểm định QA 5 tầng cho "${project.vnTitle || project.title}".`,
        project.id,
        project.vnTitle || project.title,
      );
    }
    return project;
  } catch (err) {
    if (ownsLiveExecution) {
      failLiveExecution(err instanceof Error ? err.message : String(err));
    }
    throw err;
  } finally {
    activeProjectRuns.delete(projectId);
  }
}

export function retryDeadLetterJob(jobId: string): PipelineJobItem {
  const state = nexusStorage.getState();
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) {
    throw new Error('Job not found.');
  }
  job.status = 'queued';
  job.isDeadLetter = false;
  job.retryCount = 0;
  job.errorCode = undefined;
  job.errorDescription = undefined;
  job.updatedAt = new Date().toISOString();

  const project = state.projects.find((p) => p.id === job.projectId);
  if (project && (project.status === 'needs_intervention' || project.status === 'paused_quota')) {
    project.status = 'queued';
    project.updatedAt = new Date().toISOString();
  }

  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'info',
    code: 'DLQ_JOB_REQUEUED',
    agent: 'Executive CEO Agent',
    message: `Re-queued dead-letter job ${job.id} (${job.stage}) from saved checkpoint.`,
  });
  return job;
}

function pickNextAvailableSlotIso(
  existingSchedules: PublishScheduleItem[],
  format: 'long' | 'short',
  targetHourLocal: number,
  targetMinute: number,
  dailyCap: number,
): string {
  const cap = Math.max(1, dailyCap || 1);
  const candidate = new Date(Date.now() + 2 * 3600_000);
  candidate.setUTCHours((targetHourLocal - 7 + 24) % 24, targetMinute, 0, 0);
  if (candidate.getTime() < Date.now() + 300_000) {
    candidate.setDate(candidate.getDate() + 1);
  }

  for (let i = 0; i < 365; i++) {
    const dayKey = candidate.toISOString().slice(0, 10);
    const sameDayCount = existingSchedules.filter(
      (s) =>
        s.format === format &&
        s.status !== 'failed' &&
        s.scheduledAtIso.slice(0, 10) === dayKey,
    ).length;
    if (sameDayCount < cap) {
      break;
    }
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.toISOString();
}

export function ensureSchedulesForProject(project: ProductionProjectItem): PublishScheduleItem[] {
  const state = nexusStorage.getState();
  const settings = state.settings;
  const created: PublishScheduleItem[] = [];

  const existingLong = state.schedules.find((s) => s.projectId === project.id && s.format === 'long');
  if (!existingLong) {
    const scheduledAtIso = pickNextAvailableSlotIso(
      state.schedules,
      'long',
      settings.longPublishHour,
      0,
      settings.dailyLongCount,
    );

    const slot: PublishScheduleItem = {
      id: `sched_long_${project.id}`,
      projectId: project.id,
      format: 'long',
      title: project.longMetadata?.title || project.vnTitle || project.title,
      description: project.longMetadata?.description || project.vnLongScript,
      hashtags: (project.longMetadata?.hashtags || ['#PhimNgan', '#ChuyenKe', '#BQINexus']).join(' '),
      playlistId: '',
      scheduledAtIso,
      timezone: settings.timezone,
      status: 'queued',
      uploadAttempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.schedules.unshift(slot);
    created.push(slot);
  }

  const existingShort = state.schedules.find((s) => s.projectId === project.id && s.format === 'short');
  if (!existingShort) {
    const scheduledAtIso = pickNextAvailableSlotIso(
      state.schedules,
      'short',
      settings.shortPublishHour,
      30,
      settings.dailyShortCount,
    );

    const slot: PublishScheduleItem = {
      id: `sched_short_${project.id}`,
      projectId: project.id,
      format: 'short',
      title: project.shortMetadata?.title || `${project.vnTitle || project.title} #Shorts`,
      description: project.shortMetadata?.description || project.vnShortScript,
      hashtags: (project.shortMetadata?.hashtags || ['#Shorts', '#ViralVN', '#BQINexus']).join(' '),
      playlistId: '',
      scheduledAtIso,
      timezone: settings.timezone,
      status: 'queued',
      uploadAttempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.schedules.unshift(slot);
    created.push(slot);
  }

  if (settings.requirePublishApproval === false) {
    project.status = 'scheduled';
  } else if (project.status !== 'published' && project.status !== 'scheduled') {
    project.status = 'ready_to_publish';
  }
  project.updatedAt = new Date().toISOString();
  nexusStorage.save();
  return created;
}

export async function publishScheduleToYouTube(
  scheduleId: string,
  accessToken: string,
  publishImmediately = false,
): Promise<PublishScheduleItem> {
  const state = nexusStorage.getState();
  const schedule = state.schedules.find((s) => s.id === scheduleId);
  if (!schedule) throw new Error('Schedule slot not found.');
  if (schedule.youtubeVideoId) {
    throw new Error(`Duplicate upload prevented: Video already uploaded (${schedule.youtubeVideoId}).`);
  }

  const project = state.projects.find((p) => p.id === schedule.projectId);
  if (!project) throw new Error('Associated production project not found.');

  if (!project.qaResult?.passed || !project.originalAudioPurged) {
    throw new Error('QA Gate: Video must pass FFprobe QA & original audio purge before YouTube upload.');
  }

  if (!hasAvailableQuota(1600)) {
    schedule.status = 'quota_paused';
    schedule.lastError = 'YouTube daily quota paused; queued for automatic resumption.';
    schedule.updatedAt = new Date().toISOString();
    nexusStorage.save();
    throw new Error(schedule.lastError);
  }

  const filename = schedule.format === 'long' ? `long_${project.id}.mp4` : `short_${project.id}.mp4`;
  const filePath = path.join(RENDERS_DIR, filename);

  schedule.status = 'uploading';
  schedule.uploadAttempts += 1;
  schedule.updatedAt = new Date().toISOString();
  nexusStorage.save();

  nexusStorage.appendLog({
    level: 'info',
    code: 'YOUTUBE_UPLOAD_QUEUE',
    agent: 'Publishing Department',
    message: `Uploading ${schedule.format.toUpperCase()} "${schedule.title}" to YouTube Data API v3...`,
  });

  if (!publishImmediately) {
    const parsedSchedMs = Date.parse(schedule.scheduledAtIso);
    const minFutureMs = Date.now() + 10 * 60_000;
    if (!Number.isFinite(parsedSchedMs) || parsedSchedMs < minFutureMs) {
      const nextSlotIso = pickNextAvailableSlotIso(
        state.schedules.filter((s) => s.id !== schedule.id),
        schedule.format,
        schedule.format === 'long' ? state.settings.longPublishHour : state.settings.shortPublishHour,
        schedule.format === 'long' ? 0 : 30,
        schedule.format === 'long' ? state.settings.dailyLongCount : state.settings.dailyShortCount,
      );
      const safeFutureIso =
        Date.parse(nextSlotIso) >= Date.now() + 15 * 60_000
          ? nextSlotIso
          : new Date(Date.now() + 2 * 3600_000).toISOString();
      schedule.scheduledAtIso = safeFutureIso;
      schedule.updatedAt = new Date().toISOString();
      nexusStorage.save();
      nexusStorage.appendLog({
        level: 'warn',
        code: 'YOUTUBE_SCHEDULE_SHIFTED',
        agent: 'Publishing Department',
        message: `Lịch hẹn giờ cũ đã qua (${schedule.id}), tự động dời sang slot hợp lệ tiếp theo (${safeFutureIso}) trước khi gửi YouTube.`,
      });
    }
  }

  try {
    const tags = schedule.hashtags
      .split(/[\s,]+/)
      .map((t) => t.replace(/^#/, '').trim())
      .filter(Boolean);

    const res = await uploadVideoToYouTube({
      accessToken,
      filePath,
      title: schedule.title,
      description: `${schedule.description}\n\n${schedule.hashtags}`,
      tags,
      publishAtIso: publishImmediately ? undefined : schedule.scheduledAtIso,
      playlistId: schedule.playlistId || undefined,
      existingUploadUri: schedule.resumableUploadUri,
      onSessionCreated: (uploadUri) => {
        schedule.resumableUploadUri = uploadUri;
        schedule.updatedAt = new Date().toISOString();
        nexusStorage.save();
      },
    });

    schedule.youtubeVideoId = res.youtubeVideoId;
    schedule.youtubeUrl = res.youtubeUrl;
    schedule.resumableUploadUri = undefined;
    schedule.processingStatus = res.processingStatus;
    schedule.status = publishImmediately ? 'published' : 'scheduled';
    schedule.lastError = undefined;
    schedule.updatedAt = new Date().toISOString();

    if (schedule.format === 'long') {
      project.youtubeLongId = res.youtubeVideoId;
      project.youtubeLongUrl = res.youtubeUrl;
    } else {
      project.youtubeShortId = res.youtubeVideoId;
      project.youtubeShortUrl = res.youtubeUrl;
    }
    if (publishImmediately) {
      project.status = 'published';
    } else if (project.status !== 'published') {
      project.status = 'scheduled';
    }
    project.updatedAt = new Date().toISOString();

    const trend = state.trends.find((t) => t.id === project.trendId);
    state.reports.unshift({
      id: `rep_${schedule.id}`,
      projectId: project.id,
      title: schedule.title,
      douyinSource: trend?.title || project.title,
      producedAt: project.createdAt,
      publishedAt: publishImmediately ? new Date().toISOString() : schedule.scheduledAtIso,
      youtubeVideoId: res.youtubeVideoId,
      youtubeUrl: res.youtubeUrl,
      durationSec: schedule.format === 'long' ? project.longDurationSec : project.shortDurationSec,
      format: schedule.format,
      voiceProfile: project.voiceProfile,
      processingStatus: res.processingStatus,
      dataStatus: 'awaiting_youtube_data',
      views: null,
      likes: null,
      comments: null,
      shares: null,
      ctrPct: null,
      avgViewDurationSec: null,
      retentionPct: null,
      subscribersGained: null,
      estimatedCostUsd: project.estimatedCostUsd,
      performanceVerdict: 'Đã tải lên YouTube thành công. Đang chờ YouTube Analytics cập nhật số liệu thực tế.',
      nextContentRecommendation: 'Theo dõi retention 24 giờ đầu trước khi nhân bản chủ đề tương tự.',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    writeJsonToBqiFolder('UPLOAD_HISTORY', `upload_${schedule.id}.json`, {
      scheduleId: schedule.id,
      projectId: project.id,
      format: schedule.format,
      title: schedule.title,
      youtubeVideoId: res.youtubeVideoId,
      youtubeUrl: res.youtubeUrl,
      status: schedule.status,
      scheduledAtIso: schedule.scheduledAtIso,
      uploadedAt: new Date().toISOString(),
    });

    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'success',
      code: 'YOUTUBE_UPLOAD_CONFIRMED',
      agent: 'Publishing Department',
      message: `YouTube confirmed video ID ${res.youtubeVideoId} (${schedule.status}).`,
    });

    return schedule;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    schedule.status = msg.includes('QUOTA') ? 'quota_paused' : 'failed';
    schedule.lastError = msg;
    schedule.updatedAt = new Date().toISOString();
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'error',
      code: 'YOUTUBE_UPLOAD_ERROR',
      agent: 'Publishing Department',
      message: msg,
    });
    throw err;
  }
}

export async function syncReportMetricsFromYouTube(reportId: string, accessToken: string): Promise<void> {
  const state = nexusStorage.getState();
  const report = state.reports.find((r) => r.id === reportId);
  if (!report || !report.youtubeVideoId) {
    throw new Error('Report or YouTube Video ID not found.');
  }

  const metrics = await fetchYouTubeVideoMetrics(accessToken, report.youtubeVideoId);
  report.processingStatus = metrics.processingStatus;
  report.dataStatus = metrics.dataStatus;
  report.views = metrics.views;
  report.likes = metrics.likes;
  report.comments = metrics.comments;
  report.shares = metrics.shares;
  report.avgViewDurationSec = metrics.avgViewDurationSec;
  report.subscribersGained = metrics.subscribersGained;

  if (metrics.avgViewDurationSec !== null && report.durationSec > 0) {
    report.retentionPct = Number(
      Math.min(100, (metrics.avgViewDurationSec / report.durationSec) * 100).toFixed(1),
    );
  }

  const insight = await generatePerformanceInsightWithGemini({
    title: report.title,
    format: report.format,
    views: report.views,
    likes: report.likes,
    comments: report.comments,
    retentionPct: report.retentionPct,
  });
  report.performanceVerdict = insight.verdict;
  report.nextContentRecommendation = insight.recommendation;
  report.updatedAt = new Date().toISOString();

  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'ai',
    code: 'ANALYTICS_SYNC_COMPLETE',
    agent: 'Analytics Department',
    message: `Synced YouTube metrics for ${report.youtubeVideoId} (${metrics.dataStatus}).`,
  });
}

export async function runSelfHealingDiagnostics(youtubeAccessToken?: string): Promise<SelfHealingCheck[]> {
  const checks: SelfHealingCheck[] = [];
  const now = new Date().toISOString();
  const state = nexusStorage.getState();
  const resourceSnap = getResourceManagerSnapshot();

  // 1. Frontend Build / Bundle Check
  const hasFrontend =
    fs.existsSync(path.resolve(process.cwd(), 'index.html')) ||
    fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
  checks.push({
    component: 'Frontend (React + Three.js UI)',
    status: hasFrontend ? 'healthy' : 'error',
    errorCategory: hasFrontend ? undefined : 'configuration_error',
    latencyMs: 1,
    detail: hasFrontend ? 'Frontend entry & spatial shell verified.' : 'Frontend index entry missing.',
    checkedAt: now,
  });

  // 2. Backend Process & API Health
  checks.push({
    component: 'Backend (Node.js REST API)',
    status: 'healthy',
    latencyMs: 1,
    detail: `Express server online (RSS ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB).`,
    checkedAt: now,
  });

  // 3. Database & Firebase Config Check
  const hasFirebaseCfg = fs.existsSync(path.resolve(process.cwd(), 'firebase-applet-config.json'));
  checks.push({
    component: 'Database (Firestore & State)',
    status: hasFirebaseCfg && fs.existsSync(DATA_ROOT) ? 'healthy' : 'error',
    errorCategory: hasFirebaseCfg ? undefined : 'configuration_error',
    latencyMs: 1,
    detail: hasFirebaseCfg
      ? `Firebase config active & atomic state durable at ${DATA_ROOT}.`
      : 'firebase-applet-config.json missing.',
    checkedAt: now,
  });

  // 4. Gemini API Secret & Free-Tier Check
  const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  const geminiExhausted = resourceSnap.geminiCallsToday >= resourceSnap.geminiDailyFreeLimit;
  checks.push({
    component: 'Gemini API (Free-Tier First)',
    status: !hasGemini ? 'error' : geminiExhausted ? 'degraded' : 'healthy',
    errorCategory: !hasGemini ? 'configuration_error' : geminiExhausted ? 'quota_error' : undefined,
    latencyMs: 1,
    detail: !hasGemini
      ? 'GEMINI_API_KEY missing in Secrets panel.'
      : `Free-tier usage ${resourceSnap.geminiCallsToday}/${resourceSnap.geminiDailyFreeLimit} calls today.`,
    checkedAt: now,
  });

  // 5. Background Workers Check
  checks.push({
    component: 'Workers (Autonomous Loop)',
    status: 'healthy',
    latencyMs: 1,
    detail: workerBusy
      ? `Worker active (${activeProjectRuns.size} project running).`
      : state.settings.autoPipelineEnabled
        ? 'Autonomous 15s background worker armed and idle.'
        : 'Manual trigger mode (enable Autonomous Worker in Settings).',
    checkedAt: now,
  });

  // 6. Storage & Disk Soft Limit Check
  const storageOver = resourceSnap.storageUsedBytes >= resourceSnap.storageSoftLimitBytes;
  checks.push({
    component: 'Storage (Local Media Vault)',
    status: storageOver ? 'degraded' : 'healthy',
    errorCategory: storageOver ? 'resource_exhaustion' : undefined,
    latencyMs: 2,
    detail: `${(resourceSnap.storageUsedBytes / (1024 * 1024)).toFixed(2)} MB / ${(resourceSnap.storageSoftLimitBytes / (1024 * 1024)).toFixed(0)} MB soft limit.`,
    checkedAt: now,
  });

  // 7. FFmpeg & FFprobe Check
  const tFfmpeg = Date.now();
  try {
    await execFileAsync('ffmpeg', ['-version']);
    await execFileAsync('ffprobe', ['-version']);
    checks.push({
      component: 'FFmpeg & FFprobe Engine',
      status: 'healthy',
      latencyMs: Date.now() - tFfmpeg,
      detail: 'ffmpeg & ffprobe responsive for audio purge, 16:9 / 9:16 renders & blackdetect QA.',
      checkedAt: now,
    });
  } catch (err) {
    checks.push({
      component: 'FFmpeg & FFprobe Engine',
      status: 'error',
      errorCategory: 'media_processing_error',
      latencyMs: Date.now() - tFfmpeg,
      detail: err instanceof Error ? err.message : 'FFmpeg unavailable',
      checkedAt: now,
    });
  }

  // 8. Persistent Queue & Self-Healing Recovery Check
  let remediation = '';
  const dueResumedCount = resumeDueRetryingJobs();
  if (dueResumedCount > 0) {
    remediation = `Re-queued ${dueResumedCount} retrying job(s) after backoff.`;
  }

  const resumedPaused = resumePausedJobsIfQuotaRecovered();
  if (resumedPaused > 0) {
    state.quota.autoHealedCount += resumedPaused;
    remediation = `${remediation ? `${remediation} ` : ''}Resumed ${resumedPaused} quota-paused job(s).`;
  }

  const dlqCount = state.jobs.filter((j) => j.status === 'dead_letter' || j.isDeadLetter).length;
  checks.push({
    component: 'Queue (Persistent & DLQ)',
    status: dlqCount > 0 ? 'degraded' : 'healthy',
    errorCategory: dlqCount > 0 ? 'permanent_integration_error' : undefined,
    latencyMs: 2,
    detail: `${state.jobs.length} total job(s), ${dlqCount} in Dead-Letter Queue.`,
    autoRemediation: remediation || undefined,
    checkedAt: now,
  });

  // 9. YouTube OAuth Connection Check
  checks.push({
    component: 'YouTube OAuth 2.0',
    status: youtubeAccessToken ? 'healthy' : 'degraded',
    errorCategory: youtubeAccessToken ? undefined : 'authentication_error',
    latencyMs: 1,
    detail: youtubeAccessToken
      ? 'YouTube OAuth session token active for uploads and analytics.'
      : 'Awaiting user Google YouTube OAuth session token.',
    checkedAt: now,
  });

  // 10. Daily YouTube Scheduler Check
  const quotaPausedSchedules = state.schedules.filter((s) => s.status === 'quota_paused').length;
  checks.push({
    component: 'Scheduler (1 Long + 1 Short/day)',
    status: quotaPausedSchedules > 0 ? 'degraded' : 'healthy',
    errorCategory: quotaPausedSchedules > 0 ? 'quota_error' : undefined,
    latencyMs: 1,
    detail: `${state.schedules.length} slot(s) managed (${quotaPausedSchedules} quota-paused).`,
    checkedAt: now,
  });

  state.health = checks;
  nexusStorage.save();
  return checks;
}

export function buildDailyExecutiveReport(): DailyExecutiveReport {
  const state = nexusStorage.getState();
  const resourceSummary = getResourceManagerSnapshot();

  const totalResearchedVideos = state.trends.length;
  const rejectedVideos = state.trends.filter((t) => t.filterStatus === 'rejected').length;
  const eligibleVideos = state.trends.filter((t) => t.filterStatus === 'approved').length;
  const producedProjects = state.projects.filter((p) => Boolean(p.longVideoUrl && p.shortVideoUrl)).length;
  const qaPassedProjects = state.projects.filter((p) => p.qaResult?.passed).length;
  const publishedVideos = state.schedules.filter(
    (s) => s.status === 'published' || s.status === 'scheduled',
  ).length;
  const failedOrDeadLetterJobs = state.jobs.filter(
    (j) => j.status === 'failed' || j.status === 'dead_letter' || j.status === 'needs_intervention',
  ).length;

  const longReports = state.reports.filter((r) => r.format === 'long');
  const shortReports = state.reports.filter((r) => r.format === 'short');

  const summarizeFormat = (items: typeof state.reports) => {
    const live = items.filter((r) => r.dataStatus === 'live_youtube');
    const totalViews = live.length > 0 ? live.reduce((acc, r) => acc + (r.views || 0), 0) : null;
    const withRetention = live.filter((r) => r.retentionPct !== null);
    const avgRetentionPct =
      withRetention.length > 0
        ? Number(
            (
              withRetention.reduce((acc, r) => acc + (r.retentionPct || 0), 0) /
              withRetention.length
            ).toFixed(1),
          )
        : null;
    return {
      count: items.length,
      totalViews,
      avgRetentionPct,
    };
  };

  const pendingIssues: string[] = [];
  if (failedOrDeadLetterJobs > 0) {
    pendingIssues.push(`${failedOrDeadLetterJobs} job(s) require inspection or retry from Dead-Letter Queue.`);
  }
  for (const w of resourceSummary.warnings) {
    pendingIssues.push(w);
  }
  const unhealthy = state.health.filter((h) => h.status === 'error');
  for (const h of unhealthy) {
    pendingIssues.push(`${h.component}: ${h.detail}`);
  }

  const depts = nexusStorage.computeDepartments().filter((d) => d.id !== 'executive');
  const bottleneck = [...depts].sort((a, b) => {
    const aPressure = (a.failedJobs || 0) * 10 + a.activeJobs * 3 + (a.errorRatePct || 0);
    const bPressure = (b.failedJobs || 0) * 10 + b.activeJobs * 3 + (b.errorRatePct || 0);
    return bPressure - aPressure;
  })[0];
  const bottleneckDepartment =
    bottleneck && ((bottleneck.failedJobs || 0) > 0 || bottleneck.activeJobs > 0)
      ? `${bottleneck.name} (err ${bottleneck.errorRatePct || 0}%, active ${bottleneck.activeJobs})`
      : null;

  return {
    reportDate: new Date().toISOString().slice(0, 10),
    totalResearchedVideos,
    rejectedVideos,
    eligibleVideos,
    producedProjects,
    qaPassedProjects,
    publishedVideos,
    failedOrDeadLetterJobs,
    avgProcessingTimeMs: resourceSummary.avgProcessingTimeMs,
    autoHealedCount: state.quota.autoHealedCount,
    bottleneckDepartment,
    pendingIssues,
    longPerformanceSummary: summarizeFormat(longReports),
    shortPerformanceSummary: summarizeFormat(shortReports),
    resourceSummary,
  };
}

export async function runAutonomousSelfHealCycle(options: {
  youtubeAccessToken?: string;
  trigger?: 'background' | 'manual' | 'assistant';
  allowDouyinReplenish?: boolean;
} = {}): Promise<{
  checks: SelfHealingCheck[];
  repairs: string[];
  supervisor: AssistantSupervisorState;
}> {
  const nowIso = new Date().toISOString();
  assistantSupervisorState.heartbeatAt = nowIso;

  if (selfHealBusy) {
    return {
      checks: nexusStorage.getState().health,
      repairs: [],
      supervisor: getAssistantSupervisorState(),
    };
  }

  selfHealBusy = true;
  const repairs: string[] = [];

  try {
    const state = nexusStorage.getState();

    // 1. Clean legacy fake files & nonexistent path pointers
    const prevFakeTrends = state.trends.filter(
      (t) => t.localVideoUrl && /douyin_dy_eval_/.test(t.localVideoUrl),
    ).length;
    purgeLegacyFakeDouyinFiles();
    if (prevFakeTrends > 0) {
      repairs.push(`Đã gỡ ${prevFakeTrends} liên kết video giả lập cũ để bảo toàn dữ liệu Douyin thật.`);
    }

    // 2. Recover stalled "running" jobs & projects left behind after sudden restart / timeout
    const staleThresholdMs = 3 * 60_000;
    const nowMs = Date.now();
    if (!workerBusy && !isExecutionBusy()) {
      let stalledRecovered = 0;
      for (const job of state.jobs) {
        if (job.status === 'running' && nowMs - Date.parse(job.updatedAt) > staleThresholdMs) {
          job.status = 'queued';
          job.errorDescription = 'Tự động phục hồi sau gián đoạn xử lý trước đó.';
          job.updatedAt = nowIso;
          stalledRecovered += 1;
        }
      }
      for (const proj of state.projects) {
        if (
          (proj.status === 'analyzing' ||
            proj.status === 'scripting' ||
            proj.status === 'voicing' ||
            proj.status === 'rendering' ||
            proj.status === 'qa_review') &&
          !activeProjectRuns.has(proj.id) &&
          nowMs - Date.parse(proj.updatedAt) > staleThresholdMs
        ) {
          proj.status = 'queued';
          proj.updatedAt = nowIso;
          stalledRecovered += 1;
        }
      }
      if (stalledRecovered > 0) {
        state.quota.autoHealedCount += stalledRecovered;
        repairs.push(`Đã khôi phục ${stalledRecovered} tác vụ/dự án bị treo về hàng đợi checkpoint.`);
      }
    }

    // 2.5. Reconcile stale queued/retrying jobs belonging to already-finished projects
    let supersededCount = 0;
    for (const proj of state.projects) {
      if (proj.status === 'ready_to_publish' || proj.status === 'published') {
        bgAutoRetryCounts.delete(proj.id);
        supersededCount += reconcileSupersededJobsForProject(proj.id);
      }
    }
    if (supersededCount > 0) {
      repairs.push(`Đã dọn dẹp ${supersededCount} tác vụ chờ cũ của các dự án đã hoàn tất.`);
    }

    // 2.6. Restore any missing BQI_P11 mirror files from .nexus-data/ & clean >24h temp audio previews
    const restoredMirrors = reconcileBqiMirrorFromProjects();
    if (restoredMirrors > 0) {
      repairs.push(`Đã đồng bộ khôi phục ${restoredMirrors} tệp bị thiếu vào thư mục BQI_P11/.`);
    }
    const cleanedTempAudio = pruneOldTempAudioFiles();
    if (cleanedTempAudio > 0) {
      repairs.push(`Đã dọn ${cleanedTempAudio} tệp âm thanh nghe thử cũ (>24h).`);
    }

    // 3. Re-queue due retrying jobs, quota-paused jobs, and recoverable intervention projects
    const dueRetried = resumeDueRetryingJobs();
    if (dueRetried > 0) {
      repairs.push(`Đã kích hoạt lại ${dueRetried} tác vụ đến hạn retry.`);
    }
    const quotaResumed = resumePausedJobsIfQuotaRecovered();
    if (quotaResumed > 0) {
      state.quota.autoHealedCount += quotaResumed;
      repairs.push(`Đã mở khóa ${quotaResumed} tác vụ sau khi quota phục hồi.`);
    }

    const quotaHealthyForAutoRetry = getResourceManagerSnapshot().overallStatus !== 'exhausted';
    if (options.trigger !== 'background' || quotaHealthyForAutoRetry) {
      let recoveredFailed = 0;
      for (const proj of state.projects) {
        if (
          proj.status === 'needs_intervention' &&
          !activeProjectRuns.has(proj.id) &&
          proj.sourceVideoPath &&
          fs.existsSync(proj.sourceVideoPath)
        ) {
          if (options.trigger === 'background') {
            const tries = bgAutoRetryCounts.get(proj.id) ?? 0;
            if (tries >= MAX_AUTO_BG_RETRIES) continue;
            bgAutoRetryCounts.set(proj.id, tries + 1);
          } else {
            bgAutoRetryCounts.delete(proj.id);
          }
          proj.status = 'queued';
          proj.updatedAt = nowIso;
          recoveredFailed += 1;
        }
      }
      if (recoveredFailed > 0) {
        state.quota.autoHealedCount += recoveredFailed;
        repairs.push(
          options.trigger === 'background'
            ? `Trợ lý Nền đã tự đưa ${recoveredFailed} dự án lỗi tạm thời (có MP4 thật) về hàng đợi thử lại (tối đa ${MAX_AUTO_BG_RETRIES} lần).`
            : `Đã đưa ${recoveredFailed} dự án có nguồn MP4 thật từ trạng thái lỗi trở lại hàng đợi chạy lại.`,
        );
      }
    }

    // 4. Auto-heal past YouTube schedule slots into future slots (prevents invalidPublishAt 400 errors)
    let shiftedSchedules = 0;
    for (const slot of state.schedules) {
      if (slot.status === 'queued' || slot.status === 'failed') {
        const schedMs = Date.parse(slot.scheduledAtIso);
        if (!Number.isFinite(schedMs) || schedMs < nowMs + 10 * 60_000) {
          slot.scheduledAtIso = new Date(nowMs + (2 + shiftedSchedules) * 3600_000).toISOString();
          if (slot.status === 'failed' && slot.lastError?.includes('YOUTUBE_INVALID_PUBLISH_AT')) {
            slot.status = 'queued';
            slot.lastError = undefined;
          }
          slot.updatedAt = nowIso;
          shiftedSchedules += 1;
        }
      }
    }
    if (shiftedSchedules > 0) {
      state.quota.autoHealedCount += shiftedSchedules;
      repairs.push(`Đã tự động dời ${shiftedSchedules} lịch đăng YouTube bị quá giờ sang khung giờ hợp lệ trong tương lai.`);
    }

    // 5. Auto-replenish 1 fresh >= 120s (>2 min) story/drama Douyin MP4 candidate at a time
    const nextAutopilotCandidate = selectBestAutopilotCandidate();
    const replenishCooldownOk =
      options.trigger !== 'background' || nowMs - lastAutoDouyinReplenishMs > AUTO_REPLENISH_COOLDOWN_MS;
    if (
      options.allowDouyinReplenish &&
      !nextAutopilotCandidate &&
      replenishCooldownOk &&
      !workerBusy &&
      !isExecutionBusy()
    ) {
      lastAutoDouyinReplenishMs = nowMs;
      try {
        const searchRes = await fetchLongMultiTopicBatchAndAudit({
          topics: BQI_AUTO_TOPICS,
          targetCount: 1,
          minDurationSec: 120,
          requireVisualAudioVerify: true,
        });
        const newlyReady = searchRes.batchTrends.length;
        if (newlyReady > 0) {
          lastAutoDiscoveryEmptyMs = 0;
          state.quota.autoHealedCount += 1;
          repairs.push(
            `Trợ lý nền đã tự quét & kiểm định hình ảnh/âm thanh, bổ sung ${newlyReady} video Douyin >= 2 phút mới vào BQI_P11/01_DOUYIN_SOURCES/.`,
          );
          recordAssistantSupervisorEvent({
            type: 'douyin_sync',
            severity: 'success',
            message: `Tự động bổ sung ${newlyReady} video Douyin >= 2 phút chưa từng dùng (lấy từng video 1).`,
            actionTaken: 'Quét Douyin Android Feed + kiểm định hình ảnh/âm thanh & FFprobe (>= 120s).',
          });
        } else {
          lastAutoDiscoveryEmptyMs = nowMs;
          recordAssistantSupervisorEvent({
            type: 'douyin_sync',
            severity: 'info',
            message: 'Chưa có video Douyin mới đạt chuẩn >= 2 phút & đúng chủ đề trong đợt quét nền; giữ nguyên tiêu chí, sẽ quét lại sau.',
            actionTaken: 'Chờ chu kỳ quét tiếp theo (không lấy video ngắn hoặc sai chủ đề).',
          });
        }
      } catch {
        lastAutoDiscoveryEmptyMs = nowMs;
        // Ignore transient network errors during background replenish
      }
    }

    // 6. Clear stale liveExecution error banner if system issues were repaired
    if (liveExecution.status === 'error' && repairs.length > 0 && !isExecutionBusy()) {
      liveExecution.status = 'idle';
      liveExecution.progressPct = 0;
      liveExecution.errorMessage = undefined;
      liveExecution.currentDepartment = 'executive';
      liveExecution.currentLocation = 'Trung Tâm Điều Hành CEO';
      liveExecution.currentAction = `Trợ lý Nền đã tự khắc phục (${repairs[0]}) — hệ thống sẵn sàng.`;
      liveExecution.updatedAt = nowIso;
    }

    if (repairs.length > 0) {
      nexusStorage.save();
    }

    const checks = await runSelfHealingDiagnostics(options.youtubeAccessToken);
    const refreshedState = nexusStorage.getState();
    const freshCandidateCount = refreshedState.trends.filter((t) => {
      if (t.filterStatus === 'rejected' || (t.durationSec || 0) < 120) return false;
      const producedTrendIds = new Set(refreshedState.projects.map((p) => p.trendId).filter(Boolean));
      const usedDouyinIds = loadUsedDouyinIds();
      if (producedTrendIds.has(t.id)) return false;
      if (t.douyinId && usedDouyinIds.has(t.douyinId)) return false;
      return Boolean(resolveTrendSourceFilePath(t));
    }).length;
    const producedToday = countFreshlyProducedLongProjectsToday();
    const dailyTarget = Math.max(1, refreshedState.settings.dailyLongCount || 1);
    const errorSubsystems = checks.filter((c) => c.status === 'error').length;
    const ytIssues = assistantSupervisorState.lastYouTubeStatus && !assistantSupervisorState.lastYouTubeStatus.ok ? 1 : 0;
    const modeLabel = refreshedState.settings.autoPipelineEnabled ? 'Tự hành 24/7 BẬT' : 'Tự hành tạm dừng';
    const ytNote =
      assistantSupervisorState.lastYouTubeStatus?.ok
        ? 'YouTube OK'
        : 'YouTube chờ OAuth (lưu sẵn output/)';

    assistantSupervisorState.lastSelfHealAt = nowIso;
    assistantSupervisorState.autoHealedTotal = refreshedState.quota.autoHealedCount;
    assistantSupervisorState.activeIssuesCount = errorSubsystems + ytIssues;
    assistantSupervisorState.currentWatchSummary = `${modeLabel} · Hôm nay: ${producedToday} video (>=2p, liên tục không nghỉ) · Sau ${state.settings.longPublishHour ?? 20}:00 chọn Top ${state.settings.dailyTopPublishCount ?? 2} đăng YouTube · ${freshCandidateCount} nguồn mới · ${ytNote}.`;

    if (repairs.length > 0) {
      recordAssistantSupervisorEvent({
        type: 'auto_heal',
        severity: 'success',
        message: repairs.join(' '),
        actionTaken: `Hoàn tất chu kỳ tự phục hồi (${options.trigger || 'background'}).`,
      });
      nexusStorage.appendLog({
        level: 'success',
        code: 'ASSISTANT_AUTO_HEALED',
        agent: 'AI Background Supervisor',
        message: repairs.join(' '),
      });
    }

    return {
      checks,
      repairs,
      supervisor: getAssistantSupervisorState(),
    };
  } finally {
    selfHealBusy = false;
  }
}

export function startBackgroundWorkerLoop(): void {
  // Run an immediate lightweight self-heal & mirror sync on boot
  void runAutonomousSelfHealCycle({
    trigger: 'background',
    allowDouyinReplenish: false,
  }).catch(() => {});

  const runImmediateNextAutonomousCycle = () => {
    const state = nexusStorage.getState();
    if (!state.settings.autoPipelineEnabled) return;
    if (state.settings.continuousProductionEnabled === false) return;
    if (workerBusy || isExecutionBusy()) return;
    const resourceSnap = getResourceManagerSnapshot();
    if (resourceSnap.overallStatus === 'exhausted') return;
    workerBusy = true;
    const producedNow = countFreshlyProducedLongProjectsToday();
    recordAssistantSupervisorEvent({
      type: 'watch',
      severity: 'info',
      message: `Tiếp nối ngay lập tức video kế tiếp (>= 2 phút, đã xong ${producedNow} video hôm nay — không nghỉ giữa các video).`,
      actionTaken: 'Quét/chọn 1 nguồn Douyin mới -> trích & dịch sát lời thoại -> thuyết minh -> render MP4 -> QA.',
    });
    runOneClickAutonomousCycle({ ownerId: 'autonomous_agent' })
      .then((res) => {
        lastAutoProductionCycleMs = Date.now();
        lastAutoDiscoveryEmptyMs = 0;
        recordAssistantSupervisorEvent({
          type: 'auto_heal',
          severity: 'success',
          message: `Hoàn tất video "${res.project.title.slice(0, 70)}" -> đưa vào kho bình chọn Top ${state.settings.dailyTopPublishCount ?? 2} sau ${state.settings.longPublishHour ?? 20}:00. Tự chuyển sang video tiếp theo ngay.`,
          actionTaken: res.summaryMessage,
        });
        // Zero rest: schedule the next video immediately after a 2s flush yield
        setTimeout(() => {
          workerBusy = false;
          runImmediateNextAutonomousCycle();
        }, 2_000);
      })
      .catch((err) => {
        lastAutoDiscoveryEmptyMs = Date.now();
        const msg = err instanceof Error ? err.message : String(err);
        recordAssistantSupervisorEvent({
          type: 'pipeline_assist',
          severity: 'warning',
          message: `Chu kỳ tự hành gặp lỗi/thiếu nguồn, tự thử lại sau 2 phút: ${msg.slice(0, 180)}`,
          actionTaken: 'Giữ nguyên tiêu chí >= 120s, có lời thoại & không lặp video cũ.',
        });
        nexusStorage.appendLog({
          level: 'warn',
          code: 'AUTONOMOUS_CYCLE_DEFERRED',
          agent: 'AI Background Supervisor',
          message: msg,
        });
        workerBusy = false;
      });
  };

  setInterval(() => {
    assistantSupervisorState.cycleCount += 1;
    assistantSupervisorState.heartbeatAt = new Date().toISOString();

    const state = nexusStorage.getState();
    const nowMs = Date.now();
    const producedToday = countFreshlyProducedLongProjectsToday();
    const continuousMode = state.settings.continuousProductionEnabled !== false;
    const dailyTarget = Math.max(1, state.settings.dailyLongCount || 10);
    const needDailyProduction = continuousMode || producedToday < dailyTarget;

    // Daily Top-2 selection & auto-publish check after configured publish hour (default 20:00)
    const tz = state.settings.timezone || 'Asia/Ho_Chi_Minh';
    const localNow = getLocalDateParts(tz);
    const publishHour = typeof state.settings.longPublishHour === 'number' ? state.settings.longPublishHour : 20;
    const topLimit = Math.max(1, state.settings.dailyTopPublishCount ?? 2);
    const selectedToday =
      state.dailyTopSelection?.date === localNow.dateLocal
        ? state.dailyTopSelection.publishedProjectIds.length
        : 0;
    if (
      state.settings.autoPipelineEnabled &&
      localNow.hour >= publishHour &&
      selectedToday < topLimit &&
      nowMs - lastDailyTopPublishCheckMs > 60_000
    ) {
      lastDailyTopPublishCheckMs = nowMs;
      void selectAndPublishTopDailyVideos({
        topN: topLimit,
        youtubeAccessToken: latestSessionYouTubeToken || undefined,
      }).catch((err) => {
        nexusStorage.appendLog({
          level: 'warn',
          code: 'DAILY_TOP2_AUTO_ERR',
          agent: 'AI Background Supervisor',
          message: `Lỗi chọn/đăng Top ${topLimit} sau ${publishHour}:00: ${err instanceof Error ? err.message : String(err)}`,
        });
      });
    }

    const queuedProject = state.projects.find(
      (p) => p.status === 'queued' && Boolean(p.sourceVideoPath && fs.existsSync(p.sourceVideoPath)),
    );

    const successCooldownOk =
      AUTO_PRODUCTION_COOLDOWN_MS === 0 ||
      lastAutoProductionCycleMs === 0 ||
      nowMs - lastAutoProductionCycleMs >= AUTO_PRODUCTION_COOLDOWN_MS;
    const emptyCooldownOk =
      lastAutoDiscoveryEmptyMs === 0 || nowMs - lastAutoDiscoveryEmptyMs >= AUTO_EMPTY_DISCOVERY_COOLDOWN_MS;

    const willTriggerAutoCycle =
      !workerBusy &&
      !isExecutionBusy() &&
      state.settings.autoPipelineEnabled &&
      !queuedProject &&
      needDailyProduction &&
      successCooldownOk &&
      emptyCooldownOk;

    const shouldReplenishInBg =
      state.settings.autoPipelineEnabled &&
      !willTriggerAutoCycle &&
      !workerBusy &&
      !isExecutionBusy() &&
      !needDailyProduction &&
      assistantSupervisorState.cycleCount % 4 === 1;

    void runAutonomousSelfHealCycle({
      trigger: 'background',
      allowDouyinReplenish: shouldReplenishInBg,
    }).catch(() => {});

    if (workerBusy || isExecutionBusy()) return;
    if (!state.settings.autoPipelineEnabled) return;

    const resourceSnap = getResourceManagerSnapshot();
    if (resourceSnap.overallStatus === 'exhausted') {
      pauseNonEssentialJobsOnExhaustion('Free-tier quota exhausted; waiting for automatic reset.');
      return;
    }

    // Priority 1: Execute any queued or self-healed project immediately
    if (queuedProject) {
      workerBusy = true;
      runFullProductionPipeline(queuedProject.id, { autoScheduleYouTube: true })
        .then(() => {
          bgAutoRetryCounts.delete(queuedProject.id);
          setTimeout(() => {
            workerBusy = false;
            runImmediateNextAutonomousCycle();
          }, 2_000);
        })
        .catch((err) => {
          nexusStorage.appendLog({
            level: 'error',
            code: 'WORKER_PIPELINE_ERR',
            agent: 'Executive CEO Agent',
            message: err instanceof Error ? err.message : String(err),
          });
          workerBusy = false;
        });
      return;
    }

    // Priority 2: Continuous no-rest autonomous loop
    if (!willTriggerAutoCycle) return;
    runImmediateNextAutonomousCycle();
  }, 15_000);
}

export async function runOneClickAutonomousCycle(options: {
  ownerId?: string;
  trendId?: string;
  projectId?: string;
  title?: string;
  sourceTranscriptZh?: string;
  sourceVideoPath?: string;
  youtubeAccessToken?: string;
  publishImmediately?: boolean;
} = {}): Promise<{
  project: ProductionProjectItem;
  schedules: PublishScheduleItem[];
  youtubeAutoPublished: number;
  youtubePublishErrors: string[];
  summaryMessage: string;
}> {
  const state = nexusStorage.getState();
  state.settings.autoPipelineEnabled = true;

  initLiveExecution(
    'one_click_autopilot',
    options.title?.trim() || undefined,
    options.projectId,
    'Đang quét & chọn video Douyin phù hợp nhất trong 7 ngày gần nhất...',
  );

  nexusStorage.appendLog({
    level: 'ai',
    code: 'ONE_CLICK_AUTOPILOT_START',
    agent: 'Executive CEO Agent',
    message: 'Khởi chạy chế độ Tự động Hoàn toàn 1-Click: Quét nguồn -> Chấp nhận tất cả -> Kịch bản -> Giọng đọc -> Render 16:9 & 9:16 -> QA -> Xếp lịch/Xuất bản.',
  });

  try {
    updateLiveExecutionStep(
      'research',
      'Đang quét & chấm điểm 9 yếu tố các video Douyin nổi bật trong 7 ngày...',
      10,
    );

    let project: ProductionProjectItem | undefined;

    if (options.projectId) {
      project = state.projects.find((p) => p.id === options.projectId);
    }
    // Never silently re-run an old project when clicking CHẠY fresh without an explicit projectId!

    if (!project) {
      let selectedTrend = options.trendId ? state.trends.find((t) => t.id === options.trendId) : undefined;
      let resolvedSourceVideoPath = options.sourceVideoPath;
      let discoveryDiagnostic = '';

      if (!resolvedSourceVideoPath && selectedTrend) {
        resolvedSourceVideoPath = resolveTrendSourceFilePath(selectedTrend);
      }

      if (!selectedTrend && !resolvedSourceVideoPath) {
        const picked = selectBestAutopilotCandidate();
        if (picked) {
          selectedTrend = picked.trend;
          resolvedSourceVideoPath = picked.localVideoPath;
        }
      }

      // Try direct download of selected trend's stream/URL before generic topic search
      if (
        selectedTrend &&
        (!resolvedSourceVideoPath || !fs.existsSync(resolvedSourceVideoPath)) &&
        (selectedTrend.videoDownloadUrl || selectedTrend.sourceUrl)
      ) {
        updateLiveExecutionStep(
          'research',
          `Đang tải MP4 thật cho ứng viên "${selectedTrend.title.slice(0, 60)}"...`,
          14,
        );
        try {
          const dl = await downloadAndIngestDouyinUrl({
            url: selectedTrend.sourceUrl || '',
            directStreamUrl: selectedTrend.videoDownloadUrl,
            title: selectedTrend.title,
            creator: selectedTrend.creator,
            category: selectedTrend.category,
            existingTrendId: selectedTrend.id,
          });
          discoveryDiagnostic = dl.notice;
          if (dl.downloadedVideo) {
            selectedTrend = dl.trend;
            resolvedSourceVideoPath = resolveTrendSourceFilePath(dl.trend);
          }
        } catch (dlErr) {
          discoveryDiagnostic = dlErr instanceof Error ? dlErr.message : String(dlErr);
        }
      }

      // Autonomous gate: never enter production on an unverified direct download
      if (
        !options.trendId &&
        selectedTrend &&
        resolvedSourceVideoPath &&
        fs.existsSync(resolvedSourceVideoPath) &&
        !selectedTrend.contentVerification?.verified
      ) {
        updateLiveExecutionStep(
          'research',
          `Đang kiểm định hình ảnh & âm thanh thực tế cho "${selectedTrend.title.slice(0, 60)}"...`,
          16,
        );
        const contentCheck = await verifyVideoCandidateContentWithGemini({
          videoPath: resolvedSourceVideoPath,
          durationSec: selectedTrend.durationSec || 0,
          titleHint: selectedTrend.title,
        });
        selectedTrend.contentVerification = contentCheck;
        if (!contentCheck.verified) {
          selectedTrend.filterStatus = 'rejected';
          selectedTrend.filterReason = `Loại tự động (không đạt kiểm định hình ảnh/âm thanh): ${contentCheck.reason}`;
          const fileDouyinId = path.basename(resolvedSourceVideoPath).match(/^douyin_([a-zA-Z0-9]+)_/)?.[1];
          markDouyinIdUsed(selectedTrend.douyinId || fileDouyinId, selectedTrend.id);
          nexusStorage.appendLog({
            level: 'warn',
            code: 'AUTOPILOT_CANDIDATE_REJECTED',
            agent: 'Source Collector Agent',
            message: `Loại ứng viên "${selectedTrend.title}": ${contentCheck.reason}`,
          });
          nexusStorage.save();
          discoveryDiagnostic = contentCheck.reason;
          selectedTrend = undefined;
          resolvedSourceVideoPath = undefined;
        } else {
          selectedTrend.filterStatus = 'approved';
          nexusStorage.save();
        }
      }

      // Autonomous Step 1: BQI.P11 strict 1-by-1 discovery (>= 2 min, visual+audio verified)
      if (!options.trendId && (!resolvedSourceVideoPath || !fs.existsSync(resolvedSourceVideoPath))) {
        const defaultTopics = [
          'phim trung quốc hiện đại',
          'phim ngắn',
          'tổng tài',
          'tình cảm',
          'hài hước',
        ];
        const topics = options.title?.trim() ? [options.title.trim(), ...defaultTopics] : defaultTopics;
        updateLiveExecutionStep(
          'research',
          `Đang tìm 1 video Douyin PHIM/CÂU CHUYỆN CÓ LỜI THOẠI (>= 2 PHÚT, kiểm định hình ảnh + âm thanh thực tế)...`,
          14,
        );
        try {
          const searchRes = await fetchLongMultiTopicBatchAndAudit({
            topics,
            targetCount: 1,
            minDurationSec: 120,
            requireVisualAudioVerify: true,
          });
          discoveryDiagnostic = searchRes.notice;
          const refreshedPick = selectBestAutopilotCandidate();
          if (refreshedPick?.localVideoPath && fs.existsSync(refreshedPick.localVideoPath)) {
            selectedTrend = refreshedPick.trend;
            resolvedSourceVideoPath = refreshedPick.localVideoPath;
          }
        } catch (searchErr) {
          discoveryDiagnostic = searchErr instanceof Error ? searchErr.message : String(searchErr);
        }
      }

      if (!resolvedSourceVideoPath || !fs.existsSync(resolvedSourceVideoPath)) {
        const detailSuffix = discoveryDiagnostic ? ` (${discoveryDiagnostic})` : '';
        throw new Error(
          `Chưa có video Douyin thực tế (.mp4 đã tải & kiểm định) trong BQI_P11/01_DOUYIN_SOURCES/. Hãy tìm kiếm video Douyin theo chủ đề, dán link Douyin/MP4 trực tiếp hoặc tải tệp .mp4 Douyin lên trước khi chạy.${detailSuffix}`,
        );
      }

      const now = new Date().toISOString();
      const chosenTitle =
        options.title?.trim() ||
        selectedTrend?.title ||
        `BQI Douyin Story ${new Date().toISOString().slice(0, 10)}`;

      // Persist used Douyin ID immediately (with filename fallback) so future CHẠY runs never repeat this video
      const fallbackFileDouyinId = path
        .basename(resolvedSourceVideoPath)
        .match(/^douyin_([a-zA-Z0-9]+)_/)?.[1];
      markDouyinIdUsed(selectedTrend?.douyinId || fallbackFileDouyinId, selectedTrend?.id);

      const explicitTranscript = options.sourceTranscriptZh?.trim() || '';
      const groupInfo = resolveContentGroup(selectedTrend?.category, chosenTitle, Boolean(selectedTrend?.episodeNumber));
      project = {
        id: `proj_${Date.now()}`,
        ownerId: options.ownerId || 'operator',
        trendId: selectedTrend?.id || '',
        rightId: '',
        title: chosenTitle.slice(0, 240),
        vnTitle: chosenTitle.slice(0, 240),
        sourceVideoPath: resolvedSourceVideoPath,
        sourceTranscriptZh: !isCaptionLikeTranscript(explicitTranscript, chosenTitle) ? explicitTranscript : '',
        vnLongScript: '',
        vnShortScript: '',
        hookText: '',
        longSubtitles: '',
        shortSubtitles: '',
        voiceProfile: state.settings.defaultVoiceProfile || 'storytelling',
        voiceSpeed: state.settings.defaultVoiceSpeed || 1.04,
        longDurationMode: state.settings.longDurationMode || 'adaptive_ai',
        voiceSelectionMode: state.settings.voiceSelectionMode || 'adaptive_ai',
        contentGroup: selectedTrend?.contentGroup || groupInfo.label,
        seriesKey: selectedTrend?.seriesKey,
        episodeNumber: selectedTrend?.episodeNumber,
        completedStages: [],
        longDurationSec: Math.max(6, selectedTrend?.durationSec ? Math.min(1200, selectedTrend.durationSec) : 24),
        shortDurationSec: Math.max(6, selectedTrend?.durationSec ? Math.min(48, selectedTrend.durationSec) : 15),
        status: 'queued',
        originalAudioPurged: false,
        estimatedCostUsd: 0,
        douyinId: selectedTrend?.douyinId || fallbackFileDouyinId,
        sourceUrl:
          selectedTrend?.sourceUrl ||
          (fallbackFileDouyinId ? `https://www.douyin.com/video/${fallbackFileDouyinId}` : undefined),
        sourceFetchedAt: selectedTrend?.fetchedAt || now,
        acquisitionMethod:
          selectedTrend?.sourceOrigin ||
          'Douyin Android Feed API (aweme.snssdk.com) + FFprobe + Gemini kiểm định hình/âm',
        stageTimestamps: {
          research: {
            startedAt: now,
            completedAt: now,
            detail: `Đã chọn video Douyin ID ${selectedTrend?.douyinId || fallbackFileDouyinId || 'local'}`,
          },
        },
        createdAt: now,
        updatedAt: now,
      };

      state.projects.unshift(project);
      nexusStorage.save();
    } else if (project.status === 'needs_intervention' || project.status === 'paused_quota') {
      project.status = 'queued';
      project.updatedAt = new Date().toISOString();
      nexusStorage.save();
    }

    completeLiveStep('research', `Đã chọn nguồn Douyin thật: "${project.title}"`);

    const produced = await runFullProductionPipeline(project.id, {
      youtubeAccessToken: options.youtubeAccessToken,
      autoScheduleYouTube: true,
      managedByParent: true,
    });

    const schedules = state.schedules.filter((s) => s.projectId === produced.id);
    let youtubeAutoPublished = 0;
    const youtubePublishErrors: string[] = [];

    const publishHour = typeof state.settings.longPublishHour === 'number' ? state.settings.longPublishHour : 20;
    const topLimit = Math.max(1, state.settings.dailyTopPublishCount ?? 2);
    // Hold produced videos in today's candidate pool for the after-20:00 Top-2 selection
    // unless the operator explicitly passed publishImmediately: true
    const shouldAutoUploadYouTube = Boolean(options.youtubeAccessToken) && Boolean(options.publishImmediately);

    if (shouldAutoUploadYouTube && options.youtubeAccessToken) {
      updateLiveExecutionStep(
        'publishing',
        `Đang tải ${schedules.length} video (16:9 & 9:16) lên YouTube Data API v3...`,
        96,
      );
      for (const slot of schedules) {
        if (slot.youtubeVideoId || slot.status === 'published' || slot.status === 'scheduled') {
          continue;
        }
        try {
          await publishScheduleToYouTube(slot.id, options.youtubeAccessToken, Boolean(options.publishImmediately));
          youtubeAutoPublished += 1;
        } catch (err) {
          youtubePublishErrors.push(err instanceof Error ? err.message : String(err));
        }
      }
      completeLiveStep(
        'publishing',
        youtubeAutoPublished > 0
          ? `Đã đẩy ${youtubeAutoPublished} video lên YouTube.`
          : youtubePublishErrors[0] || 'Đã xếp lịch xuất bản.',
      );
    } else {
      completeLiveStep(
        'publishing',
        `Đã đưa vào danh sách bình chọn hôm nay — sau ${publishHour}:00 hệ thống tự chọn Top ${topLimit} video tốt nhất để đăng YouTube.`,
      );
    }

    updateLiveExecutionStep(
      'analytics',
      'Đang chạy kiểm tra Self-Healing & cập nhật Báo cáo Điều hành CEO...',
      99,
    );
    await runSelfHealingDiagnostics(options.youtubeAccessToken);
    completeLiveStep('analytics', 'Đã đồng bộ báo cáo CEO & kiểm tra sức khỏe 10 thành phần.');

    const summaryMessage = shouldAutoUploadYouTube
      ? youtubeAutoPublished > 0
        ? `Hoàn tất tự động 100%: Đã dựng Long + Shorts đạt QA 5 tầng và đẩy ${youtubeAutoPublished} video lên YouTube.`
        : `Đã hoàn tất sản xuất & xếp lịch Long + Shorts (${youtubePublishErrors[0] || 'Chờ lượt xuất bản'}).`
      : `Hoàn tất biên tập & kiểm định QA 5 tầng! File đã lưu tại BQI_P11/06_FINAL_VIDEOS/ (Long & Shorts) và chờ bạn xác nhận trước khi đăng YouTube.`;

    finishLiveExecution(summaryMessage, produced.id, produced.vnTitle || produced.title);

    nexusStorage.appendLog({
      level: 'success',
      code: 'ONE_CLICK_AUTOPILOT_COMPLETE',
      agent: 'Executive CEO Agent',
      message: summaryMessage,
    });

    return {
      project: produced,
      schedules: state.schedules.filter((s) => s.projectId === produced.id),
      youtubeAutoPublished,
      youtubePublishErrors,
      summaryMessage,
    };
  } catch (err) {
    failLiveExecution(err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export async function redoVoiceoverForProject(
  projectId: string,
  feedback: string,
  voiceProfileOverride?: VoiceProfileId,
): Promise<ProductionProjectItem> {
  if (activeProjectRuns.has(projectId)) {
    throw new Error(`Dự án ${projectId} đang chạy, vui lòng đợi bước hiện tại xong.`);
  }
  const state = nexusStorage.getState();
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) {
    throw new Error(`Không tìm thấy dự án ${projectId}.`);
  }

  activeProjectRuns.add(projectId);
  initLiveExecution(
    'project_pipeline',
    project.vnTitle || project.title,
    project.id,
    `Đang làm lại giọng thuyết minh theo góp ý: "${feedback}"`,
  );

  try {
    updateLiveExecutionStep('editorial', 'Đang tinh chỉnh câu từ & nhịp ngắt thuyết minh bằng Gemini...', 32, {
      projectId: project.id,
      projectTitle: project.vnTitle || project.title,
    });

    let refinedEmotionNote = feedback;
    if (!project.noSpeechVerified && !isAllInaudibleOrNoSpeech(project.vnLongScript)) {
      const refined = await refineVoiceoverScriptWithGemini({
        sourceTitle: project.vnTitle || project.title,
        currentLongScript: project.vnLongScript,
        currentShortScript: project.vnShortScript,
        feedback,
        sourceTranscriptZh: project.sourceTranscriptZh,
      });
      project.vnLongScript = refined.longScript;
      project.vnShortScript = refined.shortScript;
      refinedEmotionNote = refined.emotionNote;
    }
    if (voiceProfileOverride) {
      project.voiceProfile = voiceProfileOverride;
    }

    const longSrtPath = path.join(SUBS_DIR, `long_${project.id}.srt`);
    const shortSrtPath = path.join(SUBS_DIR, `short_${project.id}.srt`);
    project.longSubtitles = syncSrtFileToDuration(
      longSrtPath,
      Math.max(6, project.longDurationSec || 24),
      project.vnLongScript,
    );
    project.shortSubtitles = syncSrtFileToDuration(
      shortSrtPath,
      Math.max(6, Math.min(58, project.shortDurationSec || 16)),
      project.vnShortScript,
    );
    syncFileToBqiFolder(longSrtPath, 'TRANSLATION');
    syncFileToBqiFolder(shortSrtPath, 'TRANSLATION');

    writeJsonToBqiFolder('TRANSLATION', `${project.id}_vn_scripts.json`, {
      projectId: project.id,
      vnTitle: project.vnTitle,
      hookText: project.hookText,
      vnLongScript: project.vnLongScript,
      vnShortScript: project.vnShortScript,
      feedbackApplied: feedback,
      noSpeechVerified: project.noSpeechVerified,
      updatedAt: new Date().toISOString(),
    });
    completeLiveStep('editorial', 'Đã tối ưu lại lời thoại tự nhiên hơn và đồng bộ lại phụ đề SRT.');

    updateLiveExecutionStep('translation_voice', `Đang thu âm lại giọng Việt (${project.voiceProfile})...`, 58);
    const redoLongSilent =
      Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnLongScript);
    const redoShortSilent =
      Boolean(project.noSpeechVerified) || isAllInaudibleOrNoSpeech(project.vnShortScript);

    const longVoice = redoLongSilent
      ? await createSilentWavTrack(`vi_long_${project.id}`, project.longDurationSec || 12)
      : Array.isArray(project.longDialogueCues) && project.longDialogueCues.length >= 1
        ? await synthesizeTimestampedDialogueTrack({
            cues: project.longDialogueCues || [],
            targetDurationSec: project.longDurationSec || 24,
            voiceProfile: project.voiceProfile as VoiceProfileId,
            outputBasename: `vi_long_${project.id}`,
            emotionNote: refinedEmotionNote,
          })
        : await synthesizeWithProviderFailover({
            text: project.vnLongScript,
            voiceProfile: project.voiceProfile as VoiceProfileId,
            outputBasename: `vi_long_${project.id}`,
            emotionNote: refinedEmotionNote,
            allowSilentIfEmpty: true,
            targetDurationSec: project.longDurationSec || 24,
          });
    const shortVoice = redoShortSilent
      ? await createSilentWavTrack(`vi_short_${project.id}`, project.shortDurationSec || 12)
      : await synthesizeWithProviderFailover({
          text: project.vnShortScript,
          voiceProfile: project.voiceProfile as VoiceProfileId,
          outputBasename: `vi_short_${project.id}`,
          emotionNote: `${refinedEmotionNote} (Shorts faithful concise pacing)`,
          allowSilentIfEmpty: true,
          targetDurationSec: project.shortDurationSec || 16,
        });

    project.longAudioUrl = longVoice.publicUrl;
    project.shortAudioUrl = shortVoice.publicUrl;
    project.ttsProviderUsed = longVoice.providerUsed;
    syncFileToBqiFolder(longVoice.filePath, 'VOICE');
    syncFileToBqiFolder(shortVoice.filePath, 'VOICE');
    completeLiveStep('translation_voice', `Đã tạo giọng mới (${longVoice.providerUsed}).`);

    const silentPath = path.join(RENDERS_DIR, `purged_video_${project.id}.mp4`);
    if (!fs.existsSync(silentPath)) {
      if (!project.sourceVideoPath || !fs.existsSync(project.sourceVideoPath)) {
        throw new Error('Không tìm thấy video nguồn đã tách tiếng để ghép lại giọng mới.');
      }
      await purgeOriginalAudioTrack(project.sourceVideoPath, project.id);
      project.originalAudioPurged = true;
    }

    updateLiveExecutionStep('production', 'Đang tách nền/thoại, phối giọng mới & dựng lại Video Dài 16:9 + Shorts 9:16...', 78);
    let redoSep = project.audioSeparation;
    if (!redoSep || !fs.existsSync(redoSep.backgroundBedPath)) {
      if (!project.sourceVideoPath || !fs.existsSync(project.sourceVideoPath)) {
        throw new Error(
          'Không tìm thấy tệp video nguồn gốc trên ổ đĩa để tách lại nhạc nền & hiệu ứng âm thanh.',
        );
      }
      redoSep = await separateVocalsAndBackground({
        sourceVideoPath: project.sourceVideoPath,
        projectId: project.id,
        dialogueCues: project.longDialogueCues,
      });
    }
    project.audioSeparation = redoSep;
    const redoSrcDur = Math.max(5.5, await getMediaDurationSec(silentPath));
    const redoShortDur = Math.max(5.5, Math.min(58, redoSrcDur));
    const redoMixLong = await mixVietnameseVoiceWithBackgroundBed({
      backgroundBedPath: redoSep.backgroundBedPath,
      vietnameseVoiceWavPath: longVoice.filePath,
      targetDurationSec: redoSrcDur,
      voiceSpeed: project.voiceSpeed,
      outputBasename: `mixed_vi_long_${project.id}`,
      hasVietnameseSpeech: !redoLongSilent,
    });
    const redoMixShort = await mixVietnameseVoiceWithBackgroundBed({
      backgroundBedPath: redoSep.backgroundBedPath,
      vietnameseVoiceWavPath: shortVoice.filePath,
      targetDurationSec: redoShortDur,
      voiceSpeed: project.voiceSpeed,
      outputBasename: `mixed_vi_short_${project.id}`,
      hasVietnameseSpeech: !redoShortSilent,
    });

    const renders = await renderIndependentDualVideos({
      projectId: project.id,
      silentSourceVideoPath: silentPath,
      longAudioWavPath: redoMixLong.filePath,
      shortAudioWavPath: redoMixShort.filePath,
      longSrtPath,
      shortSrtPath,
      voiceSpeed: project.voiceSpeed,
      audioAlreadyMixed: true,
      allowSilentAudio: redoSep.method === 'no_audio_source',
    });

    project.longVideoUrl = renders.outputLongUrl;
    project.shortVideoUrl = renders.outputShortUrl;
    project.outputLongPath = renders.outputLongPath;
    project.outputShortPath = renders.outputShortPath;
    project.outputLongUrl = renders.outputLongUrl;
    project.outputShortUrl = renders.outputShortUrl;
    project.outputLongDownloadUrl = renders.outputLongDownloadUrl;
    project.outputShortDownloadUrl = renders.outputShortDownloadUrl;
    project.outputVerifiedPlayable = renders.outputVerifiedPlayable;
    project.longThumbUrl = renders.longThumbUrl;
    project.shortThumbUrl = renders.shortThumbUrl;
    project.longDurationSec = Math.round(renders.longDurationSec);
    project.shortDurationSec = Math.round(renders.shortDurationSec);
    if (fs.existsSync(longSrtPath)) {
      project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
      syncFileToBqiFolder(longSrtPath, 'TRANSLATION');
    }
    if (fs.existsSync(shortSrtPath)) {
      project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');
      syncFileToBqiFolder(shortSrtPath, 'TRANSLATION');
    }
    syncFileToBqiFolder(renders.longVideoPath, 'FINAL_LONG');
    syncFileToBqiFolder(renders.shortVideoPath, 'FINAL_SHORTS');
    const redoGroup = resolveContentGroup(project.detectedGenre || project.contentGroup, project.vnTitle || project.title, Boolean(project.episodeNumber));
    project.contentGroup = project.contentGroup || redoGroup.label;
    syncGroupedVideoToBqiFolder(renders.longVideoPath, redoGroup.slug, 'Long_Videos');
    syncGroupedVideoToBqiFolder(renders.shortVideoPath, redoGroup.slug, 'Shorts');
    completeLiveStep('production', `Đã cập nhật MP4 mới vào output/ & BQI_P11/06_FINAL_VIDEOS/ (Nhóm: ${project.contentGroup}).`);

    updateLiveExecutionStep('qa', 'Đang kiểm định QA 5 tầng cho bản dựng giọng mới...', 92);
    project.qaResult = await runQualityAssuranceAudit({
      longVideoPath: renders.longVideoPath,
      shortVideoPath: renders.shortVideoPath,
      originalAudioPurged: project.originalAudioPurged,
      longSrtContent: project.longSubtitles,
      shortSrtContent: project.shortSubtitles,
      hookText: project.hookText,
      longScript: project.vnLongScript,
      shortScript: project.vnShortScript,
      scenePlan: project.scenePlan,
      noSpeechVerified: Boolean(project.noSpeechVerified),
      audioSeparation: project.audioSeparation,
    });
    project.updatedAt = new Date().toISOString();
    nexusStorage.save();

    finishLiveExecution(
      `Đã làm lại giọng thuyết minh & dựng lại Long/Shorts cho "${project.vnTitle || project.title}".`,
      project.id,
      project.vnTitle || project.title,
    );
    return project;
  } catch (err) {
    failLiveExecution(err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    activeProjectRuns.delete(projectId);
  }
}

export function isCaptionLikeTranscript(text?: string | null, title?: string | null): boolean {
  const cleaned = (text || '').trim();
  if (!cleaned || isNoSpeechTranscript(cleaned)) return true;

  const normText = cleaned.replace(/\s+/g, ' ').toLowerCase();
  const normTitle = (title || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (normTitle && normText === normTitle) return true;

  // Detect hashtag-stuffed post captions from Douyin feed (not plain spoken dialogue)
  const hashtagCount = (cleaned.match(/#[^\s#]+/g) || []).length;
  if (hashtagCount >= 2) return true;
  if (hashtagCount >= 1 && /(#douyin|#抖音|#热点|#热门|#上热门|#搞笑|#情感|#动漫|#短剧|@\S+)/i.test(cleaned)) {
    return true;
  }
  if (/^douyin\s*video\s*[·(]/i.test(cleaned) || /^douyin\s*video\s*từ\s+/i.test(cleaned)) {
    return true;
  }
  return false;
}

function buildConnectedSourcesSummary(): AutopilotRecommendation['connectedSources'] {
  const state = nexusStorage.getState();
  const lastAudit = state.lastViralAudit;
  const winner = lastAudit?.winner || null;

  const scoredTrends = state.trends.filter(
    (t) => t.filterStatus !== 'rejected' && (t.potentialScore || 0) > 0,
  );
  const readyLocalTrends = state.trends.filter((t) => Boolean(resolveTrendSourceFilePath(t)));
  const uploadedLocalTrends = readyLocalTrends.filter((t) => t.sourceAcquisitionStatus === 'uploaded_local');
  const longTrends = state.trends.filter(
    (t) => t.filterStatus !== 'rejected' && (t.durationSec || 0) >= 120,
  );
  const seriesCount = (state.seriesWatchlist || []).length;

  return {
    aiAnalysis: {
      active: Boolean(winner || scoredTrends.length > 0),
      summary: winner
        ? `Quán quân kiểm định: ${winner.title.slice(0, 48)} (${winner.viralCompositeScore}đ)`
        : scoredTrends.length > 0
          ? `${scoredTrends.length} video đã chấm điểm 9 yếu tố AI`
          : 'Chưa có dữ liệu phân tích AI',
      winnerTrendId: winner?.trendId,
      winnerTitle: winner?.title,
      scoredTrendsCount: scoredTrends.length,
    },
    videoDiscovery: {
      active: readyLocalTrends.length > 0,
      summary:
        readyLocalTrends.length > 0
          ? `${readyLocalTrends.length} MP4 thật sẵn sàng (${uploadedLocalTrends.length} tải lên thủ công)`
          : 'Chưa có MP4 thật trong BQI_P11/01_DOUYIN_SOURCES/',
      readyLocalCount: readyLocalTrends.length,
      uploadedCount: uploadedLocalTrends.length,
      topLocalTitle: readyLocalTrends[0]?.title,
    },
    douyinRadar: {
      active: state.trends.some((t) => t.dataCompleteness !== 'sample_dataset'),
      summary:
        longTrends.length > 0
          ? `${state.trends.length} video radar · ${longTrends.length} video >=2 phút · ${seriesCount} series`
          : `${state.trends.length} video radar · ${seriesCount} series đang theo dõi`,
      trendsCount: state.trends.length,
      longTrendsCount: longTrends.length,
      seriesCount,
    },
  };
}

export function selectBestAutopilotCandidate(): {
  trend: DouyinTrendItem;
  localVideoPath?: string;
  compositeScore: number;
  source: AutopilotRecommendation['source'];
  sourceLabel: string;
  reasons: string[];
  isSeriesFollowUp: boolean;
  isViralWinner: boolean;
} | null {
  const state = nexusStorage.getState();
  const usedDouyinIds = loadUsedDouyinIds();
  const producedTrendIds = new Set(state.projects.map((p) => p.trendId).filter(Boolean));
  const producedSourceFiles = new Set(
    state.projects
      .map((p) => (p.sourceVideoPath ? path.basename(p.sourceVideoPath) : ''))
      .filter(Boolean),
  );
  const winnerTrendId = state.lastViralAudit?.winner?.trendId;
  const watchlist = state.seriesWatchlist || [];

  // BQI.P11 strict autopilot rule:
  // 1) Must be explicitly approved AND not failed content verification (spoken dialogue required)
  // 2) Duration >= 120 seconds (>= 2 minutes)
  // 3) NEVER repeat any previously produced video (trendId, douyinId ledger, or source filename)
  const eligible = state.trends.filter((t) => {
    if (t.filterStatus !== 'approved') return false;
    if (t.contentVerification && (!t.contentVerification.verified || t.contentVerification.dialogueClarity === 'none')) {
      return false;
    }
    if ((t.durationSec || 0) < 120) return false;
    if (producedTrendIds.has(t.id)) return false;
    if (t.douyinId && usedDouyinIds.has(t.douyinId)) return false;
    if (t.sourceFileName && producedSourceFiles.has(t.sourceFileName)) return false;
    const localPath = resolveTrendSourceFilePath(t);
    if (localPath) return true;
    return t.dataCompleteness !== 'sample_dataset' && Boolean(t.videoDownloadUrl || t.sourceUrl);
  });

  if (eligible.length === 0) return null;

  const ranked = eligible
    .map((trend) => {
      const localVideoPath = resolveTrendSourceFilePath(trend);
      const hasLocal = Boolean(localVideoPath);
      const isProduced = producedTrendIds.has(trend.id);
      const isViralWinner = Boolean(winnerTrendId && trend.id === winnerTrendId);
      const isLong = (trend.durationSec || 0) >= 120;
      const ceoDelta = trend.scoreBreakdown?.ceoAdjustedDelta ?? 0;

      const isSeriesFollowUp = Boolean(
        trend.episodeNumber &&
          watchlist.some(
            (w) =>
              (trend.seriesKey && w.seriesKey === trend.seriesKey) ||
              w.creator.toLowerCase() === (trend.creator || '').toLowerCase(),
          ),
      );

      let score = trend.potentialScore || 0;
      const reasons: string[] = [];

      if (hasLocal) {
        score += 32;
        reasons.push(
          trend.sourceAcquisitionStatus === 'uploaded_local'
            ? 'Đã nạp MP4 trực tiếp từ máy'
            : 'Đã có tệp MP4 thật trong BQI_P11',
        );
      } else {
        reasons.push('Có link Douyin thật (sẽ tự động tải MP4 trước khi dựng)');
      }

      if (isViralWinner) {
        score += 40;
        reasons.push('Quán quân kiểm định thịnh hành AI');
      }
      if (!isProduced) {
        score += 18;
        reasons.push('Chưa từng sản xuất');
      } else {
        score -= 10;
      }
      if (isLong) {
        score += 14;
        reasons.push(`Video dài ${Math.floor((trend.durationSec || 0) / 60)}p${(trend.durationSec || 0) % 60}s (>=2 phút)`);
      }
      if (isSeriesFollowUp) {
        score += 12;
        reasons.push(`Nối tiếp series (Tập ${trend.episodeNumber})`);
      }
      if (trend.ageHours && trend.ageHours <= 168) {
        score += Math.max(0, 8 - Math.floor(trend.ageHours / 24));
      }
      if (ceoDelta !== 0) {
        score += ceoDelta;
        reasons.push(`Điều chỉnh CEO (${ceoDelta > 0 ? '+' : ''}${ceoDelta})`);
      }

      let source: AutopilotRecommendation['source'] = 'douyin_radar_top';
      let sourceLabel = 'Radar Xu hướng Douyin';
      if (isViralWinner) {
        source = 'viral_audit_winner';
        sourceLabel = 'Phân tích Nội dung AI (Quán quân)';
      } else if (hasLocal) {
        source = 'discovered_local_video';
        sourceLabel = 'Khám phá & Nạp Video (MP4 sẵn sàng)';
      }

      return {
        trend,
        localVideoPath,
        compositeScore: Number(score.toFixed(1)),
        source,
        sourceLabel,
        reasons,
        isSeriesFollowUp,
        isViralWinner,
      };
    })
    .sort((a, b) => b.compositeScore - a.compositeScore);

  return ranked[0] || null;
}

export function getAutopilotRecommendation(): AutopilotRecommendation {
  const connectedSources = buildConnectedSourcesSummary();
  const best = selectBestAutopilotCandidate();
  if (!best) {
    return {
      source: 'none',
      sourceLabel: 'Chưa có video ứng viên',
      title: 'Chưa có video Douyin thật nào được nạp hoặc quét',
      compositeScore: 0,
      hasLocalMp4: false,
      reasons: ['Hãy quét Radar Douyin, tìm video theo chủ đề hoặc tải tệp .mp4 lên.'],
      connectedSources,
    };
  }
  return {
    source: best.source,
    sourceLabel: best.sourceLabel,
    trendId: best.trend.id,
    douyinId: best.trend.douyinId,
    title: best.trend.title,
    creator: best.trend.creator,
    category: best.trend.category,
    contentGroup: best.trend.contentGroup,
    durationSec: best.trend.durationSec,
    potentialScore: best.trend.potentialScore,
    compositeScore: best.compositeScore,
    localVideoPath: best.localVideoPath,
    sourceUrl: best.trend.sourceUrl,
    videoDownloadUrl: best.trend.videoDownloadUrl,
    hasLocalMp4: Boolean(best.localVideoPath),
    isSeriesFollowUp: best.isSeriesFollowUp,
    isViralWinner: best.isViralWinner,
    reasons: best.reasons,
    connectedSources,
  };
}

function purgeDirectoryFiles(dirPath: string): number {
  let deleted = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        deleted += purgeDirectoryFiles(full);
        try {
          if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
        } catch {
          // ignore
        }
      } else {
        try {
          fs.unlinkSync(full);
          deleted += 1;
        } catch {
          // ignore locked files
        }
      }
    }
  } catch {
    // ignore missing dir
  }
  return deleted;
}

export function resetAllVideosAndSources(options?: { clearUsedLedger?: boolean }): {
  ok: boolean;
  clearedProjects: number;
  clearedTrends: number;
  clearedSchedules: number;
  clearedJobs: number;
  clearedAssets: number;
  deletedFiles: number;
  usedLedgerCleared: boolean;
  resetAt: string;
} {
  if (isExecutionBusy() || activeProjectRuns.size > 0) {
    throw new Error('Hệ thống đang xử lý 1 video. Vui lòng chờ hoàn tất trước khi reset toàn bộ dữ liệu video.');
  }

  const state = nexusStorage.getState();
  const clearedProjects = state.projects.length;
  const clearedTrends = state.trends.length;
  const clearedSchedules = state.schedules.length;
  const clearedJobs = state.jobs.length;
  const clearedAssets = state.assets.length;

  state.projects = [];
  state.trends = [];
  state.trendCategoryHistory = [];
  state.schedules = [];
  state.jobs = [];
  state.assets = [];
  state.reports = [];
  state.seriesWatchlist = [];
  state.lastViralAudit = null;
  state.analysisCache = {};

  const targetDirs = [
    OUTPUT_DIR,
    BQI_FOLDERS.DOUYIN_SOURCES,
    BQI_FOLDERS.ANALYSIS,
    BQI_FOLDERS.TRANSLATION,
    BQI_FOLDERS.VOICE,
    BQI_FOLDERS.EDITING,
    BQI_FOLDERS.FINAL_LONG,
    BQI_FOLDERS.FINAL_SHORTS,
    BQI_FOLDERS.FINAL_GROUPS,
    UPLOADS_DIR,
    RENDERS_DIR,
    AUDIO_DIR,
    THUMBS_DIR,
    SUBS_DIR,
  ];

  let deletedFiles = 0;
  for (const dir of targetDirs) {
    deletedFiles += purgeDirectoryFiles(dir);
  }

  const clearUsedLedger = options?.clearUsedLedger !== false;
  if (clearUsedLedger) {
    clearUsedDouyinIds();
  }

  const nowIso = new Date().toISOString();
  liveExecution = {
    executionId: `reset_${Date.now()}`,
    status: 'idle',
    mode: 'one_click_autopilot',
    currentDepartment: 'executive',
    currentLocation: 'Trung Tâm Điều Hành CEO',
    currentAction: `Đã reset toàn bộ ${clearedProjects} dự án, ${clearedTrends} video Douyin và ${deletedFiles} tệp cũ. Hệ thống sẵn sàng nhận video mới (>= 2 phút, lấy từng video 1).`,
    progressPct: 0,
    currentStepIndex: 0,
    totalSteps: CANONICAL_STATIONS.length,
    updatedAt: nowIso,
    steps: createDefaultSteps(),
  };

  lastAutoDouyinReplenishMs = 0;
  lastAutoDiscoveryEmptyMs = 0;

  nexusStorage.appendLog({
    level: 'warn',
    code: 'SYSTEM_VIDEOS_RESET',
    agent: 'Executive CEO Agent',
    message: `Đã reset toàn bộ video: xóa ${clearedProjects} dự án, ${clearedTrends} xu hướng, ${clearedSchedules} lịch đăng, ${clearedJobs} tác vụ và ${deletedFiles} tệp media. Giữ nguyên cài đặt/API/OAuth.`,
  });
  nexusStorage.save();

  return {
    ok: true,
    clearedProjects,
    clearedTrends,
    clearedSchedules,
    clearedJobs,
    clearedAssets,
    deletedFiles,
    usedLedgerCleared: clearUsedLedger,
    resetAt: nowIso,
  };
}

function scoreDailyProjectCandidate(
  project: ProductionProjectItem,
  trend: DouyinTrendItem | undefined,
): {
  qualityScore: number;
  qaPassRatio: number;
  translationAccuracyScore: number;
  meanVolumeDb: number | null;
  backgroundPreserved: boolean;
  potentialScore: number;
  reasons: string[];
} {
  const levels = project.qaResult?.levels || [];
  const passCount = levels.filter((l) => l.status === 'PASS').length;
  const qaPassRatio = levels.length > 0 ? passCount / levels.length : project.qaResult?.passed ? 1 : 0;
  const qaPoints = qaPassRatio * 30;

  const translationAccuracyScore =
    typeof project.translationAudit?.accuracyScore === 'number'
      ? Math.max(0, Math.min(100, project.translationAudit.accuracyScore))
      : project.vnLongScript?.trim()
        ? 80
        : 0;
  const translationPoints = (translationAccuracyScore / 100) * 25;

  const meanVolumeDb =
    typeof project.qaResult?.longProbe?.meanVolumeDb === 'number'
      ? Number(project.qaResult.longProbe.meanVolumeDb.toFixed(1))
      : null;
  let audioPoints = project.originalAudioPurged ? 6 : 0;
  const backgroundPreserved = Boolean(project.audioSeparation?.backgroundPreserved);
  if (backgroundPreserved) audioPoints += 5;
  if (meanVolumeDb !== null) {
    const dist = Math.abs(meanVolumeDb - -17.5);
    audioPoints += Math.max(0, 9 - Math.min(9, dist * 1.1));
  }

  const potentialScore = trend?.potentialScore ?? 65;
  const trendPoints = Math.min(15, (potentialScore / 100) * 15);

  const dur = project.longDurationSec || 0;
  const durationPoints = dur >= 360 ? 10 : dur >= 240 ? 8.5 : dur >= 120 ? 7 : 0;

  const qualityScore = Number(
    (qaPoints + translationPoints + audioPoints + trendPoints + durationPoints).toFixed(1),
  );

  const reasons: string[] = [];
  if (qaPassRatio >= 1) reasons.push('QA 5 tầng đạt 100%');
  if (translationAccuracyScore >= 90) reasons.push(`Dịch sát thoại gốc ${translationAccuracyScore}/100`);
  else if (translationAccuracyScore > 0) reasons.push(`Có bản dịch Việt (${translationAccuracyScore}/100)`);
  if (backgroundPreserved) reasons.push('Giữ nhạc nền & tách thoại gốc');
  if (meanVolumeDb !== null) reasons.push(`Âm lượng ${meanVolumeDb} dB`);
  if (dur >= 120) reasons.push(`Thời lượng ${Math.floor(dur / 60)}p${dur % 60}s`);
  if (trend?.views) reasons.push(`${trend.views.toLocaleString('vi-VN')} lượt xem Douyin`);

  return {
    qualityScore,
    qaPassRatio,
    translationAccuracyScore,
    meanVolumeDb,
    backgroundPreserved,
    potentialScore,
    reasons,
  };
}

export function getDailyTopSelectionSummary(): DailyTopSelectionSummary {
  const state = nexusStorage.getState();
  const tz = state.settings.timezone || 'Asia/Ho_Chi_Minh';
  const localNow = getLocalDateParts(tz);
  const publishHour = typeof state.settings.longPublishHour === 'number' ? state.settings.longPublishHour : 20;
  const topLimit = Math.max(1, state.settings.dailyTopPublishCount ?? 2);

  const todayProjects = state.projects.filter(
    (p) => getLocalDateParts(tz, new Date(p.createdAt || Date.now())).dateLocal === localNow.dateLocal,
  );
  const qualified = todayProjects.filter(
    (p) =>
      p.qaResult?.passed &&
      !p.noSpeechVerified &&
      Boolean(p.vnLongScript?.trim()) &&
      (p.longDurationSec || 0) >= 120,
  );

  const selectionState =
    state.dailyTopSelection?.date === localNow.dateLocal ? state.dailyTopSelection : null;
  const selectedSet = new Set(selectionState?.selectedProjectIds || []);
  const publishedSet = new Set(selectionState?.publishedProjectIds || []);

  const ranked = qualified
    .map((p) => {
      const trend = state.trends.find((t) => t.id === p.trendId);
      const metrics = scoreDailyProjectCandidate(p, trend);
      return { p, trend, metrics };
    })
    .sort((a, b) => b.metrics.qualityScore - a.metrics.qualityScore);

  const candidates: DailyTopVideoCandidate[] = ranked.map(({ p, metrics }, idx) => {
    const published = Boolean(p.youtubeLongId) || publishedSet.has(p.id);
    const selected = selectedSet.has(p.id) || idx < topLimit;
    return {
      rank: idx + 1,
      projectId: p.id,
      title: p.vnTitle || p.title,
      douyinId: p.douyinId,
      sourceUrl: p.sourceUrl,
      createdAt: p.createdAt,
      durationSec: p.longDurationSec || 0,
      qualityScore: metrics.qualityScore,
      qaPassRatio: metrics.qaPassRatio,
      translationAccuracyScore: metrics.translationAccuracyScore,
      meanVolumeDb: metrics.meanVolumeDb,
      backgroundPreserved: metrics.backgroundPreserved,
      potentialScore: metrics.potentialScore,
      selectedForTop: selected,
      publishedToYouTube: published,
      youtubeUrl: p.youtubeLongUrl,
      reasons: metrics.reasons,
    };
  });

  return {
    dateLocal: localNow.dateLocal,
    timezone: tz,
    currentLocalTime: localNow.timeStr,
    currentLocalHour: localNow.hour,
    publishHour,
    pastPublishWindow: localNow.hour >= publishHour,
    topLimit,
    totalProducedToday: todayProjects.length,
    qualifiedCount: qualified.length,
    selectedIds: selectionState?.selectedProjectIds || candidates.slice(0, topLimit).map((c) => c.projectId),
    publishedIds: candidates.filter((c) => c.publishedToYouTube).map((c) => c.projectId),
    hasYouTubeSessionToken: Boolean(latestSessionYouTubeToken),
    candidates,
  };
}

export async function selectAndPublishTopDailyVideos(options?: {
  topN?: number;
  force?: boolean;
  youtubeAccessToken?: string;
}): Promise<{
  summary: DailyTopSelectionSummary;
  newlyPublishedCount: number;
  scheduledCount: number;
  errors: string[];
  message: string;
}> {
  const state = nexusStorage.getState();
  const tz = state.settings.timezone || 'Asia/Ho_Chi_Minh';
  const localNow = getLocalDateParts(tz);
  const topN = Math.max(1, options?.topN ?? state.settings.dailyTopPublishCount ?? 2);
  const publishHour = typeof state.settings.longPublishHour === 'number' ? state.settings.longPublishHour : 20;
  const token = options?.youtubeAccessToken || latestSessionYouTubeToken || undefined;

  if (!options?.force && localNow.hour < publishHour) {
    const summary = getDailyTopSelectionSummary();
    return {
      summary,
      newlyPublishedCount: 0,
      scheduledCount: 0,
      errors: [],
      message: `Chưa đến khung giờ ${publishHour}:00 (${localNow.timeStr}). Đang tiếp tục sản xuất để bình chọn Top ${topN} tốt nhất trong ngày.`,
    };
  }

  const summaryBefore = getDailyTopSelectionSummary();
  const topCandidates = summaryBefore.candidates.slice(0, topN);
  if (topCandidates.length === 0) {
    return {
      summary: summaryBefore,
      newlyPublishedCount: 0,
      scheduledCount: 0,
      errors: [],
      message: `Hôm nay (${localNow.dateLocal}) chưa có video đạt chuẩn QA + có lời thoại dịch Việt >= 2 phút để chọn đăng YouTube.`,
    };
  }

  const existingPublished =
    state.dailyTopSelection?.date === localNow.dateLocal
      ? [...state.dailyTopSelection.publishedProjectIds]
      : [];
  const publishedSet = new Set(existingPublished);
  const selectedIds = topCandidates.map((c) => c.projectId);
  const errors: string[] = [];
  let newlyPublishedCount = 0;
  let scheduledCount = 0;

  for (let i = 0; i < topCandidates.length; i += 1) {
    const cand = topCandidates[i];
    const proj = state.projects.find((p) => p.id === cand.projectId);
    if (!proj) continue;
    if (publishedSet.has(proj.id) || proj.youtubeLongId) {
      publishedSet.add(proj.id);
      continue;
    }

    ensureSchedulesForProject(proj);
    const longSlot = state.schedules.find((s) => s.projectId === proj.id && s.format === 'long');
    if (longSlot) {
      // Stagger scheduled times at 20:05 and 20:30 local date if not publishing immediately
      const targetMin = i === 0 ? 5 : Math.min(55, 5 + i * 25);
      const localSlotDate = new Date(`${localNow.dateLocal}T${String(publishHour).padStart(2, '0')}:${String(targetMin).padStart(2, '0')}:00+07:00`);
      if (localSlotDate.getTime() > Date.now()) {
        longSlot.scheduledAtIso = localSlotDate.toISOString();
      }
      longSlot.updatedAt = new Date().toISOString();
      scheduledCount += 1;

      if (token && longSlot.status !== 'published' && !longSlot.youtubeVideoId) {
        try {
          await publishScheduleToYouTube(longSlot.id, token, true);
          publishedSet.add(proj.id);
          newlyPublishedCount += 1;
        } catch (err) {
          errors.push(`${proj.vnTitle || proj.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  state.dailyTopSelection = {
    date: localNow.dateLocal,
    selectedProjectIds: selectedIds,
    publishedProjectIds: Array.from(publishedSet),
    selectedAt: new Date().toISOString(),
  };

  nexusStorage.appendLog({
    level: newlyPublishedCount > 0 ? 'success' : 'info',
    code: 'DAILY_TOP2_SELECTED',
    agent: 'YouTube Distribution Agent',
    message:
      newlyPublishedCount > 0
        ? `Sau ${publishHour}:00 đã chọn Top ${topCandidates.length}/${summaryBefore.qualifiedCount} video tốt nhất hôm nay và đăng ${newlyPublishedCount} video lên YouTube.`
        : `Sau ${publishHour}:00 đã khóa Top ${topCandidates.length}/${summaryBefore.qualifiedCount} video tốt nhất hôm nay vào hàng đợi đăng YouTube${token ? '' : ' (cần kết nối YouTube OAuth để tự đẩy lên kênh)'}.`,
  });
  nexusStorage.save();

  const summary = getDailyTopSelectionSummary();
  const message =
    newlyPublishedCount > 0
      ? `Đã chọn Top ${topCandidates.length}/${summaryBefore.qualifiedCount} video tốt nhất ngày ${localNow.dateLocal} và đăng thành công ${newlyPublishedCount} video lên YouTube.`
      : `Đã bình chọn Top ${topCandidates.length}/${summaryBefore.qualifiedCount} video tốt nhất ngày ${localNow.dateLocal} (${topCandidates.map((c) => `${c.qualityScore}đ`).join(', ')})${token ? '' : ' — hãy kết nối YouTube OAuth để tự động tải lên kênh'}.`;

  return {
    summary,
    newlyPublishedCount,
    scheduledCount,
    errors,
    message,
  };
}


