import fs from 'fs';
import path from 'path';
import type { ResourceManagerSnapshot } from '../src/types/nexus.ts';
import { AUDIO_DIR, DATA_ROOT, nexusStorage, RENDERS_DIR, SUBS_DIR, THUMBS_DIR, UPLOADS_DIR } from './storage.ts';

const STORAGE_SOFT_LIMIT_BYTES =
  Number(process.env.NEXUS_STORAGE_SOFT_LIMIT_MB || '2048') * 1024 * 1024;

function measureDirBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  } catch {
    return 0;
  }
  return total;
}

export function getTotalNexusStorageBytes(): number {
  return (
    measureDirBytes(UPLOADS_DIR) +
    measureDirBytes(AUDIO_DIR) +
    measureDirBytes(RENDERS_DIR) +
    measureDirBytes(THUMBS_DIR) +
    measureDirBytes(SUBS_DIR) +
    (fs.existsSync(path.join(DATA_ROOT, 'state.json'))
      ? fs.statSync(path.join(DATA_ROOT, 'state.json')).size
      : 0)
  );
}

export function getResourceManagerSnapshot(): ResourceManagerSnapshot {
  const state = nexusStorage.getState();
  const storageUsedBytes = getTotalNexusStorageBytes();
  const activeWorkers = state.jobs.filter((j) => j.status === 'running').length;
  const pausedNonEssentialJobs = state.jobs.filter((j) => j.status === 'paused_quota').length;

  const avgProcessingTimeMs =
    state.quota.processedJobsCount > 0
      ? Math.round(state.quota.totalProcessingTimeMs / state.quota.processedJobsCount)
      : 0;

  const warnings: string[] = [];
  let overallStatus: ResourceManagerSnapshot['overallStatus'] = 'healthy';

  const geminiPct = state.quota.geminiCallsToday / Math.max(1, state.quota.geminiDailyFreeLimit);
  const ttsPct = state.quota.ttsCharactersToday / Math.max(1, state.quota.ttsDailyFreeLimit);
  const ytPct = state.quota.youtubeUsedUnits / Math.max(1, state.quota.youtubeDailyLimit);
  const storagePct = storageUsedBytes / Math.max(1, STORAGE_SOFT_LIMIT_BYTES);

  if (geminiPct >= 1 || ttsPct >= 1 || ytPct >= 1 || storagePct >= 1) {
    overallStatus = 'exhausted';
  } else if (geminiPct >= 0.8 || ttsPct >= 0.8 || ytPct >= 0.8 || storagePct >= 0.8) {
    overallStatus = 'approaching_limit';
  }

  if (geminiPct >= 0.8) {
    warnings.push(
      `Gemini free-tier daily calls at ${Math.round(geminiPct * 100)}% (${state.quota.geminiCallsToday}/${state.quota.geminiDailyFreeLimit}).`,
    );
  }
  if (ttsPct >= 0.8) {
    warnings.push(
      `TTS free-tier character quota at ${Math.round(ttsPct * 100)}% (${state.quota.ttsCharactersToday}/${state.quota.ttsDailyFreeLimit}).`,
    );
  }
  if (ytPct >= 0.8) {
    warnings.push(
      `YouTube Data API daily quota at ${Math.round(ytPct * 100)}% (${state.quota.youtubeUsedUnits}/${state.quota.youtubeDailyLimit}).`,
    );
  }
  if (storagePct >= 0.8) {
    warnings.push(
      `Local media storage at ${Math.round(storagePct * 100)}% (${(storageUsedBytes / (1024 * 1024)).toFixed(1)} MB).`,
    );
  }

  return {
    costPolicy: 'free_services_first',
    budgetVnd: 0,
    geminiCallsToday: state.quota.geminiCallsToday,
    geminiDailyFreeLimit: state.quota.geminiDailyFreeLimit,
    ttsCharsToday: state.quota.ttsCharactersToday,
    ttsDailyFreeLimit: state.quota.ttsDailyFreeLimit,
    youtubeUsedUnits: state.quota.youtubeUsedUnits,
    youtubeDailyLimit: state.quota.youtubeDailyLimit,
    storageUsedBytes,
    storageSoftLimitBytes: STORAGE_SOFT_LIMIT_BYTES,
    activeWorkers,
    avgProcessingTimeMs,
    cacheHitsToday: state.quota.cacheHitsToday || 0,
    overallStatus,
    pausedNonEssentialJobs,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

export function canConsumeFreeServiceQuota(kind: 'gemini' | 'tts' | 'youtube', amount = 1): {
  allowed: boolean;
  reason?: string;
} {
  const state = nexusStorage.getState();
  if (kind === 'gemini') {
    if (state.quota.geminiCallsToday + amount > state.quota.geminiDailyFreeLimit) {
      return {
        allowed: false,
        reason: `Zero-Cost Gate: Gemini daily free-tier call limit (${state.quota.geminiDailyFreeLimit}) reached. Paid upgrades disabled.`,
      };
    }
  }
  if (kind === 'tts') {
    if (state.quota.ttsCharactersToday + amount > state.quota.ttsDailyFreeLimit) {
      return {
        allowed: false,
        reason: `Zero-Cost Gate: Daily free TTS character quota (${state.quota.ttsDailyFreeLimit}) reached. Job paused until quota resets.`,
      };
    }
  }
  if (kind === 'youtube') {
    if (state.quota.youtubeUsedUnits + amount > state.quota.youtubeDailyLimit) {
      return {
        allowed: false,
        reason: `Zero-Cost Gate: YouTube daily API quota (${state.quota.youtubeDailyLimit} units) reached.`,
      };
    }
  }
  return { allowed: true };
}

export function pauseNonEssentialJobsOnExhaustion(reason: string): number {
  const state = nexusStorage.getState();
  let paused = 0;
  const affectedProjects = new Set<string>();
  for (const job of state.jobs) {
    if (job.status === 'queued' || job.status === 'retrying') {
      job.status = 'paused_quota';
      job.errorCategory = 'quota_error';
      job.errorDescription = reason;
      job.updatedAt = new Date().toISOString();
      affectedProjects.add(job.projectId);
      paused++;
    }
  }
  for (const project of state.projects) {
    if (
      (affectedProjects.has(project.id) && (project.status === 'queued' || project.status === 'needs_intervention')) ||
      project.status === 'queued'
    ) {
      project.status = 'paused_quota';
      project.updatedAt = new Date().toISOString();
    }
  }
  if (paused > 0 || affectedProjects.size > 0) {
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'warn',
      code: 'RESOURCE_MANAGER_PAUSE',
      agent: 'Resource Manager',
      message: `Paused ${paused} non-essential job(s): ${reason}`,
    });
  }
  return paused;
}

