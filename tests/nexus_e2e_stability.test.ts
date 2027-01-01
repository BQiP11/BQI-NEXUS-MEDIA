import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AUDIO_DIR,
  BQI_FOLDERS,
  nexusStorage,
  RENDERS_DIR,
  resolveContentGroup,
  SUBS_DIR,
  syncGroupedVideoToBqiFolder,
  THUMBS_DIR,
  UPLOADS_DIR,
} from '../server/storage.ts';
import {
  issueMediaTicket,
  verifyMediaTicket,
} from '../server/auth.ts';
import {
  downloadAndIngestDouyinUrl,
  extractSeriesEpisodeInfo,
  extractStreamUrlsFromHtml,
  ingestManualLicensedTrend,
  purgeLegacyFakeDouyinFiles,
  runDouyinRadarScan,
  upsertSeriesWatchlistFromTrend,
} from '../server/douyinAdapter.ts';
import {
  ensureSchedulesForProject,
  getAssistantSupervisorState,
  getLiveExecutionState,
  publishScheduleToYouTube,
  redoVoiceoverForProject,
  runAutonomousSelfHealCycle,
  runFullProductionPipeline,
  runOneClickAutonomousCycle,
  runSelfHealingDiagnostics,
} from '../server/orchestrator.ts';
import {
  pauseNonEssentialJobsOnExhaustion,
  resumeDueRetryingJobs,
  resumePausedJobsIfQuotaRecovered,
} from '../server/resourceManager.ts';
import { processVoiceAssistantCommand } from '../server/voiceAssistant.ts';
import {
  buildVietnameseDualScriptsWithGemini,
  extractExactVideoDialogueWithGemini,
  isNoSpeechTranscript,
} from '../server/geminiService.ts';
import {
  listAvailableTTSProviders,
  setGeminiModelCooldown,
  synthesizeWithProviderFailover,
} from '../server/voiceProviderAdapter.ts';
import {
  purgeOriginalAudioTrack,
  renderIndependentDualVideos,
  runQualityAssuranceAudit,
} from '../server/videoEngine.ts';
import {
  diagnoseYouTubeConnection,
  queryResumableUploadOffset,
  YouTubeApiError,
} from '../server/youtubeService.ts';
import type { ProductionProjectItem } from '../src/types/nexus.ts';

const execFileAsync = promisify(execFile);

