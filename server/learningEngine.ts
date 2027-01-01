import type {
  ExperimentRecord,
  PerformanceLearningSummary,
  VoiceProfileId,
} from '../src/types/nexus.ts';
import { nexusStorage } from './storage.ts';

export function computePerformanceLearningSummary(): PerformanceLearningSummary {
  const state = nexusStorage.getState();
  const reports = state.reports;
  const live = reports.filter((r) => r.dataStatus === 'live_youtube');

  const avg = (nums: number[]): number | null =>
    nums.length > 0 ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1)) : null;

  const liveLong = live.filter((r) => r.format === 'long');
  const liveShort = live.filter((r) => r.format === 'short');

  const longAvgViews = avg(liveLong.map((r) => r.views || 0));
  const shortAvgViews = avg(liveShort.map((r) => r.views || 0));
  const longAvgRetentionPct = avg(
    liveLong.filter((r) => r.retentionPct !== null).map((r) => r.retentionPct || 0),
  );
  const shortAvgRetentionPct = avg(
    liveShort.filter((r) => r.retentionPct !== null).map((r) => r.retentionPct || 0),
  );

  // Correlate category performance using real synced reports joined with projects/trends
  const categoryStats = new Map<string, { viewsSum: number; count: number }>();
  for (const r of live) {
    const project = state.projects.find((p) => p.id === r.projectId);
    const trend = project ? state.trends.find((t) => t.id === project.trendId) : undefined;
    const cat = project?.detectedGenre || trend?.category || 'Chưa phân loại';
    const cur = categoryStats.get(cat) || { viewsSum: 0, count: 0 };
    cur.viewsSum += r.views || 0;
    cur.count += 1;
    categoryStats.set(cat, cur);
  }

  let topPerformingCategory: string | null = null;
  let bestCatAvg = -1;
  for (const [cat, st] of categoryStats.entries()) {
    const a = st.viewsSum / Math.max(1, st.count);
    if (a > bestCatAvg) {
      bestCatAvg = a;
      topPerformingCategory = cat;
    }
  }

  const winningHookPatterns: string[] = [];
  const dropOffInsights: string[] = [];

  if (live.length > 0) {
    const highRet = [...live]
      .filter((r) => r.retentionPct !== null)
      .sort((a, b) => (b.retentionPct || 0) - (a.retentionPct || 0));
    if (highRet[0]) {
      const p = state.projects.find((pr) => pr.id === highRet[0].projectId);
      if (p?.hookText) {
        winningHookPatterns.push(`Retention ${highRet[0].retentionPct}%: "${p.hookText.slice(0, 72)}"`);
      }
    }
    const lowRet = live.filter((r) => r.retentionPct !== null && (r.retentionPct || 0) < 35);
    if (lowRet.length > 0) {
      dropOffInsights.push(
        `${lowRet.length} video có retention < 35% — cần rút gọn phần mở đầu và tăng tốc nhịp dựng 5 giây đầu.`,
      );
    } else {
      dropOffInsights.push('Chưa phát hiện video nào tụt retention nghiêm trọng (< 35%) trong dữ liệu live.');
    }
  } else {
    dropOffInsights.push(
      reports.length > 0
        ? 'Đã xuất bản video nhưng YouTube Analytics chưa đồng bộ số liệu lượt xem & retention thực tế.'
        : 'Chưa có video nào được đồng bộ dữ liệu thực từ YouTube Analytics.',
    );
  }

  const approvedTrends = state.trends
    .filter((t) => t.filterStatus === 'approved')
    .sort((a, b) => b.potentialScore - a.potentialScore)
    .slice(0, 3);
  const recommendedTopics = approvedTrends.map(
    (t) => `${t.title} (${t.potentialScore} pts · ${t.category})`,
  );

  return {
    analyzedReportsCount: reports.length,
    liveDataReportsCount: live.length,
    topPerformingCategory,
    longAvgViews,
    shortAvgViews,
    longAvgRetentionPct,
    shortAvgRetentionPct,
    winningHookPatterns,
    recommendedTopics,
    dropOffInsights,
    dataHonestyNote:
      live.length === 0
        ? 'Chưa có số liệu thực từ YouTube Analytics (awaiting_youtube_data). Hệ thống tuyệt đối không giả lập views/CTR/retention.'
        : `Đang phân tích ${live.length}/${reports.length} báo cáo có dữ liệu thật từ YouTube Analytics.`,
    updatedAt: new Date().toISOString(),
  };
}

