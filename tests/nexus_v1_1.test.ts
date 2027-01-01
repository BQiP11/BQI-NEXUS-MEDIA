import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nexusStorage } from '../server/storage.ts';
import {
  canConsumeFreeServiceQuota,
  getResourceManagerSnapshot,
  pauseNonEssentialJobsOnExhaustion,
  resumePausedJobsIfQuotaRecovered,
} from '../server/resourceManager.ts';
import {
  buildDailyExecutiveReport,
  classifyPipelineError,
  ensureSchedulesForProject,
  retryDeadLetterJob,
  runSelfHealingDiagnostics,
} from '../server/orchestrator.ts';
import {
  generateLicensedVisualStoryboard,
  purgeOriginalAudioTrack,
  renderIndependentDualVideos,
  runQualityAssuranceAudit,
  writeSrtFile,
} from '../server/videoEngine.ts';
import { computeTrendScores } from '../server/douyinAdapter.ts';

const execFileAsync = promisify(execFile);

test('V1.1 Official Operating Configuration defaults enforce 0 VND Free-Services-First & Adaptive AI', () => {
  const state = nexusStorage.getState();
  assert.equal(state.settings.monthlyBudgetUsd, 0);
  assert.equal(state.settings.costPolicy, 'free_services_first');
  assert.equal(state.settings.dailyLongCount, 1);
  assert.equal(state.settings.dailyShortCount, 1);
  assert.equal(state.settings.longDurationMode, 'adaptive_ai');
  assert.equal(state.settings.voiceSelectionMode, 'adaptive_ai');
});