function requeueProjectsForJobs(projectIds: Set<string>): void {
  if (projectIds.size === 0) return;
  const state = nexusStorage.getState();
  const now = new Date().toISOString();
  for (const project of state.projects) {
    if (!projectIds.has(project.id)) continue;
    if (project.status !== 'paused_quota' && project.status !== 'needs_intervention') continue;
    const hasHardFailure = state.jobs.some(
      (j) =>
        j.projectId === project.id &&
        (j.status === 'dead_letter' || j.status === 'failed' || j.isDeadLetter),
    );
    if (!hasHardFailure) {
      project.status = 'queued';
      project.updatedAt = now;
    }
  }
}

export function resumeDueRetryingJobs(): number {
  const state = nexusStorage.getState();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let resumed = 0;
  const affectedProjects = new Set<string>();

  for (const job of state.jobs) {
    if (
      job.status === 'retrying' &&
      job.retryCount < job.maxRetries &&
      (!job.nextRetryAt || Date.parse(job.nextRetryAt) <= nowMs)
    ) {
      const parentProject = state.projects.find((p) => p.id === job.projectId);
      if (parentProject && (parentProject.status === 'ready_to_publish' || parentProject.status === 'published')) {
        job.status = 'completed';
        job.progress = 100;
        job.nextRetryAt = undefined;
        job.errorCode = undefined;
        job.errorDescription = undefined;
        job.errorCategory = undefined;
        job.outputSummary = 'Superseded by completed project state.';
        job.updatedAt = nowIso;
        continue;
      }
      job.status = 'queued';
      job.nextRetryAt = undefined;
      job.updatedAt = nowIso;
      affectedProjects.add(job.projectId);
      resumed++;
    }
  }

  if (resumed > 0) {
    requeueProjectsForJobs(affectedProjects);
    state.quota.autoHealedCount += resumed;
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'info',
      code: 'RETRY_BACKOFF_RESUMED',
      agent: 'Executive CEO Agent',
      message: `Re-queued ${resumed} retrying job(s) after backoff for automatic checkpoint resume.`,
    });
  }
  return resumed;
}

export function resumePausedJobsIfQuotaRecovered(): number {
  const snap = getResourceManagerSnapshot();
  if (snap.overallStatus === 'exhausted') return 0;

  const state = nexusStorage.getState();
  let resumed = 0;
  const affectedProjects = new Set<string>();
  for (const job of state.jobs) {
    if (job.status === 'paused_quota') {
      job.status = 'queued';
      job.errorDescription = undefined;
      job.updatedAt = new Date().toISOString();
      affectedProjects.add(job.projectId);
      resumed++;
    }
  }
  if (resumed > 0) {
    requeueProjectsForJobs(affectedProjects);
    nexusStorage.save();
    nexusStorage.appendLog({
      level: 'success',
      code: 'RESOURCE_MANAGER_RESUME',
      agent: 'Resource Manager',
      message: `Quota available again — automatically resumed ${resumed} paused job(s).`,
    });
  }
  return resumed;
}