export function createControlledExperiment(input: {
  name: string;
  hypothesis: string;
  changedVariables: string[];
  variantVoiceProfile: VoiceProfileId;
  variantVoiceSpeed: number;
  variantHookStyle: string;
  variantPacingStyle: string;
  baselineProjectId?: string;
  variantProjectId?: string;
}): ExperimentRecord {
  const vars = input.changedVariables.map((v) => v.trim()).filter(Boolean);
  if (vars.length === 0 || vars.length > 2) {
    throw new Error('Controlled experiments must modify 1 or maximum 2 variables at a time.');
  }

  const state = nexusStorage.getState();
  const now = new Date().toISOString();
  const exp: ExperimentRecord = {
    id: `exp_${Date.now()}`,
    name: input.name.trim().slice(0, 120),
    hypothesis: input.hypothesis.trim().slice(0, 300),
    changedVariables: vars,
    baselineConfig: {
      voiceProfile: state.settings.defaultVoiceProfile,
      voiceSpeed: state.settings.defaultVoiceSpeed,
      hookStyle: 'Standard 5-15s setup',
      pacingStyle: 'Adaptive baseline',
    },
    variantConfig: {
      voiceProfile: input.variantVoiceProfile,
      voiceSpeed: Math.max(0.85, Math.min(1.35, Number(input.variantVoiceSpeed) || state.settings.defaultVoiceSpeed)),
      hookStyle: input.variantHookStyle.trim() || 'Fast 3s twist hook',
      pacingStyle: input.variantPacingStyle.trim() || 'High-tempo storytelling',
    },
    baselineProjectId: input.baselineProjectId,
    variantProjectId: input.variantProjectId,
    status: 'active',
    resultSummary: 'Active controlled experiment awaiting live YouTube comparison metrics.',
    createdAt: now,
    updatedAt: now,
  };

  state.experiments.unshift(exp);
  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'ai',
    code: 'EXPERIMENT_CREATED',
    agent: 'Analytics Department',
    message: `Started controlled experiment "${exp.name}" testing [${exp.changedVariables.join(', ')}].`,
  });
  return exp;
}

export function resolveControlledExperiment(
  experimentId: string,
  action: 'promote_winner' | 'rollback',
): ExperimentRecord {
  const state = nexusStorage.getState();
  const exp = state.experiments.find((e) => e.id === experimentId);
  if (!exp) {
    throw new Error('Experiment record not found.');
  }

  if (action === 'promote_winner') {
    state.settings.defaultVoiceProfile = exp.variantConfig.voiceProfile;
    state.settings.defaultVoiceSpeed = exp.variantConfig.voiceSpeed;
    exp.status = 'winner_promoted';
    exp.resultSummary = `Promoted winning variant (${exp.variantConfig.voiceProfile}, speed ${exp.variantConfig.voiceSpeed}x) to default settings.`;
  } else {
    state.settings.defaultVoiceProfile = exp.baselineConfig.voiceProfile;
    state.settings.defaultVoiceSpeed = exp.baselineConfig.voiceSpeed;
    exp.status = 'rolled_back';
    exp.resultSummary = `Safely rolled back to baseline (${exp.baselineConfig.voiceProfile}, speed ${exp.baselineConfig.voiceSpeed}x).`;
  }

  exp.updatedAt = new Date().toISOString();
  nexusStorage.save();
  nexusStorage.appendLog({
    level: action === 'promote_winner' ? 'success' : 'warn',
    code: action === 'promote_winner' ? 'EXPERIMENT_WINNER_PROMOTED' : 'EXPERIMENT_ROLLED_BACK',
    agent: 'Analytics Department',
    message: exp.resultSummary,
  });
  return exp;
}
