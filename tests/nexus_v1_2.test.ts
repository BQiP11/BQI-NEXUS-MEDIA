import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nexusStorage } from '../server/storage.ts';
import {
  adjustTrendPriorityByCeo,
  classifyProductionPriority,
  computeNineFactorContentScore,
  detectDuplicateTrendTopic,
} from '../server/douyinAdapter.ts';
import {
  applyPronunciationDictionary,
  inspectGeneratedWavAudio,
  listAvailableTTSProviders,
} from '../server/voiceProviderAdapter.ts';
import {
  generateLicensedVisualStoryboard,
  purgeOriginalAudioTrack,
  renderIndependentDualVideos,
  runQualityAssuranceAudit,
  writeSrtFile,
} from '../server/videoEngine.ts';
import {
  computePerformanceLearningSummary,
  createControlledExperiment,
  resolveControlledExperiment,
} from '../server/learningEngine.ts';
import {
  runFullSystemAudit,
  runSelfOptimizationCycle,
} from '../server/auditEngine.ts';

const execFileAsync = promisify(execFile);

test('V1.2 9-Factor Content Scoring Engine classifies priority tiers, detects duplicates, and applies CEO overrides', () => {
  const scored = computeNineFactorContentScore({
    views: 1_840_000,
    likes: 142_000,
    comments: 8_900,
    shares: 21_400,
    ageHours: 34,
    snapshots: [
      { capturedAt: '2026-12-14T18:00:00Z', views: 540_000, likes: 41_000, comments: 2_300, shares: 5_400 },
      { capturedAt: '2026-12-15T18:00:00Z', views: 1_180_000, likes: 92_000, comments: 5_800, shares: 13_200 },
      { capturedAt: '2026-12-16T06:00:00Z', views: 1_840_000, likes: 142_000, comments: 8_900, shares: 21_400 },
    ],
    vnYouthScore: 92,
    competitionScore: 20,
    localizationScore: 94,
    storytellingPotential: 91,
    productionComplexity: 24,
    contentQuality: 90,
  });

  assert.equal(scored.dataCompleteness, 'complete');
  assert.ok(scored.scoreBreakdown.totalScore >= 80 && scored.scoreBreakdown.totalScore <= 100);
  assert.equal(classifyProductionPriority(94).productionPriority, 'highest');
  assert.equal(classifyProductionPriority(85).productionPriority, 'high');
  assert.equal(classifyProductionPriority(75).productionPriority, 'normal');
  assert.equal(classifyProductionPriority(64).productionPriority, 'hold');

  const dupMatch = detectDuplicateTrendTopic(
    'Khi tổng tài giả làm shipper giao trà sữa và cái kết bất ngờ',
    '小伙子送奶茶迟到了三分钟',
    [
      {
        id: 'trend_existing_1',
        title: 'Khi tổng tài giả làm shipper giao trà sữa và cái kết bất ngờ',
        chineseTranscriptHint: '小伙子送奶茶迟到了三分钟',
      },
    ],
  );
  assert.equal(dupMatch, 'trend_existing_1');

  const state = nexusStorage.getState();
  const prevTrends = [...state.trends];
  state.trends.unshift({
    id: 'trend_v12_ceo_test',
    douyinId: 'dy_v12_ceo_test',
    title: 'CEO Override Test Trend',
    creator: 'Test Studio',
    category: 'Phim ngắn',
    durationSec: 45,
    views: 500_000,
    likes: 45_000,
    comments: 2_000,
    shares: 3_500,
    growthRatePct: 120,
    engagementRatePct: 11,
    ageHours: 18,
    vnYouthScore: 84,
    competitionScore: 30,
    localizationScore: 86,
    potentialScore: 82,
    productionPriority: 'high',
    priorityLabel: '80–89: High Priority',
    scoreBreakdown: scored.scoreBreakdown,
    discoveredAt: new Date().toISOString(),
    filterStatus: 'approved',
    filterReason: 'Approved for test',
    dataCompleteness: 'sample_dataset',
    sourceOrigin: 'Test',
    sourceUrl: '',
    snapshots: [],
    updatedAt: new Date().toISOString(),
  });

  const updated = adjustTrendPriorityByCeo('trend_v12_ceo_test', 10, 'Prioritize high-retention hook');
  assert.equal(updated.productionPriority, 'highest');
  assert.equal(updated.scoreBreakdown?.ceoAdjustedDelta, 10);

  state.trends = prevTrends;
  nexusStorage.save();
});