function cleanupProjectArtifacts(projectId: string, sourceFileName?: string): void {
  const candidates = [
    path.join(RENDERS_DIR, `storyboard_${projectId}.mp4`),
    path.join(RENDERS_DIR, `purged_video_${projectId}.mp4`),
    path.join(RENDERS_DIR, `long_${projectId}.mp4`),
    path.join(RENDERS_DIR, `short_${projectId}.mp4`),
    path.join(AUDIO_DIR, `vi_long_${projectId}.wav`),
    path.join(AUDIO_DIR, `vi_short_${projectId}.wav`),
    path.join(SUBS_DIR, `long_${projectId}.srt`),
    path.join(SUBS_DIR, `short_${projectId}.srt`),
    path.join(THUMBS_DIR, `thumb_long_${projectId}.png`),
    path.join(THUMBS_DIR, `thumb_short_${projectId}.png`),
    path.join(BQI_FOLDERS.ANALYSIS, `${projectId}_analysis.json`),
    path.join(BQI_FOLDERS.TRANSLATION, `${projectId}_vn_scripts.json`),
    path.join(BQI_FOLDERS.TRANSLATION, `long_${projectId}.srt`),
    path.join(BQI_FOLDERS.TRANSLATION, `short_${projectId}.srt`),
    path.join(BQI_FOLDERS.VOICE, `vi_long_${projectId}.wav`),
    path.join(BQI_FOLDERS.VOICE, `vi_short_${projectId}.wav`),
    path.join(BQI_FOLDERS.EDITING, `purged_video_${projectId}.mp4`),
    path.join(BQI_FOLDERS.EDITING, `${projectId}_editing_project.json`),
    path.join(BQI_FOLDERS.FINAL_LONG, `long_${projectId}.mp4`),
    path.join(BQI_FOLDERS.FINAL_LONG, `thumb_long_${projectId}.png`),
    path.join(BQI_FOLDERS.FINAL_SHORTS, `short_${projectId}.mp4`),
    path.join(BQI_FOLDERS.FINAL_SHORTS, `thumb_short_${projectId}.png`),
  ];
  if (sourceFileName) {
    const base = path.parse(sourceFileName).name;
    candidates.push(
      path.join(BQI_FOLDERS.DOUYIN_SOURCES, sourceFileName),
      path.join(BQI_FOLDERS.DOUYIN_SOURCES, `${base}_meta.json`),
      path.join(UPLOADS_DIR, sourceFileName),
    );
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

test('E2E Live Pipeline: Real Douyin MP4 download & WAF guard -> Audio Purge -> VN dual scripts -> TTS -> Dual FFmpeg renders -> 5-level QA -> BQI_P11 Vault -> Voice Remake -> Assistant', async () => {
  const state = nexusStorage.getState();
  const prevSnapshot = {
    trends: [...state.trends],
    rights: [...state.rights],
    projects: [...state.projects],
    jobs: [...state.jobs],
    schedules: [...state.schedules],
    assets: [...state.assets],
    reports: [...state.reports],
    logs: [...state.logs],
    requirePublishApproval: state.settings.requirePublishApproval,
    geminiCallsToday: state.quota.geminiCallsToday,
    ttsCharactersToday: state.quota.ttsCharactersToday,
    processedJobsCount: state.quota.processedJobsCount,
    totalProcessingTimeMs: state.quota.totalProcessingTimeMs,
  };

  const e2eId = `e2e_${Date.now()}`;
  const fixtureMp4 = path.join('/tmp', `douyin_fixture_${e2eId}.mp4`);
  let createdOneClickId: string | undefined;
  let downloadedSourceFileName: string | undefined;
  let mockServer: http.Server | undefined;

  try {
    // 0. Build a real H.264/AAC MP4 fixture & serve over ephemeral HTTP alongside a WAF/CAPTCHA endpoint
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=6:size=720x1280:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      fixtureMp4,
    ]);

    mockServer = http.createServer((req, res) => {
      if (req.url === '/video/7400123456789012345.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        fs.createReadStream(fixtureMp4).pipe(res);
        return;
      }
      if (req.url === '/captcha') {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><div>抖音安全验证 verifycenter captcha</div></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1a. Radar scan must NOT fabricate fake Douyin videos
    const scan = await runDouyinRadarScan({ includeSampleBenchmark: true });
    assert.ok(scan.trends.length >= 3);
    assert.ok(scan.trends.every((t) => t.filterStatus === 'approved'));
    const unbackedSample = scan.trends.find((t) => t.sourceAcquisitionStatus === 'pending_download');
    assert.ok(unbackedSample, 'Sample benchmark without real MP4 must be marked pending_download');
    assert.equal(unbackedSample?.localVideoUrl, undefined, 'Must never synthesize fake preview MP4 for sample Douyin rows');

    // 1b. Simulated Douyin WAF/CAPTCHA must fail honestly (no fake file)
    const blockedRes = await downloadAndIngestDouyinUrl({
      url: `${baseUrl}/captcha`,
      title: 'Blocked WAF Video',
    });
    assert.equal(blockedRes.downloadedVideo, false);
    assert.equal(blockedRes.trend.sourceAcquisitionStatus, 'blocked_access');
    assert.equal(blockedRes.trend.localVideoUrl, undefined);

    // 1c. Real MP4 download & FFprobe validation into BQI_P11/01_DOUYIN_SOURCES/
    const realDownload = await downloadAndIngestDouyinUrl({
      url: `${baseUrl}/video/7400123456789012345.mp4`,
      title: `Tổng tài giả làm shipper ${e2eId}`,
      creator: 'XingChen Douyin Studio',
      category: 'Phim ngắn',
      chineseTranscriptHint: '小伙子送奶茶迟到了三分钟，对方大小姐正准备发火，却发现他才是继承人。',
    });
    assert.equal(realDownload.downloadedVideo, true, realDownload.notice);
    assert.equal(realDownload.trend.sourceAcquisitionStatus, 'downloaded');
    assert.ok(realDownload.bqiRelativePath?.startsWith('BQI_P11/01_DOUYIN_SOURCES/'));
    downloadedSourceFileName = realDownload.trend.sourceFileName;

    // 2. Manual Ingest (9-Factor Scored) without MP4 must be rejected by strict production guard
    const manualNoMp4 = ingestManualLicensedTrend({
      title: `Chưa có MP4 ${e2eId}`,
      creator: 'Partner Studio',
      category: 'Phim ngắn',
      views: 420_000,
      likes: 38_000,
      comments: 2_100,
      shares: 4_500,
      chineseTranscriptHint: '深夜面包店老板默默帮迷路女孩联系家人。',
      durationSec: 26,
    });
    await assert.rejects(
      () => runOneClickAutonomousCycle({ trendId: manualNoMp4.id }),
      /Chưa có video Douyin thực tế|BQI_P11\/01_DOUYIN_SOURCES/,
    );

    // 3. Run 1-Click Autonomous Cycle with REAL downloaded Douyin MP4 source
    state.settings.requirePublishApproval = true;
    const autoRes = await runOneClickAutonomousCycle({
      ownerId: 'audit_e2e',
      trendId: realDownload.trend.id,
      title: realDownload.trend.title,
      sourceTranscriptZh: realDownload.trend.chineseTranscriptHint,
    });
    const produced = autoRes.project;
    createdOneClickId = produced.id;

    assert.equal(produced.status, 'ready_to_publish');
    assert.equal(autoRes.youtubeAutoPublished, 0, 'requirePublishApproval=true must await explicit YouTube publish approval');
    assert.equal(produced.originalAudioPurged, true);
    assert.ok(produced.vnLongScript.trim().length > 20, 'Vietnamese Long script should be generated');
    assert.ok(produced.vnShortScript.trim().length > 15, 'Vietnamese Shorts script should be generated');
    assert.notEqual(produced.vnLongScript, produced.vnShortScript, 'Long and Shorts scripts must be independent');
    assert.ok(produced.longAudioUrl?.startsWith('/api/media/audio/'));
    assert.ok(produced.shortAudioUrl?.startsWith('/api/media/audio/'));
    assert.ok(produced.longVideoUrl?.startsWith('/api/media/renders/'));
    assert.ok(produced.shortVideoUrl?.startsWith('/api/media/renders/'));
    assert.equal(produced.qaResult?.passed, true, `QA issues: ${produced.qaResult?.issues.join(' | ')}`);
    assert.equal(produced.qaResult?.levels?.length, 5);
    assert.equal(produced.qaResult?.longProbe?.width, 1920);
    assert.equal(produced.qaResult?.longProbe?.height, 1080);
    assert.equal(produced.qaResult?.shortProbe?.width, 1080);
    assert.equal(produced.qaResult?.shortProbe?.height, 1920);
    assert.equal(produced.qaResult?.longProbe?.audioStreams, 1);
    assert.equal(produced.qaResult?.shortProbe?.audioStreams, 1);

    // Verify structured BQI_P11 output inventory
    const tree = nexusStorage.getBqiStorageTree('localhost:3000');
    assert.equal(tree.environmentMode, 'localhost');
    assert.ok(tree.files.some((f) => f.relativePath === `BQI_P11/06_FINAL_VIDEOS/Long_Videos/long_${produced.id}.mp4`));
    assert.ok(tree.files.some((f) => f.relativePath === `BQI_P11/06_FINAL_VIDEOS/Shorts/short_${produced.id}.mp4`));

    const execState = getLiveExecutionState();
    assert.equal(execState.status, 'completed');
    assert.equal(execState.progressPct, 100);
    assert.equal(execState.steps.length, 8);

    // 4. Test AI Voice Remake ("Làm lại giọng thuyết minh") without re-downloading source
    const remade = await redoVoiceoverForProject(
      produced.id,
      'Đọc tự nhiên và nhấn nhá cao trào kịch tính hơn',
      'youthful',
    );
    assert.equal(remade.voiceProfile, 'youthful');
    assert.equal(remade.qaResult?.passed, true, 'Remade voiceover output must pass 5-level QA');

    // 5. Verify AI Voice Assistant export_and_locate & check_progress commands
    const locateRes = await processVoiceAssistantCommand({
      message: 'Video thành phẩm lưu ở đâu?',
      activeProjectId: produced.id,
      speakReply: false,
      hostHeader: 'example.run.app',
    });
    assert.equal(locateRes.actionResult.intent, 'export_and_locate');
    assert.ok((locateRes.actionResult.downloadUrls?.length || 0) >= 2);

    // 6. Verify Schedule Slot Created & Duplicate Schedule Prevented
    const slots = state.schedules.filter((s) => s.projectId === produced.id);
    assert.equal(slots.length, 2);
    const secondCallSlots = ensureSchedulesForProject(produced);
    assert.equal(secondCallSlots.length, 0);

    // 7. Verify Duplicate Execution Prevention & Checkpoint Reuse
    const checkpointReRun = await runFullProductionPipeline(produced.id, { autoScheduleYouTube: true });
    assert.equal(checkpointReRun.qaResult?.passed, true);

    // 8. Honest Check on YouTube Upload without valid OAuth Token -> returns structured 401 YouTubeApiError
    await assert.rejects(
      () => publishScheduleToYouTube(slots[0].id, 'invalid_token_probe', false),
      (err: unknown) => err instanceof YouTubeApiError && err.httpStatus === 401,
    );
    const failedSlot = state.schedules.find((s) => s.id === slots[0].id);
    assert.equal(failedSlot?.youtubeVideoId, undefined);
  } finally {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    }
    if (fs.existsSync(fixtureMp4)) fs.unlinkSync(fixtureMp4);
    const prevTrendIds = new Set(prevSnapshot.trends.map((t) => t.id));
    const newlyDownloadedFiles = state.trends
      .filter((t) => !prevTrendIds.has(t.id) && t.sourceFileName)
      .map((t) => t.sourceFileName as string);
    if (downloadedSourceFileName && !newlyDownloadedFiles.includes(downloadedSourceFileName)) {
      newlyDownloadedFiles.push(downloadedSourceFileName);
    }
    if (createdOneClickId) {
      cleanupProjectArtifacts(createdOneClickId, newlyDownloadedFiles[0]);
      for (let i = 1; i < newlyDownloadedFiles.length; i += 1) {
        cleanupProjectArtifacts('none', newlyDownloadedFiles[i]);
      }
    } else {
      for (const sf of newlyDownloadedFiles) {
        cleanupProjectArtifacts('none', sf);
      }
    }
    state.trends = prevSnapshot.trends;
    state.rights = prevSnapshot.rights;
    state.projects = prevSnapshot.projects;
    state.jobs = prevSnapshot.jobs;
    state.schedules = prevSnapshot.schedules;
    state.assets = prevSnapshot.assets;
    state.reports = prevSnapshot.reports;
    state.logs = prevSnapshot.logs;
    state.settings.requirePublishApproval = prevSnapshot.requirePublishApproval;
    state.quota.geminiCallsToday = prevSnapshot.geminiCallsToday;
    state.quota.ttsCharactersToday = prevSnapshot.ttsCharactersToday;
    state.quota.processedJobsCount = prevSnapshot.processedJobsCount;
    state.quota.totalProcessingTimeMs = prevSnapshot.totalProcessingTimeMs;
    nexusStorage.save();
  }
});

test('Stability Suite: Media Ticket Auth, Daily Slot Spreading, Quota Exhaustion Recovery, Retry Backoff & Upload Offset Probe', async () => {
  const state = nexusStorage.getState();
  const prevState = {
    jobs: [...state.jobs],
    projects: [...state.projects],
    schedules: [...state.schedules],
    geminiCallsToday: state.quota.geminiCallsToday,
    geminiDailyFreeLimit: state.quota.geminiDailyFreeLimit,
    autoHealedCount: state.quota.autoHealedCount,
  };

  try {
    // 1. Media Ticket Issuance & Tamper Detection
    const issued = issueMediaTicket('uid_operator_1', 60_000);
    assert.equal(verifyMediaTicket(issued.ticket).valid, true);
    assert.equal(verifyMediaTicket(`${issued.ticket}tamper`).valid, false);
    assert.equal(verifyMediaTicket('uid.1000.deadbeef').valid, false);

    // 2. Daily Cap Slot Spreading (1 Long + 1 Short per day)
    const p1: ProductionProjectItem = {
      id: 'proj_slot_1',
      ownerId: 'test',
      trendId: '',
      rightId: '',
      title: 'Slot Day 1',
      vnTitle: 'Slot Day 1',
      sourceTranscriptZh: '',
      vnLongScript: 'L1',
      vnShortScript: 'S1',
      hookText: 'H1',
      longSubtitles: '',
      shortSubtitles: '',
      voiceProfile: 'storytelling',
      voiceSpeed: 1,
      longDurationSec: 20,
      shortDurationSec: 15,
      status: 'ready_to_publish',
      originalAudioPurged: true,
      estimatedCostUsd: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const p2: ProductionProjectItem = { ...p1, id: 'proj_slot_2', title: 'Slot Day 2', vnTitle: 'Slot Day 2' };
    state.projects.unshift(p1, p2);
    const s1 = ensureSchedulesForProject(p1);
    const s2 = ensureSchedulesForProject(p2);
    assert.equal(s1.length, 2);
    assert.equal(s2.length, 2);
    const long1Day = s1.find((s) => s.format === 'long')?.scheduledAtIso.slice(0, 10);
    const long2Day = s2.find((s) => s.format === 'long')?.scheduledAtIso.slice(0, 10);
    assert.notEqual(long1Day, long2Day, 'Daily cap = 1 must spread Long videos across separate days');

    // 3. Due Retry Backoff Recovery resets both Job and Project to queued
    state.projects.unshift({
      ...p1,
      id: 'proj_retry_rec',
      status: 'needs_intervention',
    });
    state.jobs.unshift({
      id: 'job_retry_rec',
      projectId: 'proj_retry_rec',
      stage: 'VOICE_GENERATION',
      agentName: 'Voice Agent',
      department: 'translation_voice',
      status: 'retrying',
      retryCount: 1,
      maxRetries: 3,
      nextRetryAt: new Date(Date.now() - 1000).toISOString(),
      inputSummary: 'retry test',
      outputSummary: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const retriedCount = resumeDueRetryingJobs();
    assert.ok(retriedCount >= 1);
    assert.equal(state.jobs.find((j) => j.id === 'job_retry_rec')?.status, 'queued');
    assert.equal(state.projects.find((p) => p.id === 'proj_retry_rec')?.status, 'queued');

    // 4. Quota Exhaustion Pause & Recovery resets Project status back to queued
    state.quota.geminiDailyFreeLimit = 5;
    state.quota.geminiCallsToday = 5;
    const paused = pauseNonEssentialJobsOnExhaustion('Audit quota simulation');
    assert.ok(paused >= 1);
    assert.equal(state.projects.find((p) => p.id === 'proj_retry_rec')?.status, 'paused_quota');

    state.quota.geminiCallsToday = 0;
    state.quota.geminiDailyFreeLimit = prevState.geminiDailyFreeLimit;
    const resumed = resumePausedJobsIfQuotaRecovered();
    assert.ok(resumed >= 1);
    assert.equal(state.projects.find((p) => p.id === 'proj_retry_rec')?.status, 'queued');

    // 5. Resumable Upload Offset Query safely returns -1 on unreachable/expired URI
    const offset = await queryResumableUploadOffset('http://127.0.0.1:1/expired-upload-session', 1024);
    assert.equal(offset, -1);

    // 6. Self-Healing 10-Subsystem Diagnostic check
    const checks = await runSelfHealingDiagnostics();
    assert.equal(checks.length, 10);
  } finally {
    state.jobs = prevState.jobs;
    state.projects = prevState.projects;
    state.schedules = prevState.schedules;
    state.quota.geminiCallsToday = prevState.geminiCallsToday;
    state.quota.geminiDailyFreeLimit = prevState.geminiDailyFreeLimit;
    state.quota.autoHealedCount = prevState.autoHealedCount;
    nexusStorage.save();
  }
});

test('Regression Hardening: WebM purge fallback, 15fps normalization + audio limiter QA PASS, and past schedule auto-shift', async () => {
  const state = nexusStorage.getState();
  const prevState = {
    projects: [...state.projects],
    schedules: [...state.schedules],
    logs: [...state.logs],
  };

  const regId = `reg_${Date.now()}`;
  const webmPath = path.join('/tmp', `lowfps_${regId}.webm`);
  const wavPath = path.join(AUDIO_DIR, `reg_audio_${regId}.wav`);
  const srtPath = path.join(SUBS_DIR, `reg_sub_${regId}.srt`);

  try {
    // Build 15fps VP8/Vorbis .webm (fails -c:v copy into MP4 and would fail fps>=24 QA without fps=30 normalization)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=6:size=640x360:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:duration=6',
      '-c:v',
      'libvpx',
      '-b:v',
      '400k',
      '-c:a',
      'libvorbis',
      webmPath,
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=6',
      '-af',
      'volume=1.2',
      wavPath,
    ]);
    fs.writeFileSync(
      srtPath,
      '1\n00:00:00,200 --> 00:00:05,200\nKiểm thử tự động khung hình và âm lượng chuẩn.\n',
      'utf-8',
    );

    const purgedPath = await purgeOriginalAudioTrack(webmPath, regId);
    assert.ok(fs.existsSync(purgedPath));

    const rendered = await renderIndependentDualVideos({
      projectId: regId,
      silentSourceVideoPath: purgedPath,
      longAudioWavPath: wavPath,
      shortAudioWavPath: wavPath,
      longSrtPath: srtPath,
      shortSrtPath: srtPath,
      voiceSpeed: 1.0,
    });

    const qa = await runQualityAssuranceAudit({
      longVideoPath: rendered.longVideoPath,
      shortVideoPath: rendered.shortVideoPath,
      originalAudioPurged: true,
      longSrtContent: fs.readFileSync(srtPath, 'utf-8'),
      shortSrtContent: fs.readFileSync(srtPath, 'utf-8'),
    });
    assert.equal(qa.passed, true, `QA expected PASS after 30fps + limiter: ${qa.issues.join(' | ')}`);
    assert.ok((qa.longProbe?.fps || 0) >= 24);
    assert.ok((qa.shortProbe?.fps || 0) >= 24);
    assert.ok((qa.longProbe?.maxVolumeDb ?? 10) <= 0.1);

    // Verify stale scheduledAtIso gets shifted into future before YouTube upload call
    state.projects.unshift({
      id: regId,
      ownerId: 'test',
      trendId: '',
      rightId: '',
      title: 'Past Schedule Shift Test',
      vnTitle: 'Past Schedule Shift Test',
      sourceTranscriptZh: '',
      vnLongScript: 'L',
      vnShortScript: 'S',
      hookText: 'H',
      longSubtitles: '',
      shortSubtitles: '',
      voiceProfile: 'storytelling',
      voiceSpeed: 1,
      longDurationSec: 6,
      shortDurationSec: 6,
      status: 'ready_to_publish',
      originalAudioPurged: true,
      qaResult: qa,
      estimatedCostUsd: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const stalePastIso = new Date(Date.now() - 3 * 3600_000).toISOString();
    state.schedules.unshift({
      id: `sched_stale_${regId}`,
      projectId: regId,
      format: 'long',
      title: 'Stale Schedule Slot',
      description: 'Test',
      hashtags: '#Test',
      playlistId: '',
      scheduledAtIso: stalePastIso,
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'queued',
      uploadAttempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await assert.rejects(
      () => publishScheduleToYouTube(`sched_stale_${regId}`, 'invalid_token_probe', false),
      (err: unknown) => err instanceof YouTubeApiError && err.httpStatus === 401,
    );
    const updatedSched = state.schedules.find((s) => s.id === `sched_stale_${regId}`);
    assert.ok(updatedSched);
    assert.ok(
      Date.parse(updatedSched!.scheduledAtIso) > Date.now() + 10 * 60_000,
      'Stale scheduledAtIso must auto-shift into the future before contacting YouTube API',
    );
  } finally {
    if (fs.existsSync(webmPath)) fs.unlinkSync(webmPath);
    if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
    if (fs.existsSync(srtPath)) fs.unlinkSync(srtPath);
    cleanupProjectArtifacts(regId);
    state.projects = prevState.projects;
    state.schedules = prevState.schedules;
    state.logs = prevState.logs;
    nexusStorage.save();
  }
});

test('Douyin Extraction & 1-Click Discovery Guard: _ROUTER_DATA parsing, stale project path purge, and autonomous Partner API discovery', async () => {
  const sampleHtml = `
    <html><head><title>Test - 抖音</title></head><body>
    <script>window._ROUTER_DATA = {"loaderData":{"video":{"videoInfo":{"item_list":[{"desc":"Tổng tài thử lòng nhân viên","author":{"nickname":"BQI Studio"},"video":{"play_addr":{"url_list":["//aweme.snssdk.com/aweme/v1/playwm/?video_id=abc123","https:\\u002F\\u002Fcdn.example.com\\u002Fclip.mp4"]}}}]}}}};</script>
    <img src="https://cdn.example.com/poster.png" />
    </body></html>
  `;
  const extracted = extractStreamUrlsFromHtml(sampleHtml);
  assert.ok(
    extracted.streamUrls.some((u) => u.includes('https://aweme.snssdk.com/aweme/v1/play/?video_id=abc123')),
    'Should parse _ROUTER_DATA URL, add https:, and strip playwm watermark flag',
  );
  assert.ok(
    extracted.streamUrls.some((u) => u === 'https://cdn.example.com/clip.mp4'),
    'Should unescape \\u002F slashes inside _ROUTER_DATA',
  );
  assert.ok(
    !extracted.streamUrls.some((u) => u.endsWith('.png')),
    'Must ignore non-video image assets',
  );
  assert.equal(extracted.title, 'Tổng tài thử lòng nhân viên');
  assert.equal(extracted.creator, 'BQI Studio');

  const state = nexusStorage.getState();
  const prevSnapshot = {
    trends: [...state.trends],
    projects: [...state.projects],
    jobs: [...state.jobs],
    schedules: [...state.schedules],
    assets: [...state.assets],
    logs: [...state.logs],
    endpoint: process.env.DOUYIN_API_ENDPOINT,
    token: process.env.DOUYIN_API_TOKEN,
  };

  const autoId = `auto_${Date.now()}`;
  const fixtureMp4 = path.join('/tmp', `partner_douyin_${autoId}.mp4`);
  let mockServer: http.Server | undefined;
  let createdProjectId: string | undefined;
  let createdSourceFile: string | undefined;

  try {
    // 1. Stale missing/fake project sourceVideoPath cleanup
    state.projects.unshift({
      id: `stale_${autoId}`,
      ownerId: 'test',
      trendId: '',
      rightId: '',
      title: 'Stale Fake Project',
      vnTitle: 'Stale Fake Project',
      sourceVideoPath: path.join(UPLOADS_DIR, 'douyin_dy_eval_deleted_99.mp4'),
      sourceTranscriptZh: '',
      vnLongScript: '',
      vnShortScript: '',
      hookText: '',
      longSubtitles: '',
      shortSubtitles: '',
      voiceProfile: 'storytelling',
      voiceSpeed: 1,
      longDurationSec: 20,
      shortDurationSec: 15,
      status: 'queued',
      originalAudioPurged: false,
      estimatedCostUsd: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    purgeLegacyFakeDouyinFiles();
    const cleanedProj = state.projects.find((p) => p.id === `stale_${autoId}`);
    assert.equal(cleanedProj?.sourceVideoPath, undefined, 'Stale nonexistent sourceVideoPath must be cleared');

    // 2. Empty trends/projects + configured Partner API -> 1-Click auto-discovers & downloads MP4
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=6:size=720x1280:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=480:duration=6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      fixtureMp4,
    ]);

    let baseUrl = '';
    mockServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/partner/feed')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              douyinId: `partner_${autoId}`,
              title: `Tự động phát hiện Douyin ${autoId}`,
              creator: 'Partner Feed Creator',
              category: 'Phim ngắn',
              durationSec: 6,
              views: 980_000,
              likes: 85_000,
              comments: 3_400,
              shares: 12_000,
              ageHours: 12,
              videoDownloadUrl: `${baseUrl}/media/partner.mp4`,
              transcriptHint: '深夜便利店里的一句问候，改变了两个陌生人的生活。',
            },
          ]),
        );
        return;
      }
      if (req.url === '/media/partner.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        fs.createReadStream(fixtureMp4).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    state.trends = [];
    state.projects = [];
    process.env.DOUYIN_API_ENDPOINT = `${baseUrl}/partner/feed`;
    process.env.DOUYIN_API_TOKEN = 'test_partner_token';

    const autoRes = await runOneClickAutonomousCycle({
      ownerId: 'auto_discovery_test',
      title: 'phim ngắn tiện lợi',
    });
    createdProjectId = autoRes.project.id;
    const discoveredTrend = state.trends.find((t) => t.douyinId === `partner_${autoId}`);
    createdSourceFile = discoveredTrend?.sourceFileName;
    assert.equal(autoRes.project.status, 'ready_to_publish');
    assert.equal(autoRes.project.qaResult?.passed, true);
    assert.equal(discoveredTrend?.sourceAcquisitionStatus, 'downloaded');
  } finally {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    }
    if (fs.existsSync(fixtureMp4)) fs.unlinkSync(fixtureMp4);
    const cleanupIds = new Set<string>(createdProjectId ? [createdProjectId] : []);
    for (const p of state.projects) cleanupIds.add(p.id);
    const cleanupSourceFiles = new Set<string>(createdSourceFile ? [createdSourceFile] : []);
    for (const t of state.trends) {
      if (t.sourceFileName) cleanupSourceFiles.add(t.sourceFileName);
    }
    const sourceList = [...cleanupSourceFiles];
    if (cleanupIds.size === 0 && sourceList.length > 0) {
      for (const sf of sourceList) cleanupProjectArtifacts('none', sf);
    } else {
      let idx = 0;
      for (const pid of cleanupIds) {
        cleanupProjectArtifacts(pid, sourceList[idx]);
        idx += 1;
      }
      for (; idx < sourceList.length; idx += 1) {
        cleanupProjectArtifacts('none', sourceList[idx]);
      }
    }
    if (prevSnapshot.endpoint === undefined) delete process.env.DOUYIN_API_ENDPOINT;
    else process.env.DOUYIN_API_ENDPOINT = prevSnapshot.endpoint;
    if (prevSnapshot.token === undefined) delete process.env.DOUYIN_API_TOKEN;
    else process.env.DOUYIN_API_TOKEN = prevSnapshot.token;
    state.trends = prevSnapshot.trends;
    state.projects = prevSnapshot.projects;
    state.jobs = prevSnapshot.jobs;
    state.schedules = prevSnapshot.schedules;
    state.assets = prevSnapshot.assets;
    state.logs = prevSnapshot.logs;
    nexusStorage.save();
  }
});

test('Always-On Background Supervisor, Autonomous Self-Heal Cycle, Assistant Self-Heal Intent & YouTube API Diagnostics', async () => {
  const state = nexusStorage.getState();
  const prevSnapshot = {
    jobs: [...state.jobs],
    projects: [...state.projects],
    schedules: [...state.schedules],
    logs: [...state.logs],
    autoHealedCount: state.quota.autoHealedCount,
  };

  try {
    // 1. Stalled project + past schedule should be automatically repaired by runAutonomousSelfHealCycle
    const stalledUpdatedAt = new Date(Date.now() - 10 * 60_000).toISOString();
    state.jobs.unshift({
      id: 'job_stalled_heal',
      projectId: 'proj_stalled_heal',
      stage: 'VIETNAMESE_SCRIPT',
      agentName: 'Editorial Agent',
      department: 'editorial',
      status: 'running',
      retryCount: 0,
      maxRetries: 3,
      inputSummary: 'stalled test',
      outputSummary: '',
      createdAt: stalledUpdatedAt,
      updatedAt: stalledUpdatedAt,
    });
    state.schedules.unshift({
      id: 'sched_past_heal',
      projectId: 'proj_stalled_heal',
      format: 'long',
      title: 'Past Slot To Heal',
      description: 'Test',
      hashtags: '#BQI',
      playlistId: '',
      scheduledAtIso: new Date(Date.now() - 4 * 3600_000).toISOString(),
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'failed',
      lastError: 'YOUTUBE_INVALID_PUBLISH_AT: stale timestamp',
      uploadAttempts: 1,
      createdAt: stalledUpdatedAt,
      updatedAt: stalledUpdatedAt,
    });

    const healRes = await runAutonomousSelfHealCycle({
      trigger: 'manual',
      allowDouyinReplenish: false,
    });
    assert.ok(healRes.repairs.length >= 2, `Expected >=2 repairs, got ${healRes.repairs.length}`);
    assert.equal(state.jobs.find((j) => j.id === 'job_stalled_heal')?.status, 'queued');
    const healedSched = state.schedules.find((s) => s.id === 'sched_past_heal');
    assert.equal(healedSched?.status, 'queued');
    assert.ok(Date.parse(healedSched!.scheduledAtIso) > Date.now() + 30 * 60_000);

    const sup = getAssistantSupervisorState();
    assert.equal(sup.active, true);
    assert.equal(sup.mode, 'background_autonomous');
    assert.ok(sup.events.some((e) => e.type === 'auto_heal'));

    // 2. YouTube diagnostic missing-token + invalid-token check returns actionable activation URLs
    const diagNoTok = await diagnoseYouTubeConnection();
    assert.equal(diagNoTok.ok, false);
    assert.equal(diagNoTok.code, 'TOKEN_MISSING');
    assert.ok(diagNoTok.activationUrl.includes('youtube.googleapis.com'));
    assert.ok(diagNoTok.analyticsActivationUrl.includes('youtubeanalytics.googleapis.com'));

    const diagBadTok = await diagnoseYouTubeConnection('invalid_probe_token');
    assert.equal(diagBadTok.ok, false);
    assert.equal(diagBadTok.code, 'YOUTUBE_TOKEN_EXPIRED');

    // 3. Voice Assistant 'self_heal' intent executes autonomously
    const assistantRes = await processVoiceAssistantCommand({
      message: 'Kiểm tra và tự khắc phục lỗi API YouTube và hệ thống',
      speakReply: false,
    });
    assert.equal(assistantRes.actionResult.intent, 'self_heal');
    assert.equal(assistantRes.actionResult.success, true);
  } finally {
    state.jobs = prevSnapshot.jobs;
    state.projects = prevSnapshot.projects;
    state.schedules = prevSnapshot.schedules;
    state.logs = prevSnapshot.logs;
    state.quota.autoHealedCount = prevSnapshot.autoHealedCount;
    nexusStorage.save();
  }
});

test('Exact Character Speech Extraction & Faithful Vietnamese Translation (No Fabrication)', async () => {
  const uniqueId = `speech_verify_${Date.now()}`;
  const spokenMp4 = path.join('/tmp', `${uniqueId}.mp4`);
  const silentToneMp4 = path.join('/tmp', `${uniqueId}_silent.mp4`);
  let generatedAudioPath = '';

  try {
    // 1. Create real spoken dialogue WAV using resilient TTS provider failover and mux into an MP4 video
    const speechRes = await synthesizeWithProviderFailover({
      text: 'Anh đừng đi mà, ly trà sữa này em đã đợi ba tiếng rồi.',
      voiceProfile: 'female_narrative',
      outputBasename: uniqueId,
    });
    generatedAudioPath = speechRes.filePath;

    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=#0f172a:s=640x360:d=6:r=24',
      '-i',
      speechRes.filePath,
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      spokenMp4,
    ]);

    const extracted = await extractExactVideoDialogueWithGemini({
      videoPath: spokenMp4,
      hasAudio: true,
    });
    assert.equal(extracted.speechDetected, true, 'Spoken video must detect real dialogue');
    assert.equal(isNoSpeechTranscript(extracted.transcript), false);
    assert.ok(
      /trà sữa|đừng đi|ba tiếng/i.test(extracted.transcript),
      `Extracted transcript must match actual spoken words, got: ${extracted.transcript}`,
    );

    // 2. Faithful translation must keep actual speech meaning without fabricating unrelated plotlines
    const translated = await buildVietnameseDualScriptsWithGemini({
      sourceTitle: 'Video không liên quan tên giả',
      sourceCategory: 'Phim ngắn',
      chineseTranscript: extracted.transcript,
      targetDurationLongSec: 15,
      targetDurationShortSec: 10,
    });
    assert.ok(
      /trà sữa|đừng đi|ba tiếng|chờ/i.test(translated.longScript),
      `Long translation must stay faithful to spoken words, got: ${translated.longScript}`,
    );

    // 3. Pure sine-wave tone (no speech) must NOT hallucinate fake dialogue
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=#1e293b:s=640x360:d=4:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      silentToneMp4,
    ]);

    const noSpeechRes = await extractExactVideoDialogueWithGemini({
      videoPath: silentToneMp4,
      hasAudio: true,
    });
    assert.equal(noSpeechRes.speechDetected, false, `Expected [NO_SPEECH] for sine tone, got: ${noSpeechRes.transcript}`);
    assert.equal(noSpeechRes.transcript, '[NO_SPEECH]');
  } finally {
    for (const p of [spokenMp4, silentToneMp4, generatedAudioPath]) {
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // Ignore test temp cleanup error
        }
      }
    }
  }
});

