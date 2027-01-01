import 'dotenv/config';
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  type AuthenticatedRequest,
  issueMediaTicket,
  requireFirebaseAuth,
  requireFirebaseAuthOrMediaTicket,
} from './server/auth.ts';
import { runFullSystemAudit, runSelfOptimizationCycle } from './server/auditEngine.ts';
import {
  adjustTrendPriorityByCeo,
  attachUploadedMp4ToTrend,
  downloadAndIngestDouyinUrl,
  ensureExistingTrendsHavePlayableMedia,
  fetchLongMultiTopicBatchAndAudit,
  ingestManualLicensedTrend,
  resolveTrendSourceFilePath,
  runDouyinRadarScan,
  runFinalViralWinnerAudit,
  searchDouyinVideosByTopic,
} from './server/douyinAdapter.ts';
import {
  buildVietnameseDualScriptsWithGemini,
  extractExactVideoDialogueWithGemini,
  isAllInaudibleOrNoSpeech,
  isNoSpeechTranscript,
  stripInaudibleMarkersForTTS,
  transcribeAudioWithGemini,
  verifyTranslationAgainstSourceAudioWithGemini,
} from './server/geminiService.ts';
import {
  computePerformanceLearningSummary,
  createControlledExperiment,
  resolveControlledExperiment,
} from './server/learningEngine.ts';
import {
  buildDailyExecutiveReport,
  captureLastYouTubeToken,
  ensureSchedulesForProject,
  getAssistantSupervisorState,
  getAutopilotRecommendation,
  getDailyTopSelectionSummary,
  getLiveExecutionState,
  isCaptionLikeTranscript,
  isExecutionBusy,
  publishScheduleToYouTube,
  reconcileOutputDirFromProjects,
  redoVoiceoverForProject,
  resetAllVideosAndSources,
  retryDeadLetterJob,
  runAutonomousSelfHealCycle,
  runFullProductionPipeline,
  runOneClickAutonomousCycle,
  runSelfHealingDiagnostics,
  selectAndPublishTopDailyVideos,
  startBackgroundWorkerLoop,
  syncReportMetricsFromYouTube,
  updateSupervisorYouTubeStatus,
} from './server/orchestrator.ts';
import { getResourceManagerSnapshot } from './server/resourceManager.ts';
import {
  AUDIO_DIR,
  BQI_FOLDERS,
  BQI_P11_ROOT,
  mirrorToOutputDir,
  nexusStorage,
  OUTPUT_DIR,
  RENDERS_DIR,
  resolveContentGroup,
  SUBS_DIR,
  syncFileToBqiFolderIfNeeded,
  THUMBS_DIR,
  UPLOADS_DIR,
} from './server/storage.ts';
import { processVoiceAssistantCommand } from './server/voiceAssistant.ts';
import { verifyPlayableOutputMp4, writeSrtFile } from './server/videoEngine.ts';
import {
  listAvailableTTSProviders,
  synthesizeWithProviderFailover,
} from './server/voiceProviderAdapter.ts';
import {
  diagnoseYouTubeConnection,
  fetchYouTubeChannelSummary,
  YouTubeApiError,
} from './server/youtubeService.ts';
import {
  type ProductionProjectItem,
  VOICE_PROFILES,
  type VoiceProfileId,
} from './src/types/nexus.ts';

const PORT = 3000;
const VALID_VOICE_PROFILE_IDS = new Set<string>(VOICE_PROFILES.map((v) => v.id));

function safeDecodeUriParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

// Simple in-memory per-UID rate limiter for API mutations with periodic pruning
const rateMap = new Map<string, { count: number; resetAt: number }>();
function rateLimit(req: AuthenticatedRequest, res: express.Response, next: express.NextFunction): void {
  const key = req.userUid || req.ip || 'anon';
  const now = Date.now();
  if (rateMap.size > 500) {
    for (const [k, b] of rateMap.entries()) {
      if (now > b.resetAt) rateMap.delete(k);
    }
  }
  const bucket = rateMap.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateMap.set(key, { count: 1, resetAt: now + 60_000 });
    next();
    return;
  }
  bucket.count += 1;
  if (bucket.count > 120) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait before sending more requests.' });
    return;
  }
  next();
}

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 250 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^(video|audio)\//.test(file.mimetype) ||
      /\.(mp4|m4v|mov|webm|mkv|avi|flv|3gp|ts|mp3|wav|ogg|m4a)$/i.test(file.originalname);
    cb(null, ok);
  },
});

function resolveBqiFileWithFallback(rel: string): string | null {
  const normalizedRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(BQI_P11_ROOT, normalizedRel);
  if (!resolved.startsWith(BQI_P11_ROOT + path.sep)) {
    return null;
  }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return resolved;
  }

  const baseName = path.basename(normalizedRel);
  if (!baseName) return null;

  const fallbackCandidates: Array<{ dir: string; targetFolder: keyof typeof BQI_FOLDERS }> = [];
  if (normalizedRel.startsWith('01_DOUYIN_SOURCES/')) {
    fallbackCandidates.push({ dir: UPLOADS_DIR, targetFolder: 'DOUYIN_SOURCES' });
  } else if (normalizedRel.startsWith('03_TRANSLATION/')) {
    fallbackCandidates.push({ dir: SUBS_DIR, targetFolder: 'TRANSLATION' });
  } else if (normalizedRel.startsWith('04_VOICE/')) {
    fallbackCandidates.push({ dir: AUDIO_DIR, targetFolder: 'VOICE' });
  } else if (normalizedRel.startsWith('05_EDITING/')) {
    fallbackCandidates.push({ dir: RENDERS_DIR, targetFolder: 'EDITING' });
  } else if (normalizedRel.startsWith('06_FINAL_VIDEOS/Long_Videos/')) {
    fallbackCandidates.push(
      { dir: RENDERS_DIR, targetFolder: 'FINAL_LONG' },
      { dir: THUMBS_DIR, targetFolder: 'FINAL_LONG' },
    );
  } else if (normalizedRel.startsWith('06_FINAL_VIDEOS/Shorts/')) {
    fallbackCandidates.push(
      { dir: RENDERS_DIR, targetFolder: 'FINAL_SHORTS' },
      { dir: THUMBS_DIR, targetFolder: 'FINAL_SHORTS' },
    );
  } else if (normalizedRel.startsWith('06_FINAL_VIDEOS/Theo_Nhom/')) {
    fallbackCandidates.push(
      { dir: RENDERS_DIR, targetFolder: 'FINAL_GROUPS' },
      { dir: THUMBS_DIR, targetFolder: 'FINAL_GROUPS' },
    );
  }

  for (const c of fallbackCandidates) {
    const candidate = path.resolve(c.dir, baseName);
    if (candidate.startsWith(c.dir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      // Opportunistically heal missing mirror for flat BQI folders
      if (c.targetFolder !== 'FINAL_GROUPS') {
        syncFileToBqiFolderIfNeeded(candidate, c.targetFolder, baseName);
      }
      return candidate;
    }
  }
  return null;
}