test('V1.2 Adaptive Voice Adapter applies ZH->VI pronunciation dictionary and detects clean vs clipped/silent WAV audio', async () => {
  const providers = listAvailableTTSProviders();
  assert.ok(providers.length >= 2);
  assert.ok(providers.every((p) => p.costTier === 'free' || p.costTier === 'open_source'));

  const dictText = applyPronunciationDictionary('Review video hot trên 抖音 và 小红书 của Tổng tài', [
    { id: 'd1', zhTerm: '抖音', viPronunciation: 'Đẩu Âm', notes: 'Platform' },
    { id: 'd2', zhTerm: '小红书', viPronunciation: 'Tiểu Hồng Thư', notes: 'Platform' },
  ]);
  assert.equal(dictText, 'Review video hot trên Đẩu Âm và Tiểu Hồng Thư của Tổng tài');

  const id = `v12_wav_${Date.now()}`;
  const cleanWav = path.join('/tmp', `clean_${id}.wav`);
  const clippedWav = path.join('/tmp', `clipped_${id}.wav`);
  const silentWav = path.join('/tmp', `silent_${id}.wav`);

  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-af', 'volume=0.5', '-ar', '48000', '-ac', '2', cleanWav]);
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-af', 'volume=12', '-ar', '48000', '-ac', '2', clippedWav]);
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-af', 'volume=0.0001', '-ar', '48000', '-ac', '2', silentWav]);

  const cleanHealth = await inspectGeneratedWavAudio(cleanWav);
  assert.equal(cleanHealth.valid, true, cleanHealth.issue);

  const clippedHealth = await inspectGeneratedWavAudio(clippedWav);
  assert.equal(clippedHealth.valid, false);
  assert.match(clippedHealth.issue || '', /clipping/i);

  const silentHealth = await inspectGeneratedWavAudio(silentWav);
  assert.equal(silentHealth.valid, false);
  assert.match(silentHealth.issue || '', /silent/i);

  for (const f of [cleanWav, clippedWav, silentWav]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

test('V1.2 Multi-Layer 5-Level Quality Control validates all 5 layers and routes failed stages accurately', async () => {
  const id = `v12_qa_${Date.now()}`;
  const rawBoard = await generateLicensedVisualStoryboard(id, 6, 'V1.2 Five Level QA');
  const silentVideo = await purgeOriginalAudioTrack(rawBoard, id);
  const longWav = path.join('/tmp', `v12_long_${id}.wav`);
  const shortWav = path.join('/tmp', `v12_short_${id}.wav`);

  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=7', '-af', 'volume=0.5', '-ar', '48000', '-ac', '2', longWav]);
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=6', '-af', 'volume=0.5', '-ar', '48000', '-ac', '2', shortWav]);

  const longSrt = writeSrtFile(`v12_long_${id}`, [
    { startSec: 0.4, endSec: 3.2, text: 'Kiểm định đa tầng cấp 1 đến cấp 5.' },
    { startSec: 3.5, endSec: 6.4, text: 'An toàn khung hình 16:9 chuẩn.' },
  ]);
  const shortSrt = writeSrtFile(`v12_short_${id}`, [
    { startSec: 0.3, endSec: 2.8, text: 'Shorts 9:16 kiểm định đa tầng.' },
    { startSec: 3.0, endSec: 5.5, text: 'Âm thanh sạch, không nhiễu.' },
  ]);

  const renders = await renderIndependentDualVideos({
    projectId: id,
    silentSourceVideoPath: silentVideo,
    longAudioWavPath: longWav,
    shortAudioWavPath: shortWav,
    longSrtPath: longSrt,
    shortSrtPath: shortSrt,
    voiceSpeed: 1.0,
  });

  const qaPass = await runQualityAssuranceAudit({
    longVideoPath: renders.longVideoPath,
    shortVideoPath: renders.shortVideoPath,
    originalAudioPurged: true,
    longSrtContent: fs.readFileSync(longSrt, 'utf-8'),
    shortSrtContent: fs.readFileSync(shortSrt, 'utf-8'),
    longScript: 'Kịch bản bản dài độc lập',
    shortScript: 'Kịch bản Shorts độc lập',
  });

  assert.equal(qaPass.passed, true, qaPass.issues.join(' | '));
  assert.equal(qaPass.levels?.length, 5);
  assert.ok(qaPass.levels?.every((l) => l.status === 'PASS'));

  const qaFailIdentical = await runQualityAssuranceAudit({
    longVideoPath: renders.longVideoPath,
    shortVideoPath: renders.shortVideoPath,
    originalAudioPurged: true,
    longSrtContent: fs.readFileSync(longSrt, 'utf-8'),
    shortSrtContent: fs.readFileSync(shortSrt, 'utf-8'),
    longScript: 'Same script',
    shortScript: 'Same script',
  });

  assert.equal(qaFailIdentical.passed, false);
  assert.equal(qaFailIdentical.routedDepartment, 'editorial');

  for (const f of [rawBoard, silentVideo, longWav, shortWav, longSrt, shortSrt, renders.longVideoPath, renders.shortVideoPath]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

test('V1.2 Performance Learning & Controlled Experiments enforce <=2 variables, honest analytics, winner promotion, and safe rollback', () => {
  const state = nexusStorage.getState();
  const prevVoice = state.settings.defaultVoiceProfile;
  const prevSpeed = state.settings.defaultVoiceSpeed;
  const prevExperiments = [...state.experiments];

  const learning = computePerformanceLearningSummary();
  assert.ok(learning.dataHonestyNote.length > 10);

  assert.throws(() => {
    createControlledExperiment({
      name: 'Invalid 3-var test',
      hypothesis: 'Too many changes',
      changedVariables: ['voiceProfile', 'voiceSpeed', 'hookStyle'],
      variantVoiceProfile: 'youthful',
      variantVoiceSpeed: 1.15,
      variantHookStyle: 'Twist',
      variantPacingStyle: 'Fast',
    });
  }, /maximum 2 variables/i);

  const exp = createControlledExperiment({
    name: 'Youthful Voice Speed Test',
    hypothesis: '1.12x youthful voice increases Shorts retention',
    changedVariables: ['voiceProfile', 'voiceSpeed'],
    variantVoiceProfile: 'youthful',
    variantVoiceSpeed: 1.12,
    variantHookStyle: 'Standard 5-15s setup',
    variantPacingStyle: 'Adaptive baseline',
  });
  assert.equal(exp.status, 'active');

  const promoted = resolveControlledExperiment(exp.id, 'promote_winner');
  assert.equal(promoted.status, 'winner_promoted');
  assert.equal(state.settings.defaultVoiceProfile, 'youthful');
  assert.equal(state.settings.defaultVoiceSpeed, 1.12);

  const rolledBack = resolveControlledExperiment(exp.id, 'rollback');
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(state.settings.defaultVoiceProfile, prevVoice);
  assert.equal(state.settings.defaultVoiceSpeed, prevSpeed);

  state.experiments = prevExperiments;
  nexusStorage.save();
});

test('V1.2 System Audit covers all 17 areas honestly and Self-Optimization Cycle logs recoverable actions', async () => {
  const state = nexusStorage.getState();
  const prevAudit = state.latestAudit;
  const prevCycles = [...state.optimizationCycles];

  const audit = await runFullSystemAudit();
  assert.equal(audit.items.length, 17);
  const ytArea = audit.items.find((i) => i.area.startsWith('14.'));
  assert.ok(ytArea);
  if (!state.schedules.some((s) => Boolean(s.youtubeVideoId))) {
    assert.equal(ytArea.status, 'BLOCKED');
  }

  const cycle = await runSelfOptimizationCycle();
  assert.equal(cycle.phase, 'OPTIMIZE');
  assert.equal(cycle.rollbackAvailable, true);
  assert.ok(['PASS', 'FAIL', 'BLOCKED', 'NOT TESTED'].includes(cycle.testResult));

  state.latestAudit = prevAudit;
  state.optimizationCycles = prevCycles;
  nexusStorage.save();
});