test('Resource Manager tracks quotas, enforces free-tier gate, and pauses/resumes non-essential jobs', () => {
  const state = nexusStorage.getState();
  const prevGemini = state.quota.geminiCallsToday;
  const prevLimit = state.quota.geminiDailyFreeLimit;

  state.quota.geminiDailyFreeLimit = 10;
  state.quota.geminiCallsToday = 10;
  assert.equal(canConsumeFreeServiceQuota('gemini', 1).allowed, false);

  state.jobs.unshift({
    id: 'job_test_rm_pause',
    projectId: 'proj_test_rm',
    stage: 'VIETNAMESE_SCRIPT',
    agentName: 'Test Agent',
    department: 'editorial',
    status: 'queued',
    retryCount: 0,
    maxRetries: 3,
    inputSummary: 'test',
    outputSummary: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const paused = pauseNonEssentialJobsOnExhaustion('Test quota exhaustion');
  assert.ok(paused >= 1);
  assert.equal(state.jobs.find((j) => j.id === 'job_test_rm_pause')?.status, 'paused_quota');

  state.quota.geminiCallsToday = 0;
  state.quota.geminiDailyFreeLimit = prevLimit;
  const resumed = resumePausedJobsIfQuotaRecovered();
  assert.ok(resumed >= 1);
  assert.equal(state.jobs.find((j) => j.id === 'job_test_rm_pause')?.status, 'queued');

  const rm = getResourceManagerSnapshot();
  assert.equal(rm.budgetVnd, 0);
  assert.equal(rm.costPolicy, 'free_services_first');

  // Cleanup test fixture
  state.quota.geminiCallsToday = prevGemini;
  state.jobs = state.jobs.filter((j) => j.id !== 'job_test_rm_pause');
  nexusStorage.save();
});

test('Self-Healing error classification maps all 7 categories and monitors all 10 subsystems', async () => {
  assert.equal(classifyPipelineError(new Error('YouTube quota exceeded (429)')), 'quota_error');
  assert.equal(classifyPipelineError(new Error('Unauthorized 401 token invalid')), 'authentication_error');
  assert.equal(classifyPipelineError(new Error('GEMINI_API_KEY not configured')), 'configuration_error');
  assert.equal(classifyPipelineError(new Error('ENOSPC disk full')), 'resource_exhaustion');
  assert.equal(classifyPipelineError(new Error('FFmpeg render failed: audio stream error')), 'media_processing_error');
  assert.equal(classifyPipelineError(new Error('Network timeout 503 temporarily unavailable')), 'temporary_error');
  assert.equal(classifyPipelineError(new Error('Invalid contract schema payload')), 'permanent_integration_error');

  const checks = await runSelfHealingDiagnostics();
  assert.equal(checks.length, 10);
});

test('Dead-letter job recovery requeues without deleting records', () => {
  const state = nexusStorage.getState();
  state.jobs.unshift({
    id: 'job_test_dlq',
    projectId: 'proj_test_dlq',
    stage: 'VOICE_GENERATION',
    agentName: 'Voice Agent',
    department: 'translation_voice',
    status: 'dead_letter',
    isDeadLetter: true,
    retryCount: 3,
    maxRetries: 3,
    inputSummary: 'test',
    outputSummary: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const retried = retryDeadLetterJob('job_test_dlq');
  assert.equal(retried.status, 'queued');
  assert.equal(retried.isDeadLetter, false);
  assert.equal(retried.retryCount, 0);

  state.jobs = state.jobs.filter((j) => j.id !== 'job_test_dlq');
  nexusStorage.save();
});

test('Douyin 7-day trend ranking engine computes deterministic potential score', () => {
  const scored = computeTrendScores({
    views: 500000,
    likes: 45000,
    comments: 2800,
    shares: 3200,
    ageHours: 16,
    vnYouthScore: 88,
    competitionScore: 25,
    localizationScore: 90,
    snapshots: [
      { capturedAt: new Date(Date.now() - 86400_000).toISOString(), views: 200000, likes: 15000, comments: 900, shares: 1100 },
      { capturedAt: new Date().toISOString(), views: 500000, likes: 45000, comments: 2800, shares: 3200 },
    ],
  });
  assert.ok(scored.growthRatePct > 100);
  assert.ok(scored.potentialScore >= 60 && scored.potentialScore <= 100);
});

test('FFmpeg pipeline integration: original audio purge, dual 16:9 & 9:16 renders, and 12-point QA audit pass', async () => {
  const testId = `int_${Date.now()}`;
  const rawBoard = await generateLicensedVisualStoryboard(testId, 6, 'Integration Test Story');
  const silentVideo = await purgeOriginalAudioTrack(rawBoard, testId);

  // Create real Vietnamese placeholder TTS WAV tracks using FFmpeg sine wave for audio-stream/sync QA validation
  const longWav = path.join('/tmp', `test_long_${testId}.wav`);
  const shortWav = path.join('/tmp', `test_short_${testId}.wav`);
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=7', '-ar', '48000', '-ac', '2', longWav]);
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=6', '-ar', '48000', '-ac', '2', shortWav]);

  const longSrt = writeSrtFile(`long_${testId}`, [
    { startSec: 0.5, endSec: 3.5, text: 'Cảnh mở đầu kiểm thử tự động.' },
    { startSec: 3.8, endSec: 6.5, text: 'Âm thanh gốc đã được xóa hoàn toàn.' },
  ]);
  const shortSrt = writeSrtFile(`short_${testId}`, [
    { startSec: 0.3, endSec: 3.0, text: 'Hook nhanh Shorts 9:16.' },
    { startSec: 3.2, endSec: 5.5, text: 'Kiểm định FFprobe đạt chuẩn.' },
  ]);

  const renders = await renderIndependentDualVideos({
    projectId: testId,
    silentSourceVideoPath: silentVideo,
    longAudioWavPath: longWav,
    shortAudioWavPath: shortWav,
    longSrtPath: longSrt,
    shortSrtPath: shortSrt,
    voiceSpeed: 1.0,
  });

  const qa = await runQualityAssuranceAudit({
    longVideoPath: renders.longVideoPath,
    shortVideoPath: renders.shortVideoPath,
    originalAudioPurged: true,
    longSrtContent: fs.readFileSync(longSrt, 'utf-8'),
    shortSrtContent: fs.readFileSync(shortSrt, 'utf-8'),
  });

  assert.equal(qa.passed, true, `Expected QA pass, got issues: ${qa.issues.join(' | ')}`);
  assert.equal(qa.longProbe?.width, 1920);
  assert.equal(qa.longProbe?.height, 1080);
  assert.equal(qa.shortProbe?.width, 1080);
  assert.equal(qa.shortProbe?.height, 1920);
  assert.equal(qa.longProbe?.audioStreams, 1);
  assert.equal(qa.shortProbe?.audioStreams, 1);
  assert.equal(qa.longProbe?.blackFrameSegments, 0);
  assert.equal(qa.longProbe?.subtitlesSynced, true);
  assert.equal(qa.longProbe?.visualDialogueAligned, true);

  // Test independent Long + Short scheduling without duplication
  const state = nexusStorage.getState();
  const fakeProj = {
    id: testId,
    ownerId: 'test',
    trendId: '',
    rightId: '',
    title: 'Integration Test',
    vnTitle: 'Kiểm thử tích hợp',
    sourceTranscriptZh: '',
    vnLongScript: 'Long script',
    vnShortScript: 'Short script',
    hookText: 'Hook',
    longSubtitles: '',
    shortSubtitles: '',
    voiceProfile: 'storytelling' as const,
    voiceSpeed: 1.0,
    longVideoUrl: renders.longVideoUrl,
    shortVideoUrl: renders.shortVideoUrl,
    longDurationSec: renders.longDurationSec,
    shortDurationSec: renders.shortDurationSec,
    status: 'ready_to_publish' as const,
    qaResult: qa,
    originalAudioPurged: true,
    estimatedCostUsd: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.projects.unshift(fakeProj);
  const createdSlots = ensureSchedulesForProject(fakeProj);
  assert.equal(createdSlots.length, 2);
  const duplicateCheck = ensureSchedulesForProject(fakeProj);
  assert.equal(duplicateCheck.length, 0);

  const report = buildDailyExecutiveReport();
  assert.ok(report.producedProjects >= 1);
  assert.ok(report.qaPassedProjects >= 1);

  // Cleanup test artifacts & state
  for (const f of [rawBoard, silentVideo, longWav, shortWav, longSrt, shortSrt, renders.longVideoPath, renders.shortVideoPath]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  state.projects = state.projects.filter((p) => p.id !== testId);
  state.schedules = state.schedules.filter((s) => s.projectId !== testId);
  nexusStorage.save();
});