function resolveOutputFileWithFallback(rawName: string): string | null {
  const safeName = path.basename(rawName);
  if (!safeName || safeName === '.' || safeName === '..') return null;

  const candidates = [
    path.resolve(OUTPUT_DIR, safeName),
    path.resolve(RENDERS_DIR, safeName),
    path.resolve(BQI_FOLDERS.FINAL_LONG, safeName),
    path.resolve(BQI_FOLDERS.FINAL_SHORTS, safeName),
  ];

  const allowedDirs = [OUTPUT_DIR, RENDERS_DIR, BQI_FOLDERS.FINAL_LONG, BQI_FOLDERS.FINAL_SHORTS];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const dir = allowedDirs[i];
    if (cand.startsWith(dir + path.sep) && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      if (i > 0 && /\.mp4$/i.test(safeName)) {
        mirrorToOutputDir(cand, safeName);
      }
      return cand;
    }
  }
  return null;
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  nexusStorage.appendLog({
    level: 'info',
    code: 'BOOT_SEQUENCE_INIT',
    agent: 'Executive CEO Agent',
    message: 'BQI NEXUS MEDIA core server initializing...',
  });

  // Public health probe (no secrets exposed)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'BQI NEXUS MEDIA', timestamp: new Date().toISOString() });
  });

  // Protected static media streaming inside BQI_P11 structured workspace (with .nexus-data/ mirror fallback)
  app.get(/^\/api\/media\/bqi\/(.+)$/, requireFirebaseAuthOrMediaTicket, (req, res) => {
    const decoded = safeDecodeUriParam(req.params[0] || '');
    if (decoded === null) {
      res.status(400).json({ error: 'Invalid media path encoding.' });
      return;
    }
    const resolved = resolveBqiFileWithFallback(decoded);
    if (!resolved) {
      res.status(404).json({ error: 'BQI_P11 file not found.' });
      return;
    }
    if (/\.mp4$/i.test(resolved)) {
      res.setHeader('Content-Type', 'video/mp4');
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.sendFile(resolved, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: 'Unable to stream requested file.' });
      }
    });
  });

  // Protected direct PC download (Content-Disposition: attachment) from BQI_P11 (with .nexus-data/ mirror fallback)
  app.get(/^\/api\/download\/bqi\/(.+)$/, requireFirebaseAuthOrMediaTicket, (req, res) => {
    const decoded = safeDecodeUriParam(req.params[0] || '');
    if (decoded === null) {
      res.status(400).json({ error: 'Invalid download path encoding.' });
      return;
    }
    const resolved = resolveBqiFileWithFallback(decoded);
    if (!resolved) {
      res.status(404).json({ error: 'BQI_P11 file not found.' });
      return;
    }
    res.download(resolved, path.basename(resolved), (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'File download interrupted.' });
      }
    });
  });

  // Protected finalized MP4 streaming directly from ./output/ (with full HTTP 206 Range playback)
  app.get('/api/media/output/:filename', requireFirebaseAuthOrMediaTicket, (req, res) => {
    const resolved = resolveOutputFileWithFallback(req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: 'Không tìm thấy tệp video thành phẩm trong output/.' });
      return;
    }
    if (/\.mp4$/i.test(resolved)) {
      res.setHeader('Content-Type', 'video/mp4');
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(resolved, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: 'Không thể phát tệp video thành phẩm.' });
      }
    });
  });

  // Protected direct download (Content-Disposition: attachment) from ./output/
  app.get('/api/download/output/:filename', requireFirebaseAuthOrMediaTicket, (req, res) => {
    const resolved = resolveOutputFileWithFallback(req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: 'Không tìm thấy tệp video thành phẩm để tải xuống.' });
      return;
    }
    res.download(resolved, path.basename(resolved), (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Quá trình tải video xuống bị gián đoạn.' });
      }
    });
  });

  // Protected direct download from renders/ (falls back to output/ or BQI_P11/)
  app.get('/api/download/renders/:filename', requireFirebaseAuthOrMediaTicket, (req, res) => {
    const resolved = resolveOutputFileWithFallback(req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: 'Không tìm thấy tệp video render để tải xuống.' });
      return;
    }
    res.download(resolved, path.basename(resolved), (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Quá trình tải video xuống bị gián đoạn.' });
      }
    });
  });

  // Protected static media streaming with auth/ticket & strict path confinement
  app.get('/api/media/:folder/:filename', requireFirebaseAuthOrMediaTicket, (req, res) => {
    const folderMap: Record<string, string> = {
      audio: AUDIO_DIR,
      renders: RENDERS_DIR,
      thumbs: THUMBS_DIR,
      uploads: UPLOADS_DIR,
      output: OUTPUT_DIR,
    };
    const baseDir = folderMap[req.params.folder];
    if (!baseDir) {
      res.status(404).json({ error: 'Invalid media folder.' });
      return;
    }
    const safeName = path.basename(req.params.filename);
    const resolved =
      req.params.folder === 'output' || req.params.folder === 'renders'
        ? resolveOutputFileWithFallback(safeName)
        : path.resolve(baseDir, safeName);
    if (
      !resolved ||
      !fs.existsSync(resolved) ||
      !fs.statSync(resolved).isFile() ||
      (req.params.folder !== 'output' &&
        req.params.folder !== 'renders' &&
        !resolved.startsWith(baseDir + path.sep))
    ) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }
    if (/\.mp4$/i.test(resolved)) {
      res.setHeader('Content-Type', 'video/mp4');
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.sendFile(resolved, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: 'Unable to stream requested asset.' });
      }
    });
  });

  // All Command Center APIs require verified Firebase Auth
  app.use('/api', requireFirebaseAuth, rateLimit);

  // Short-lived opaque media ticket for <video>/<audio>/<img> browser playback
  app.get('/api/media-ticket', (req: AuthenticatedRequest, res) => {
    const issued = issueMediaTicket(req.userUid || 'operator');
    res.json(issued);
  });

  // Verified list of playable MP4 deliverables inside ./output/
  app.get('/api/output/list', async (_req: AuthenticatedRequest, res) => {
    try {
      await reconcileOutputDirFromProjects().catch(() => {});
      if (!fs.existsSync(OUTPUT_DIR)) {
        res.json({ outputDir: OUTPUT_DIR, files: [] });
        return;
      }
      const mp4s = fs
        .readdirSync(OUTPUT_DIR)
        .filter((f) => /\.mp4$/i.test(f))
        .sort()
        .reverse();
      const files = await Promise.all(
        mp4s.map(async (fileName) => {
          const fullPath = path.join(OUTPUT_DIR, fileName);
          const check = await verifyPlayableOutputMp4(fullPath);
          return {
            fileName,
            playUrl: `/api/media/output/${fileName}`,
            downloadUrl: `/api/download/output/${fileName}`,
            ...check,
          };
        }),
      );
      res.json({ outputDir: OUTPUT_DIR, files });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to list output videos.' });
    }
  });

  // 1. Full System Snapshot
  app.get('/api/snapshot', async (req: AuthenticatedRequest, res) => {
    captureLastYouTubeToken(req.youtubeAccessToken);
    const state = nexusStorage.getState();
    await ensureExistingTrendsHavePlayableMedia().catch(() => {});
    if (state.health.length === 0) {
      await runSelfHealingDiagnostics(req.youtubeAccessToken);
    } else {
      const ytHealth = state.health.find((h) => h.component === 'YouTube OAuth 2.0');
      if (ytHealth) {
        ytHealth.status = req.youtubeAccessToken ? 'healthy' : 'degraded';
        ytHealth.errorCategory = req.youtubeAccessToken ? undefined : 'authentication_error';
        ytHealth.detail = req.youtubeAccessToken
          ? 'Phiên YouTube OAuth đang hoạt động sẵn sàng tải lên và đồng bộ thống kê.'
          : 'Đang chờ bạn kết nối tài khoản Google YouTube OAuth.';
        ytHealth.checkedAt = new Date().toISOString();
      }
    }
    const storageTree = nexusStorage.getBqiStorageTree(req.get('host'));
    const groupCounts = new Map<string, { group: string; slug: string; projectCount: number; fileCount: number }>();
    for (const proj of state.projects) {
      const grp = resolveContentGroup(proj.detectedGenre || proj.contentGroup, proj.vnTitle || proj.title, Boolean(proj.episodeNumber));
      const cur = groupCounts.get(grp.slug) || { group: grp.label, slug: grp.slug, projectCount: 0, fileCount: 0 };
      cur.projectCount += 1;
      groupCounts.set(grp.slug, cur);
    }
    for (const f of storageTree.files) {
      if (f.folder === '06_FINAL_VIDEOS/Theo_Nhom' && f.contentGroup) {
        const grp = resolveContentGroup(f.contentGroup, f.fileName);
        const cur = groupCounts.get(grp.slug) || { group: f.contentGroup, slug: grp.slug, projectCount: 0, fileCount: 0 };
        cur.fileCount += 1;
        groupCounts.set(grp.slug, cur);
      }
    }
    res.json({
      departments: nexusStorage.computeDepartments(),
      trends: state.trends,
      trendCategoryHistory: state.trendCategoryHistory,
      rights: state.rights,
      projects: state.projects,
      jobs: state.jobs,
      schedules: state.schedules,
      reports: state.reports,
      logs: state.logs,
      assets: state.assets,
      settings: state.settings,
      health: state.health,
      quota: {
        youtubeUsedUnits: state.quota.youtubeUsedUnits,
        youtubeDailyLimit: state.quota.youtubeDailyLimit,
        geminiCallsToday: state.quota.geminiCallsToday,
        ttsCharactersToday: state.quota.ttsCharactersToday,
        estimatedMonthlySpendUsd: state.quota.estimatedMonthlySpendUsd,
      },
      resourceManager: getResourceManagerSnapshot(),
      dailyExecutiveReport: buildDailyExecutiveReport(),
      voiceDictionary: state.voiceDictionary,
      ttsProviders: listAvailableTTSProviders(),
      experiments: state.experiments,
      performanceLearning: computePerformanceLearningSummary(),
      latestAudit: state.latestAudit,
      lastViralAudit: state.lastViralAudit ?? null,
      autopilotRecommendation: getAutopilotRecommendation(),
      optimizationCycles: state.optimizationCycles,
      liveExecution: getLiveExecutionState(),
      assistantSupervisor: getAssistantSupervisorState(),
      seriesWatchlist: state.seriesWatchlist || [],
      contentGroups: [...groupCounts.values()],
      storageInfo: {
        bqiRootPath: storageTree.rootPath,
        environmentMode: storageTree.environmentMode,
        totalFiles: storageTree.files.length,
        totalBytes: storageTree.files.reduce((acc, f) => acc + f.sizeBytes, 0),
      },
      douyinAdapter: {
        configured: Boolean(process.env.DOUYIN_API_ENDPOINT && process.env.DOUYIN_API_TOKEN),
        mode: state.settings.douyinMode,
        note: process.env.DOUYIN_API_ENDPOINT
          ? 'Đã kết nối Douyin Partner API chính thức'
          : 'Đang chạy chế độ quét Douyin công khai, tải URL Douyin/MP4 trực tiếp hoặc tải tệp .mp4 thật lên (KHÔNG tạo video giả lập).',
      },
    });
  });

  // 1c. Structured BQI_P11 Storage Tree & Local/Cloud Open-Folder Guard
  app.get('/api/storage/tree', (req: AuthenticatedRequest, res) => {
    res.json(nexusStorage.getBqiStorageTree(req.get('host')));
  });

  app.post('/api/storage/open-folder', (req: AuthenticatedRequest, res) => {
    const host = (req.get('host') || '').toLowerCase();
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]');
    const rel = typeof req.body?.relativePath === 'string' ? req.body.relativePath.replace(/^BQI_P11\/?/, '') : '';
    const targetDir = rel ? path.resolve(BQI_P11_ROOT, rel) : BQI_P11_ROOT;
    const isContained =
      targetDir === BQI_P11_ROOT || targetDir.startsWith(BQI_P11_ROOT + path.sep);
    const safeTarget =
      isContained && fs.existsSync(targetDir) && fs.statSync(targetDir).isDirectory()
        ? targetDir
        : BQI_P11_ROOT;

    if (!isLocal) {
      res.json({
        supported: false,
        environmentMode: 'cloud_server',
        serverPath: safeTarget,
        reason:
          'Ứng dụng đang chạy trên máy chủ đám mây nên trình duyệt không thể mở cửa sổ Explorer/Finder của máy chủ. Vui lòng bấm "Tải về máy tính" hoặc "Lưu vào thư mục trên máy" để lưu file trực tiếp vào PC của bạn.',
      });
      return;
    }

    const bin =
      process.platform === 'darwin'
        ? 'open'
        : process.platform === 'win32'
          ? 'explorer'
          : 'xdg-open';
    execFile(bin, [safeTarget], () => {
      // Non-blocking OS folder launch
    });
    res.json({
      supported: true,
      environmentMode: 'localhost',
      serverPath: safeTarget,
      reason: `Đã gửi lệnh mở thư mục cục bộ: ${safeTarget}`,
    });
  });

  // 1b. Fast Live Execution Telemetry Polling
  app.get('/api/execution/status', (_req: AuthenticatedRequest, res) => {
    res.json(getLiveExecutionState());
  });

  // 2b. AI CEO Priority Override on Trend Candidate
  app.post('/api/trends/:id/ceo-priority', (req: AuthenticatedRequest, res) => {
    try {
      const { delta, ceoNote } = req.body as { delta?: number; ceoNote?: string };
      const updated = adjustTrendPriorityByCeo(
        req.params.id,
        Number(delta) || 0,
        typeof ceoNote === 'string' && ceoNote.trim() ? ceoNote.trim() : 'AI CEO tactical adjustment',
      );
      res.json(updated);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Priority update failed.' });
    }
  });

  // 2. Douyin Trend Radar Scan
  app.post('/api/trends/scan', async (req: AuthenticatedRequest, res) => {
    try {
      const includeSampleBenchmark = Boolean(req.body?.includeSampleBenchmark ?? true);
      const result = await runDouyinRadarScan({ includeSampleBenchmark });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Trend scan failed.' });
    }
  });

  // 2c. Real Douyin Topic Search (Partner API or Gemini Google Search Grounding + Real MP4 Probe)
  app.post('/api/trends/search', async (req: AuthenticatedRequest, res) => {
    try {
      const { topic, count } = (req.body || {}) as { topic?: string; count?: number };
      if (typeof topic !== 'string' || !topic.trim()) {
        res.status(400).json({ error: 'Vui lòng nhập chủ đề tìm kiếm trên Douyin.' });
        return;
      }
      const result = await searchDouyinVideosByTopic(topic, Number(count) || 5);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Douyin search failed.' });
    }
  });

  // 2d. Multi-Topic Long Video Discovery (>=2 min, 1-by-1 sequential by default) + Final Viral Winner Audit
  app.post('/api/trends/batch-long-discover', async (req: AuthenticatedRequest, res) => {
    try {
      const { topics, targetCount, minDurationSec, maxAgeDays, autoDownloadTopCount } = (req.body || {}) as {
        topics?: string[];
        targetCount?: number;
        minDurationSec?: number;
        maxAgeDays?: number;
        autoDownloadTopCount?: number;
      };
      const result = await fetchLongMultiTopicBatchAndAudit({
        topics: Array.isArray(topics) && topics.length > 0 ? topics.map(String) : undefined,
        targetCount: typeof targetCount === 'number' ? targetCount : 1,
        minDurationSec: typeof minDurationSec === 'number' ? minDurationSec : 120,
        maxAgeDays: typeof maxAgeDays === 'number' ? maxAgeDays : 7,
        autoDownloadTopCount: typeof autoDownloadTopCount === 'number' ? autoDownloadTopCount : 1,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Batch long video scan failed.' });
    }
  });

  app.post('/api/trends/viral-audit', async (req: AuthenticatedRequest, res) => {
    try {
      const { trendIds, minDurationSec, maxAgeDays, topicsRequested } = (req.body || {}) as {
        trendIds?: string[];
        minDurationSec?: number;
        maxAgeDays?: number;
        topicsRequested?: string[];
      };
      const audit = await runFinalViralWinnerAudit({
        trendIds: Array.isArray(trendIds) ? trendIds.map(String) : undefined,
        minDurationSec: typeof minDurationSec === 'number' ? minDurationSec : 120,
        maxAgeDays: typeof maxAgeDays === 'number' ? maxAgeDays : 7,
        topicsRequested: Array.isArray(topicsRequested) ? topicsRequested.map(String) : undefined,
      });
      res.json(audit);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Viral winner audit failed.' });
    }
  });

  // 2e. Reset all existing videos, trends, schedules, jobs & media files (preserve settings/API/OAuth)
  app.post('/api/system/reset-videos', (req: AuthenticatedRequest, res) => {
    try {
      const { clearUsedLedger } = (req.body || {}) as { clearUsedLedger?: boolean };
      const result = resetAllVideosAndSources({
        clearUsedLedger: clearUsedLedger !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Không thể reset video lúc này.' });
    }
  });

  app.post('/api/trends/publish-winner', async (req: AuthenticatedRequest, res) => {
    try {
      const { trendId, publishImmediately, async: runAsync } = (req.body || {}) as {
        trendId?: string;
        publishImmediately?: boolean;
        async?: boolean;
      };
      const state = nexusStorage.getState();
      const targetTrendId = trendId || state.lastViralAudit?.winner?.trendId;
      if (!targetTrendId) {
        res.status(400).json({ error: 'Chưa có video quán quân để sản xuất & đăng YouTube. Hãy chạy Kiểm định Thịnh hành trước.' });
        return;
      }
      const trend = state.trends.find((t) => t.id === targetTrendId);
      if (!trend) {
        res.status(404).json({ error: 'Không tìm thấy video quán quân trong hệ thống.' });
        return;
      }
      const localPath = resolveTrendSourceFilePath(trend);
      const options = {
        ownerId: req.userUid || 'operator',
        trendId: targetTrendId,
        sourceVideoPath: localPath,
        youtubeAccessToken: req.youtubeAccessToken,
        publishImmediately: Boolean(publishImmediately),
      };
      if (Boolean(runAsync)) {
        if (isExecutionBusy()) {
          res.status(409).json({
            error: 'Dây chuyền tự động đang xử lý, vui lòng đợi xong.',
            execution: getLiveExecutionState(),
          });
          return;
        }
        void runOneClickAutonomousCycle(options).catch((err) => {
          nexusStorage.appendLog({
            level: 'error',
            code: 'PUBLISH_WINNER_ERR',
            agent: 'Executive CEO Agent',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        await new Promise((r) => setTimeout(r, 25));
        res.status(202).json({ accepted: true, execution: getLiveExecutionState(), winnerTrendId: targetTrendId });
        return;
      }
      const result = await runOneClickAutonomousCycle(options);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Publish winner failed.' });
    }
  });

  // 3. Manual Licensed Trend / Source Ingest (9-Factor Scored & Deduplicated)
  app.post('/api/trends/ingest', async (req: AuthenticatedRequest, res) => {
    try {
      const { title, creator, category, views, likes, comments, shares, sourceUrl, chineseTranscriptHint, durationSec } =
        req.body as Record<string, unknown>;

      if (typeof title !== 'string' || !title.trim()) {
        res.status(400).json({ error: 'Title is required.' });
        return;
      }

      const item = ingestManualLicensedTrend({
        title,
        creator: typeof creator === 'string' ? creator : undefined,
        category: typeof category === 'string' ? category : undefined,
        views: Number(views) || 0,
        likes: Number(likes) || 0,
        comments: Number(comments) || 0,
        shares: Number(shares) || 0,
        sourceUrl: typeof sourceUrl === 'string' ? sourceUrl : undefined,
        chineseTranscriptHint: typeof chineseTranscriptHint === 'string' ? chineseTranscriptHint : undefined,
        durationSec: Number(durationSec) || 30,
      });
      res.json(item);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Ingest failed.' });
    }
  });

  // 3b. Import Douyin Share Link or Direct MP4 URL
  app.post('/api/trends/import-url', async (req: AuthenticatedRequest, res) => {
    try {
      const { url, directStreamUrl, existingTrendId, title, creator, category, chineseTranscriptHint } =
        (req.body || {}) as Record<string, unknown>;
      if (typeof url !== 'string' || !url.trim()) {
        res.status(400).json({ error: 'Vui lòng cung cấp URL Douyin hoặc link tệp MP4.' });
        return;
      }
      const result = await downloadAndIngestDouyinUrl({
        url: url.trim(),
        directStreamUrl: typeof directStreamUrl === 'string' ? directStreamUrl : undefined,
        existingTrendId: typeof existingTrendId === 'string' ? existingTrendId : undefined,
        title: typeof title === 'string' ? title : undefined,
        creator: typeof creator === 'string' ? creator : undefined,
        category: typeof category === 'string' ? category : undefined,
        chineseTranscriptHint: typeof chineseTranscriptHint === 'string' ? chineseTranscriptHint : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import URL failed.' });
    }
  });

  // 4. 1-Click Full Autonomous Autopilot (Discovery -> Auto-Accept -> Script -> TTS -> Render -> QA -> Schedule/Publish)
  app.post('/api/autonomous/run-all', async (req: AuthenticatedRequest, res) => {
    try {
      const { trendId, projectId, title, sourceTranscriptZh, sourceAssetUrl, publishImmediately, async: runAsync } =
        (req.body || {}) as Record<string, unknown>;

      let sourceVideoPath: string | undefined;
      if (typeof sourceAssetUrl === 'string' && sourceAssetUrl.trim()) {
        const cleanUrl = sourceAssetUrl.split('?')[0].trim();
        if (cleanUrl.startsWith('/api/media/bqi/01_DOUYIN_SOURCES/')) {
          const base = path.basename(cleanUrl);
          const candidateBqi = path.resolve(BQI_FOLDERS.DOUYIN_SOURCES, base);
          const candidateUploads = path.resolve(UPLOADS_DIR, base);
          if (candidateBqi.startsWith(BQI_FOLDERS.DOUYIN_SOURCES + path.sep) && fs.existsSync(candidateBqi)) {
            sourceVideoPath = candidateBqi;
          } else if (
            !/^douyin_dy_eval_/.test(base) &&
            candidateUploads.startsWith(UPLOADS_DIR + path.sep) &&
            fs.existsSync(candidateUploads)
          ) {
            syncFileToBqiFolderIfNeeded(candidateUploads, 'DOUYIN_SOURCES', base);
            sourceVideoPath = fs.existsSync(candidateBqi) ? candidateBqi : candidateUploads;
          }
        } else if (cleanUrl.startsWith('/api/media/uploads/')) {
          const base = path.basename(cleanUrl);
          if (!/^douyin_dy_eval_/.test(base)) {
            const candidate = path.resolve(UPLOADS_DIR, base);
            if (candidate.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(candidate)) {
              syncFileToBqiFolderIfNeeded(candidate, 'DOUYIN_SOURCES', base);
              sourceVideoPath = candidate;
            }
          }
        }
      }
      if (!sourceVideoPath && typeof trendId === 'string' && trendId.trim()) {
        const t = nexusStorage.getState().trends.find((x) => x.id === trendId.trim());
        sourceVideoPath = resolveTrendSourceFilePath(t);
        const canAutoDownload = Boolean(
          t &&
          t.dataCompleteness !== 'sample_dataset' &&
          (t.videoDownloadUrl || t.sourceUrl),
        );
        if (!sourceVideoPath && !canAutoDownload) {
          res.status(400).json({
            error:
              'Video Douyin được chọn chưa có tệp MP4 thật đã tải & kiểm định trong BQI_P11/01_DOUYIN_SOURCES/. Không được tạo video giả lập — vui lòng tải từ URL hợp lệ hoặc tải tệp .mp4 lên.',
          });
          return;
        }
      } else if (sourceAssetUrl && !sourceVideoPath) {
        res.status(400).json({
          error:
            'Đường dẫn tệp MP4 được chọn không tồn tại trên máy chủ. Vui lòng tải tệp .mp4 Douyin hợp lệ lên.',
        });
        return;
      }

      const cycleOptions = {
        ownerId: req.userUid || 'operator',
        trendId: typeof trendId === 'string' && trendId.trim() ? trendId.trim() : undefined,
        projectId: typeof projectId === 'string' && projectId.trim() ? projectId.trim() : undefined,
        title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
        sourceTranscriptZh:
          typeof sourceTranscriptZh === 'string' && sourceTranscriptZh.trim()
            ? sourceTranscriptZh.trim()
            : undefined,
        sourceVideoPath,
        youtubeAccessToken: req.youtubeAccessToken,
        publishImmediately: Boolean(publishImmediately),
      };

      if (Boolean(runAsync)) {
        if (isExecutionBusy()) {
          res.status(409).json({
            error: 'Dây chuyền tự động đang xử lý, vui lòng theo dõi tiến trình trực tiếp.',
            execution: getLiveExecutionState(),
          });
          return;
        }
        void runOneClickAutonomousCycle(cycleOptions).catch((err) => {
          nexusStorage.appendLog({
            level: 'error',
            code: 'ONE_CLICK_AUTOPILOT_ERROR',
            agent: 'Executive CEO Agent',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        // Wait a tick so initLiveExecution populates immediately
        await new Promise((r) => setTimeout(r, 25));
        res.status(202).json({ accepted: true, execution: getLiveExecutionState() });
        return;
      }

      const result = await runOneClickAutonomousCycle(cycleOptions);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '1-Click Autopilot failed.' });
    }
  });

  // 5. Upload Real Douyin Source Video Asset (Validates with FFprobe & persists to BQI_P11/01_DOUYIN_SOURCES)
  app.post('/api/assets/upload', upload.single('file'), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Vui lòng chọn tệp video MP4/MOV/WEBM hợp lệ.' });
        return;
      }
      const { trendId, douyinUrl, title, creator, category } = (req.body || {}) as Record<string, string | undefined>;
      const attached = await attachUploadedMp4ToTrend({
        uploadedTempPath: req.file.path,
        originalName: req.file.originalname,
        trendId,
        douyinUrl,
        title,
        creator,
        category,
      });

      try {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      } catch {
        // ignore temp cleanup failure
      }

      const asset = {
        id: `asset_src_${Date.now()}`,
        name: attached.trend.sourceFileName || req.file.originalname,
        type: 'source_video' as const,
        url: attached.trend.localVideoUrl || `/api/media/bqi/01_DOUYIN_SOURCES/${path.basename(attached.filePath)}`,
        sizeBytes: attached.probe.sizeBytes,
        durationSec: attached.probe.durationSec,
        createdAt: new Date().toISOString(),
      };
      res.json({
        asset,
        trend: attached.trend,
        bqiRelativePath: attached.bqiRelativePath,
        probe: attached.probe,
        serverPath: attached.filePath,
      });
    } catch (err) {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore
        }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
    }
  });

  // 6. Create Production Project
  app.post('/api/projects', (req: AuthenticatedRequest, res) => {
    const {
      trendId,
      rightId,
      title,
      sourceTranscriptZh,
      voiceProfile,
      voiceSpeed,
      sourceAssetUrl,
      longDurationSec,
      shortDurationSec,
      longDurationMode,
      voiceSelectionMode,
      seriesKey,
    } = req.body as Record<string, unknown>;

    if (typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Project title is required.' });
      return;
    }

    let sourceVideoPath: string | undefined;
    if (typeof sourceAssetUrl === 'string') {
      if (sourceAssetUrl.startsWith('/api/media/bqi/01_DOUYIN_SOURCES/')) {
        const candidate = path.resolve(BQI_FOLDERS.DOUYIN_SOURCES, path.basename(sourceAssetUrl));
        if (candidate.startsWith(BQI_FOLDERS.DOUYIN_SOURCES + path.sep) && fs.existsSync(candidate)) {
          sourceVideoPath = candidate;
        }
      } else if (sourceAssetUrl.startsWith('/api/media/uploads/')) {
        const candidate = path.resolve(UPLOADS_DIR, path.basename(sourceAssetUrl));
        if (candidate.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(candidate)) {
          sourceVideoPath = candidate;
        }
      }
    }
    if (!sourceVideoPath && typeof trendId === 'string' && trendId.trim()) {
      const t = nexusStorage.getState().trends.find((x) => x.id === trendId.trim());
      sourceVideoPath = resolveTrendSourceFilePath(t);
    }

    const settings = nexusStorage.getState().settings;
    const now = new Date().toISOString();
    const project: ProductionProjectItem = {
      id: `proj_${Date.now()}`,
      ownerId: req.userUid || 'operator',
      trendId: typeof trendId === 'string' ? trendId : '',
      rightId: typeof rightId === 'string' ? rightId : '',
      title: title.trim().slice(0, 240),
      vnTitle: title.trim().slice(0, 240),
      sourceVideoPath,
      sourceTranscriptZh: typeof sourceTranscriptZh === 'string' ? sourceTranscriptZh : '',
      vnLongScript: '',
      vnShortScript: '',
      hookText: '',
      longSubtitles: '',
      shortSubtitles: '',
      voiceProfile: (
        typeof voiceProfile === 'string' && VALID_VOICE_PROFILE_IDS.has(voiceProfile)
          ? voiceProfile
          : settings.defaultVoiceProfile || 'storytelling'
      ) as VoiceProfileId,
      voiceSpeed: Number(voiceSpeed) || settings.defaultVoiceSpeed || 1.0,
      longDurationMode:
        longDurationMode === 'manual_override'
          ? 'manual_override'
          : settings.longDurationMode || 'adaptive_ai',
      voiceSelectionMode:
        voiceSelectionMode === 'manual_override'
          ? 'manual_override'
          : settings.voiceSelectionMode || 'adaptive_ai',
      seriesKey: typeof seriesKey === 'string' && seriesKey.trim() ? seriesKey.trim().slice(0, 80) : undefined,
      completedStages: [],
      longDurationSec: Math.max(12, Number(longDurationSec) || 24),
      shortDurationSec: Math.max(8, Number(shortDurationSec) || 15),
      status: 'queued',
      originalAudioPurged: false,
      estimatedCostUsd: 0,
      createdAt: now,
      updatedAt: now,
    };

    nexusStorage.getState().projects.unshift(project);
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'info',
      code: 'PROJECT_QUEUED',
      agent: 'Executive CEO Agent',
      message: `Created production project "${project.title}" (duration=${project.longDurationMode}, voice=${project.voiceSelectionMode}).`,
    });
    res.json(project);
  });

  // 6b. Retry Failed / Dead-Letter Job from Checkpoint
  app.post('/api/jobs/:id/retry', (req: AuthenticatedRequest, res) => {
    try {
      const job = retryDeadLetterJob(req.params.id);
      res.json(job);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job retry failed.' });
    }
  });

  // 7. Run Full Autonomous Pipeline for Project (Gemini Scripting + TTS + FFmpeg Dual Render + FFprobe QA)
  app.post('/api/projects/:id/run', async (req: AuthenticatedRequest, res) => {
    try {
      const autoScheduleYouTube = Boolean(req.body?.autoScheduleYouTube ?? true);
      const runAsync = Boolean(req.body?.async);
      if (runAsync) {
        if (isExecutionBusy()) {
          res.status(409).json({
            error: 'Dây chuyền sản xuất đang bận xử lý dự án khác.',
            execution: getLiveExecutionState(),
          });
          return;
        }
        void runFullProductionPipeline(req.params.id, {
          youtubeAccessToken: req.youtubeAccessToken,
          autoScheduleYouTube,
        }).catch((err) => {
          nexusStorage.appendLog({
            level: 'error',
            code: 'PROJECT_PIPELINE_ERROR',
            agent: 'Production Department',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        await new Promise((r) => setTimeout(r, 25));
        res.status(202).json({ accepted: true, execution: getLiveExecutionState() });
        return;
      }

      const project = await runFullProductionPipeline(req.params.id, {
        youtubeAccessToken: req.youtubeAccessToken,
        autoScheduleYouTube,
      });
      res.json(project);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pipeline execution failed.' });
    }
  });

  // 7b. Mid-Pipeline / Post-Production AI Voice Remake ("Làm lại giọng thuyết minh")
  app.post('/api/projects/:id/redo-voice', async (req: AuthenticatedRequest, res) => {
    try {
      const { feedback, voiceProfile, async: runAsync } = (req.body || {}) as {
        feedback?: string;
        voiceProfile?: VoiceProfileId;
        async?: boolean;
      };
      const cleanFeedback =
        typeof feedback === 'string' && feedback.trim()
          ? feedback.trim()
          : 'Đọc tự nhiên, truyền cảm hơn với nhịp ngắt câu rõ ràng cho giới trẻ Việt.';
      const validVoiceIds = new Set(['male_narrative', 'female_narrative', 'storytelling', 'comedic', 'emotional', 'cinematic', 'youthful']);
      const safeVoiceProfile =
        voiceProfile && validVoiceIds.has(voiceProfile) ? (voiceProfile as VoiceProfileId) : undefined;

      if (Boolean(runAsync)) {
        if (isExecutionBusy()) {
          res.status(409).json({
            error: 'Hệ thống đang bận tác vụ khác, vui lòng đợi xong rồi làm lại giọng.',
            execution: getLiveExecutionState(),
          });
          return;
        }
        void redoVoiceoverForProject(req.params.id, cleanFeedback, safeVoiceProfile).catch((err) => {
          nexusStorage.appendLog({
            level: 'error',
            code: 'REDO_VOICE_ERROR',
            agent: 'Voice Synthesis Agent',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        await new Promise((r) => setTimeout(r, 25));
        res.status(202).json({ accepted: true, execution: getLiveExecutionState() });
        return;
      }

      const updated = await redoVoiceoverForProject(req.params.id, cleanFeedback, safeVoiceProfile);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Voice remake failed.' });
    }
  });

  // 8. Standalone Editorial / Translation Regeneration
  app.post('/api/projects/:id/script', async (req: AuthenticatedRequest, res) => {
    try {
      const project = nexusStorage.getState().projects.find((p) => p.id === req.params.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const { feedbackNote, sourceTranscriptZh } = req.body as { feedbackNote?: string; sourceTranscriptZh?: string };
      if (typeof sourceTranscriptZh === 'string') project.sourceTranscriptZh = sourceTranscriptZh;

      const needsExtract = isCaptionLikeTranscript(project.sourceTranscriptZh, project.title);

      if (needsExtract && project.sourceVideoPath && fs.existsSync(project.sourceVideoPath)) {
        try {
          const extracted = await extractExactVideoDialogueWithGemini({
            videoPath: project.sourceVideoPath,
          });
          project.sourceTranscriptZh = extracted.transcript;
        } catch {
          // Leave existing state
        }
      }

      const verifiedTranscript = !isCaptionLikeTranscript(project.sourceTranscriptZh, project.title)
        ? project.sourceTranscriptZh
        : '[NO_SPEECH]';

      const pkg = await buildVietnameseDualScriptsWithGemini({
        sourceTitle: project.title,
        sourceCategory: project.detectedGenre || 'Phim ngắn / Kể chuyện',
        chineseTranscript: verifiedTranscript,
        targetDurationLongSec: Math.max(6, project.longDurationSec || 24),
        targetDurationShortSec: Math.max(6, project.shortDurationSec || 16),
        feedbackNote,
      });

      let finalLongCues = pkg.dialogueCues || [];
      let finalShortCues = pkg.shortDialogueCues || [];
      let finalLongScript = pkg.longScript || '';
      let finalShortScript = pkg.shortScript || '';
      let finalHookText = pkg.hookText || '';
      let noSpeechVerified =
        isNoSpeechTranscript(verifiedTranscript) ||
        (finalLongCues.length === 0 && isAllInaudibleOrNoSpeech(finalLongScript));

      if (!noSpeechVerified && project.sourceVideoPath && fs.existsSync(project.sourceVideoPath) && finalLongCues.length > 0) {
        const check = await verifyTranslationAgainstSourceAudioWithGemini({
          videoPath: project.sourceVideoPath,
          sourceTranscriptZh: verifiedTranscript,
          dialogueCues: finalLongCues,
          shortDialogueCues: finalShortCues,
          targetDurationLongSec: Math.max(6, project.longDurationSec || 24),
          targetDurationShortSec: Math.max(6, project.shortDurationSec || 16),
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
      }

      project.noSpeechVerified = noSpeechVerified;
      project.vnTitle = pkg.vnTitle;
      project.hookText = finalHookText;
      project.vnLongScript = finalLongScript;
      project.vnShortScript = finalShortScript;
      project.longDialogueCues = finalLongCues;
      project.shortDialogueCues = finalShortCues;
      project.longMetadata = pkg.longMetadata;
      project.shortMetadata = pkg.shortMetadata;

      const longSubs =
        finalLongCues.length > 0
          ? finalLongCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
          : noSpeechVerified
            ? []
            : pkg.longSubtitles || [];
      const shortSubs =
        finalShortCues.length > 0
          ? finalShortCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
          : noSpeechVerified
            ? []
            : pkg.shortSubtitles || [];

      const longSrtPath = writeSrtFile(`long_${project.id}`, longSubs);
      const shortSrtPath = writeSrtFile(`short_${project.id}`, shortSubs);
      project.longSubtitles = fs.readFileSync(longSrtPath, 'utf-8');
      project.shortSubtitles = fs.readFileSync(shortSrtPath, 'utf-8');
      project.updatedAt = new Date().toISOString();
      nexusStorage.save();
      res.json(project);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Script generation failed.' });
    }
  });

  // 9. Standalone Voice Studio Preview / Synthesis (via Multi-Adapter + Dictionary)
  app.post('/api/voice/synthesize', async (req: AuthenticatedRequest, res) => {
    try {
      const { text, voiceProfile, emotionNote } = req.body as {
        text?: string;
        voiceProfile?: VoiceProfileId;
        emotionNote?: string;
      };
      if (!text || !text.trim()) {
        res.status(400).json({ error: 'Vietnamese text is required for synthesis.' });
        return;
      }
      const validVoiceIds = new Set(['male_narrative', 'female_narrative', 'storytelling', 'comedic', 'emotional', 'cinematic', 'youthful']);
      const safeVoiceProfile: VoiceProfileId =
        voiceProfile && validVoiceIds.has(voiceProfile) ? voiceProfile : 'storytelling';
      const out = await synthesizeWithProviderFailover({
        text: text.trim().slice(0, 3000),
        voiceProfile: safeVoiceProfile,
        outputBasename: `preview_${Date.now()}`,
        emotionNote,
      });
      nexusStorage.appendLog({
        level: 'ai',
        code: 'VOICE_STUDIO_SYNTH',
        agent: 'Voice Synthesis Agent',
        message: `Synthesized preview audio via ${out.providerUsed} (${voiceProfile || 'storytelling'}, ${Math.round(out.byteLength / 1024)} KB).`,
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'TTS failed.' });
    }
  });

  // 9b. ZH->VI Pronunciation Dictionary CRUD
  app.post('/api/voice/dictionary', (req: AuthenticatedRequest, res) => {
    const { zhTerm, viPronunciation, notes } = req.body as {
      zhTerm?: string;
      viPronunciation?: string;
      notes?: string;
    };
    if (!zhTerm?.trim() || !viPronunciation?.trim()) {
      res.status(400).json({ error: 'zhTerm and viPronunciation are required.' });
      return;
    }
    const state = nexusStorage.getState();
    const entry = {
      id: `dict_${Date.now()}`,
      zhTerm: zhTerm.trim().slice(0, 80),
      viPronunciation: viPronunciation.trim().slice(0, 120),
      notes: typeof notes === 'string' ? notes.trim().slice(0, 200) : '',
    };
    state.voiceDictionary.unshift(entry);
    nexusStorage.save();
    res.json(entry);
  });

  app.delete('/api/voice/dictionary/:id', (req: AuthenticatedRequest, res) => {
    const state = nexusStorage.getState();
    state.voiceDictionary = state.voiceDictionary.filter((d) => d.id !== req.params.id);
    nexusStorage.save();
    res.json({ removed: true });
  });

  // 10. Create Schedule Slots for Ready Project
  app.post('/api/projects/:id/schedule', (req: AuthenticatedRequest, res) => {
    const project = nexusStorage.getState().projects.find((p) => p.id === req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const created = ensureSchedulesForProject(project);
    res.json(created);
  });

  // 11. YouTube Channel & Playlists + API Diagnostics (Real YouTube Data API v3)
  app.get('/api/youtube/diagnose', async (req: AuthenticatedRequest, res) => {
    try {
      const diag = await diagnoseYouTubeConnection(req.youtubeAccessToken);
      updateSupervisorYouTubeStatus({
        ok: diag.ok,
        code: diag.code,
        message: diag.message,
        activationUrl: diag.activationUrl,
        analyticsActivationUrl: diag.analyticsActivationUrl,
        grantedScopes: diag.grantedScopes,
        channelTitle: diag.channelTitle,
        checkedAt: diag.checkedAt,
      });
      res.json(diag);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'YouTube diagnostic failed.' });
    }
  });

  app.get('/api/youtube/channel', async (req: AuthenticatedRequest, res) => {
    if (!req.youtubeAccessToken) {
      res.status(401).json({
        error: 'YouTube OAuth access token missing. Please connect your YouTube account.',
        code: 'TOKEN_MISSING',
      });
      return;
    }
    try {
      const summary = await fetchYouTubeChannelSummary(req.youtubeAccessToken);
      updateSupervisorYouTubeStatus({
        ok: Boolean(summary),
        code: summary ? 'CONNECTED' : 'NO_CHANNEL',
        message: summary
          ? `Đã kết nối kênh YouTube "${summary.title}".`
          : 'Tài khoản Google chưa có kênh YouTube.',
        channelTitle: summary?.title,
        checkedAt: new Date().toISOString(),
      });
      res.json(summary);
    } catch (err) {
      const status = err instanceof YouTubeApiError ? err.httpStatus : 502;
      const code = err instanceof YouTubeApiError ? err.code : 'YOUTUBE_API_ERROR';
      const activationUrl = err instanceof YouTubeApiError ? err.activationUrl : undefined;
      const analyticsActivationUrl = err instanceof YouTubeApiError ? err.analyticsActivationUrl : undefined;
      updateSupervisorYouTubeStatus({
        ok: false,
        code,
        message: err instanceof Error ? err.message : 'Failed to fetch YouTube channel.',
        activationUrl,
        analyticsActivationUrl,
        checkedAt: new Date().toISOString(),
      });
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to fetch YouTube channel.',
        code,
        activationUrl,
        analyticsActivationUrl,
      });
    }
  });

  // 11b. Daily Best-2 Selection & Auto-Publish After 20:00 (Asia/Ho_Chi_Minh)
  app.get('/api/youtube/daily-top', (req: AuthenticatedRequest, res) => {
    captureLastYouTubeToken(req.youtubeAccessToken);
    res.json(getDailyTopSelectionSummary());
  });

  app.post('/api/youtube/publish-daily-top', async (req: AuthenticatedRequest, res) => {
    captureLastYouTubeToken(req.youtubeAccessToken);
    try {
      const { topN, force } = (req.body || {}) as { topN?: number; force?: boolean };
      const result = await selectAndPublishTopDailyVideos({
        topN: typeof topN === 'number' ? topN : undefined,
        force: Boolean(force),
        youtubeAccessToken: req.youtubeAccessToken,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Daily Top-2 selection failed.' });
    }
  });

  // 12. Upload & Publish / Schedule Real Video to YouTube
  app.post('/api/schedules/:id/publish', async (req: AuthenticatedRequest, res) => {
    if (!req.youtubeAccessToken) {
      res.status(401).json({ error: 'YouTube OAuth access token required to upload to YouTube.' });
      return;
    }
    try {
      const { publishImmediately, playlistId, scheduledAtIso, title, description } = req.body as {
        publishImmediately?: boolean;
        playlistId?: string;
        scheduledAtIso?: string;
        title?: string;
        description?: string;
      };
      const slot = nexusStorage.getState().schedules.find((s) => s.id === req.params.id);
      if (slot) {
        if (typeof scheduledAtIso === 'string' && scheduledAtIso.trim()) {
          const parsedMs = Date.parse(scheduledAtIso);
          if (!Number.isFinite(parsedMs)) {
            res.status(400).json({ error: 'Thời gian lên lịch (scheduledAtIso) không hợp lệ.' });
            return;
          }
          slot.scheduledAtIso = new Date(parsedMs).toISOString();
        }
        if (typeof playlistId === 'string') slot.playlistId = playlistId;
        if (typeof title === 'string' && title.trim()) slot.title = title.trim();
        if (typeof description === 'string') slot.description = description;
        nexusStorage.save();
      }
      const updated = await publishScheduleToYouTube(req.params.id, req.youtubeAccessToken, Boolean(publishImmediately));
      res.json(updated);
    } catch (err) {
      const status = err instanceof YouTubeApiError ? err.httpStatus : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'YouTube upload failed.' });
    }
  });

  // 13. Sync Live YouTube Analytics for Report
  app.post('/api/reports/:id/sync', async (req: AuthenticatedRequest, res) => {
    if (!req.youtubeAccessToken) {
      res.status(401).json({ error: 'YouTube OAuth access token required to sync live analytics.' });
      return;
    }
    try {
      await syncReportMetricsFromYouTube(req.params.id, req.youtubeAccessToken);
      const report = nexusStorage.getState().reports.find((r) => r.id === req.params.id);
      res.json(report);
    } catch (err) {
      const status = err instanceof YouTubeApiError ? err.httpStatus : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Analytics sync failed.' });
    }
  });

  // 14. Update Settings (validated + V1.1 0 VND policy lock)
  app.put('/api/settings', (req: AuthenticatedRequest, res) => {
    const state = nexusStorage.getState();
    const incoming = req.body as Partial<typeof state.settings>;
    const clampInt = (val: unknown, fallback: number, min: number, max: number) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    const clampSpeed = (val: unknown, fallback: number) => {
      const n = Number(val);
      return Number.isFinite(n) ? Number(Math.max(0.85, Math.min(1.35, n)).toFixed(2)) : fallback;
    };

    state.settings = {
      ...state.settings,
      autoPipelineEnabled:
        typeof incoming.autoPipelineEnabled === 'boolean'
          ? incoming.autoPipelineEnabled
          : state.settings.autoPipelineEnabled,
      dailyLongCount: clampInt(incoming.dailyLongCount, state.settings.dailyLongCount, 0, 10),
      dailyShortCount: clampInt(incoming.dailyShortCount, state.settings.dailyShortCount, 0, 20),
      longPublishHour: clampInt(incoming.longPublishHour, state.settings.longPublishHour, 0, 23),
      shortPublishHour: clampInt(incoming.shortPublishHour, state.settings.shortPublishHour, 0, 23),
      timezone:
        typeof incoming.timezone === 'string' && incoming.timezone.trim()
          ? incoming.timezone.trim().slice(0, 64)
          : state.settings.timezone,
      monthlyBudgetUsd: 0,
      costPolicy: 'free_services_first',
      longDurationMode:
        incoming.longDurationMode === 'manual_override' || incoming.longDurationMode === 'adaptive_ai'
          ? incoming.longDurationMode
          : state.settings.longDurationMode,
      voiceSelectionMode:
        incoming.voiceSelectionMode === 'manual_override' || incoming.voiceSelectionMode === 'adaptive_ai'
          ? incoming.voiceSelectionMode
          : state.settings.voiceSelectionMode,
      defaultVoiceProfile:
        typeof incoming.defaultVoiceProfile === 'string' &&
        VALID_VOICE_PROFILE_IDS.has(incoming.defaultVoiceProfile.trim())
          ? (incoming.defaultVoiceProfile.trim() as VoiceProfileId)
          : state.settings.defaultVoiceProfile,
      defaultVoiceSpeed: clampSpeed(incoming.defaultVoiceSpeed, state.settings.defaultVoiceSpeed),
      douyinMode:
        incoming.douyinMode === 'official_partner_api' || incoming.douyinMode === 'manual_licensed_ingest'
          ? incoming.douyinMode
          : state.settings.douyinMode,
      requirePublishApproval:
        typeof incoming.requirePublishApproval === 'boolean'
          ? incoming.requirePublishApproval
          : state.settings.requirePublishApproval ?? true,
      lockOriginalVoice:
        typeof incoming.lockOriginalVoice === 'boolean'
          ? incoming.lockOriginalVoice
          : state.settings.lockOriginalVoice ?? true,
    };
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'info',
      code: 'SETTINGS_UPDATED',
      agent: 'Ban Điều Hành CEO AI',
      message: `Đã cập nhật cài đặt tự hành (Tự động: ${state.settings.autoPipelineEnabled ? 'BẬT' : 'TẮT'}, Duyệt trước khi đăng: ${state.settings.requirePublishApproval ? 'BẬT' : 'TẮT'}, Giữ giọng cũ: ${state.settings.lockOriginalVoice ? 'BẬT' : 'TẮT'}).`,
    });
    res.json(state.settings);
  });

  // 14b. AI Voice Communication Assistant (Audio Transcription + Command Execution)
  app.post('/api/assistant/transcribe', upload.single('audio'), async (req: AuthenticatedRequest, res) => {
    const tempPath = req.file?.path;
    try {
      if (!req.file || !tempPath) {
        res.status(400).json({ error: 'Vui lòng gửi đoạn ghi âm hợp lệ.' });
        return;
      }
      const mime = req.file.mimetype || 'audio/webm';
      const transcript = await transcribeAudioWithGemini(tempPath, mime);
      res.json({ transcript });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể chuyển giọng nói thành văn bản.' });
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // ignore temp file cleanup
        }
      }
    }
  });

  app.post('/api/assistant/command', async (req: AuthenticatedRequest, res) => {
    try {
      const { message, history, activeProjectId, speakReply } = (req.body || {}) as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        activeProjectId?: string;
        speakReply?: boolean;
      };
      if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Vui lòng nhập hoặc nói câu lệnh cho Trợ lý AI.' });
        return;
      }
      const result = await processVoiceAssistantCommand({
        message,
        history,
        activeProjectId,
        speakReply,
        youtubeAccessToken: req.youtubeAccessToken,
        hostHeader: req.get('host'),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Assistant command failed.' });
    }
  });

  // 15. Self-Healing Diagnostics & Autonomous Repair
  app.post('/api/system/self-heal', async (req: AuthenticatedRequest, res) => {
    const result = await runAutonomousSelfHealCycle({
      youtubeAccessToken: req.youtubeAccessToken,
      trigger: 'manual',
      allowDouyinReplenish: true,
    });
    nexusStorage.appendLog({
      level: result.repairs.length > 0 ? 'success' : 'info',
      code: 'SELF_HEALING_AUDIT',
      agent: 'Executive CEO Agent',
      message:
        result.repairs.length > 0
          ? `Self-healing repaired ${result.repairs.length} issue(s): ${result.repairs.join(' ')}`
          : `Completed system self-check across ${result.checks.length} subsystem(s).`,
    });
    res.json(result.checks);
  });

  app.post('/api/assistant/self-heal', async (req: AuthenticatedRequest, res) => {
    try {
      const healRes = await runAutonomousSelfHealCycle({
        youtubeAccessToken: req.youtubeAccessToken,
        trigger: 'assistant',
        allowDouyinReplenish: true,
      });
      const youtubeDiag = await diagnoseYouTubeConnection(req.youtubeAccessToken);
      updateSupervisorYouTubeStatus({
        ok: youtubeDiag.ok,
        code: youtubeDiag.code,
        message: youtubeDiag.message,
        activationUrl: youtubeDiag.activationUrl,
        analyticsActivationUrl: youtubeDiag.analyticsActivationUrl,
        grantedScopes: youtubeDiag.grantedScopes,
        channelTitle: youtubeDiag.channelTitle,
        checkedAt: youtubeDiag.checkedAt,
      });
      res.json({
        supervisor: getAssistantSupervisorState(),
        checks: healRes.checks,
        repairs: healRes.repairs,
        youtubeDiag,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Assistant self-heal failed.' });
    }
  });

  // 16. Automated 17-Subsystem System Audit
  app.post('/api/system/audit', async (req: AuthenticatedRequest, res) => {
    try {
      const report = await runFullSystemAudit(req.youtubeAccessToken);
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'System audit failed.' });
    }
  });

  // 17. Bounded Continuous Self-Optimization Cycle
  app.post('/api/system/optimize', async (req: AuthenticatedRequest, res) => {
    try {
      const cycle = await runSelfOptimizationCycle(req.youtubeAccessToken);
      res.json(cycle);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Optimization cycle failed.' });
    }
  });

  // 18. Controlled Content Experiments (<= 2 variables)
  app.post('/api/experiments', (req: AuthenticatedRequest, res) => {
    try {
      const exp = createControlledExperiment(req.body as Parameters<typeof createControlledExperiment>[0]);
      res.json(exp);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Experiment creation failed.' });
    }
  });

  app.post('/api/experiments/:id/resolve', (req: AuthenticatedRequest, res) => {
    try {
      const action = req.body?.action === 'promote_winner' ? 'promote_winner' : 'rollback';
      const updated = resolveControlledExperiment(req.params.id, action);
      res.json(updated);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Experiment resolution failed.' });
    }
  });

  // Structured JSON error handler for /api/* (e.g., Multer LIMIT_FILE_SIZE, malformed JSON)
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({ error: `Lỗi tải tệp lên (${err.code}): ${err.message}` });
      return;
    }
    if (err instanceof SyntaxError && 'status' in err) {
      res.status(400).json({ error: 'Payload JSON không hợp lệ.' });
      return;
    }
    if (err instanceof URIError) {
      res.status(400).json({ error: 'Đường dẫn URL chứa ký tự mã hóa không hợp lệ.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  // Mirror BQI_P11/06_FINAL_VIDEOS -> output/ & recover disk catalog, then start background autonomous worker loop
  void reconcileOutputDirFromProjects().catch(() => {});
  void ensureExistingTrendsHavePlayableMedia().catch(() => {});
  startBackgroundWorkerLoop();

  // Mount Vite middleware in development or serve built dist/ in production
  if (process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist'))) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    nexusStorage.appendLog({
      level: 'success',
      code: 'NEXUS_CORE_ONLINE',
      agent: 'Executive CEO Agent',
      message: `BQI NEXUS MEDIA Command Center active on port ${PORT}.`,
    });
    console.log(`BQI NEXUS MEDIA running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