test('Upgrade Verification: Subtitle-free render, Thematic Grouping, Series Episode Continuation & Per-Model Voice Cooldown', async () => {
  const state = nexusStorage.getState();
  const prevWatchlist = [...(state.seriesWatchlist || [])];
  const prevTrends = [...state.trends];
  const testId = `upg_${Date.now()}`;
  const silentVideo = path.join('/tmp', `upg_silent_${testId}.mp4`);
  const wavAudio = path.join(AUDIO_DIR, `upg_audio_${testId}.wav`);
  const dummySrt = path.join(SUBS_DIR, `upg_sub_${testId}.srt`);
  let groupedLongPath = '';
  let groupedShortPath = '';

  try {
    // 1. Subtitle-free dual MP4 rendering & QA verification
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=#0f172a:s=720x1280:d=6:r=24',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-an',
      silentVideo,
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=6',
      wavAudio,
    ]);
    fs.writeFileSync(
      dummySrt,
      '1\n00:00:00,200 --> 00:00:05,200\nLời thuyết minh kiểm thử không hiện phụ đề trên video.\n',
      'utf-8',
    );

    const rendered = await renderIndependentDualVideos({
      projectId: testId,
      silentSourceVideoPath: silentVideo,
      longAudioWavPath: wavAudio,
      shortAudioWavPath: wavAudio,
      longSrtPath: dummySrt,
      shortSrtPath: dummySrt,
      voiceSpeed: 1.0,
    });
    const qa = await runQualityAssuranceAudit({
      longVideoPath: rendered.longVideoPath,
      shortVideoPath: rendered.shortVideoPath,
      originalAudioPurged: true,
      longSrtContent: fs.readFileSync(dummySrt, 'utf-8'),
      shortSrtContent: fs.readFileSync(dummySrt, 'utf-8'),
    });
    assert.equal(qa.passed, true);
    assert.equal(qa.longProbe?.subtitlesSynced, true);

    // 2. Content grouping into BQI_P11/06_FINAL_VIDEOS/Theo_Nhom/<groupSlug>/
    const groupInfo = resolveContentGroup('Phim ngắn', 'Tổng tài thử lòng nhân viên Tập 1', true);
    assert.equal(groupInfo.slug, 'series_nhieu_tap');
    const gLong = syncGroupedVideoToBqiFolder(rendered.longVideoPath, groupInfo.slug, 'Long_Videos', `long_${testId}.mp4`);
    const gShort = syncGroupedVideoToBqiFolder(rendered.shortVideoPath, groupInfo.slug, 'Shorts', `short_${testId}.mp4`);
    groupedLongPath = gLong.serverPath;
    groupedShortPath = gShort.serverPath;
    assert.ok(fs.existsSync(groupedLongPath));
    assert.ok(fs.existsSync(groupedShortPath));
    assert.ok(gLong.relativePath.startsWith('BQI_P11/06_FINAL_VIDEOS/Theo_Nhom/series_nhieu_tap/Long_Videos/'));

    const tree = nexusStorage.getBqiStorageTree('localhost:3000');
    assert.ok(tree.files.some((f) => f.relativePath === gLong.relativePath && f.contentGroup === groupInfo.label));

    // 3. Series episode detection & continuation memory (Tập 1 -> next 2, Tập 2 -> next 3)
    const parsedZh = extractSeriesEpisodeInfo('霸总隐瞒身份第1集');
    assert.equal(parsedZh.isEpisodic, true);
    assert.equal(parsedZh.episodeNumber, 1);

    const t1 = ingestManualLicensedTrend({
      title: `Ký ức Tổng tài giả shipper ${testId} Tập 1`,
      creator: 'Series Creator',
      category: 'Phim ngắn',
      views: 150_000,
      likes: 12_000,
      comments: 600,
      shares: 900,
    });
    const w1 = upsertSeriesWatchlistFromTrend(t1);
    assert.ok(w1);
    assert.equal(w1?.lastEpisodeNumber, 1);
    assert.equal(w1?.nextEpisodeNumber, 2);

    const t2 = ingestManualLicensedTrend({
      title: `Ký ức Tổng tài giả shipper ${testId} Tập 2`,
      creator: 'Series Creator',
      category: 'Phim ngắn',
      views: 210_000,
      likes: 18_000,
      comments: 800,
      shares: 1_200,
    });
    const w2 = upsertSeriesWatchlistFromTrend(t2);
    assert.ok(w2);
    assert.equal(w2?.lastEpisodeNumber, 2);
    assert.equal(w2?.nextEpisodeNumber, 3);

    // 4. Per-model TTS cooldown must NOT block sibling Gemini TTS model
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'probe_key_for_unit_test';
    try {
      setGeminiModelCooldown('gemini-3.8-flash-tts', -1);
      setGeminiModelCooldown('gemini-3.8-flash-lite-tts', 30_000);
      const providers = listAvailableTTSProviders();
      const lite = providers.find((p) => p.id === 'gemini_flash_lite_tts');
      const flash = providers.find((p) => p.id === 'gemini_flash_tts');
      assert.equal(lite?.available, false, 'Lite model in cooldown should be unavailable');
      assert.equal(flash?.available, true, 'Flash TTS model must stay available independently');
    } finally {
      setGeminiModelCooldown('gemini-3.8-flash-lite-tts', -1);
      setGeminiModelCooldown('gemini-3.8-flash-tts', -1);
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  } finally {
    for (const p of [silentVideo, wavAudio, dummySrt, groupedLongPath, groupedShortPath]) {
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore cleanup error
        }
      }
    }
    cleanupProjectArtifacts(testId);
    state.seriesWatchlist = prevWatchlist;
    state.trends = prevTrends;
    nexusStorage.save();
  }
});


