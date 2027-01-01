export type NavPageId =
  | 'command-center'
  | 'douyin-radar'
  | 'video-discovery'
  | 'content-intelligence'
  | 'ai-workforce'
  | 'editorial-studio'
  | 'translation-studio'
  | 'voice-studio'
  | 'video-production'
  | 'quality-assurance'
  | 'youtube-publishing'
  | 'publishing-calendar'
  | 'analytics-reports'
  | 'asset-library'
  | 'system-logs'
  | 'api-integrations'
  | 'settings'
  | 'billing-resources';

export interface NavItemConfig {
  id: NavPageId;
  label: string;
  section: 'Executive' | 'Intelligence' | 'Production' | 'Distribution' | 'Operations';
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'command-center', label: 'Trung tâm Điều hành', section: 'Executive' },
  { id: 'ai-workforce', label: 'Nhân sự AI', section: 'Executive' },
  { id: 'douyin-radar', label: 'Radar Xu hướng Douyin', section: 'Intelligence' },
  { id: 'video-discovery', label: 'Khám phá & Nạp Video', section: 'Intelligence' },
  { id: 'content-intelligence', label: 'Phân tích Nội dung AI', section: 'Intelligence' },
  { id: 'editorial-studio', label: 'Phòng Biên tập', section: 'Production' },
  { id: 'translation-studio', label: 'Phòng Dịch thuật', section: 'Production' },
  { id: 'voice-studio', label: 'Phòng Giọng đọc AI', section: 'Production' },
  { id: 'video-production', label: 'Xưởng Dựng Video', section: 'Production' },
  { id: 'quality-assurance', label: 'Kiểm định Chất lượng QA', section: 'Production' },
  { id: 'youtube-publishing', label: 'Xuất bản YouTube', section: 'Distribution' },
  { id: 'publishing-calendar', label: 'Lịch Xuất bản', section: 'Distribution' },
  { id: 'analytics-reports', label: 'Thống kê & Báo cáo', section: 'Distribution' },
  { id: 'asset-library', label: 'Kho Lưu trữ', section: 'Operations' },
  { id: 'system-logs', label: 'Nhật ký Hệ thống', section: 'Operations' },
  { id: 'api-integrations', label: 'Kết nối API', section: 'Operations' },
  { id: 'settings', label: 'Cài đặt Hệ thống', section: 'Operations' },
  { id: 'billing-resources', label: 'Tài nguyên & Hạn mức', section: 'Operations' },
];

export type VoiceProfileId =
  | 'male_narrative'
  | 'female_narrative'
  | 'storytelling'
  | 'cinematic'
  | 'youthful'
  | 'comedic'
  | 'emotional';

export interface VoiceProfileOption {
  id: VoiceProfileId;
  label: string;
  geminiVoice: 'Charon' | 'Kore' | 'Puck' | 'Fenrir' | 'Zephyr';
  styleDirective: string;
  description: string;
}

export const VOICE_PROFILES: VoiceProfileOption[] = [
  {
    id: 'male_narrative',
    label: 'Giọng nam chuẩn',
    geminiVoice: 'Charon',
    styleDirective: 'Native Vietnamese male narrator, warm baritone resonance, crisp Vietnamese tonal diacritics, calm confident phrasing, natural breathing pauses, zero robotic cadence',
    description: 'Phù hợp phim ngắn hành động, trinh thám và giải thích tình tiết.',
  },
  {
    id: 'female_narrative',
    label: 'Giọng nữ chuẩn',
    geminiVoice: 'Kore',
    styleDirective: 'Native Vietnamese female narrator, warm expressive tone, crystal-clear Vietnamese pronunciation and accents, gentle natural rhythm with human breath pauses',
    description: 'Phù hợp phim tình cảm, đời sống giới trẻ và kể chuyện cảm xúc.',
  },
  {
    id: 'storytelling',
    label: 'Giọng kể chuyện',
    geminiVoice: 'Charon',
    styleDirective: 'Master Vietnamese storyteller, engaging conversational warmth, natural melodic inflection, accurate Vietnamese tones, subtle dramatic pauses before plot twists',
    description: 'Tối ưu giữ chân người xem qua từng nút thắt câu chuyện.',
  },
  {
    id: 'cinematic',
    label: 'Giọng điện ảnh',
    geminiVoice: 'Fenrir',
    styleDirective: 'Deep cinematic Vietnamese trailer narrator, authoritative chest resonance, crisp articulation, poised dramatic pacing, expressive emotional weight',
    description: 'Dành cho phim ngắn kịch tính, cao trào và twist bất ngờ.',
  },
  {
    id: 'youthful',
    label: 'Giọng trẻ trung',
    geminiVoice: 'Puck',
    styleDirective: 'Modern lively Vietnamese Gen-Z creator voice, bright natural smile in the tone, upbeat crisp phrasing, accurate Vietnamese diacritics, effortless rhythm',
    description: 'Tối ưu nhịp độ nhanh cho YouTube Shorts và xu hướng viral.',
  },
  {
    id: 'comedic',
    label: 'Giọng hài hước',
    geminiVoice: 'Puck',
    styleDirective: 'Witty expressive Vietnamese comedic voiceover, playful timing, lively vocal reaction, natural colloquial cadence, crisp Vietnamese pronunciation',
    description: 'Phù hợp tình huống hài hước, pha trò và phản ứng bất ngờ.',
  },
  {
    id: 'emotional',
    label: 'Giọng cảm xúc',
    geminiVoice: 'Zephyr',
    styleDirective: 'Empathetic heartfelt Vietnamese narrator, soft warm timbre, tender natural pacing, delicate pauses for emotional resonance, authentic Vietnamese accents',
    description: 'Phù hợp câu chuyện nhân văn, gia đình và tình cảm sâu lắng.',
  },
];

export const PIPELINE_STAGES = [
  'TREND_DISCOVERY',
  'CONTENT_FILTERING',
  'SOURCE_RIGHTS_CHECK',
  'VIDEO_INGESTION',
  'CONTENT_ANALYSIS',
  'VIETNAMESE_SCRIPT',
  'VOICE_GENERATION',
  'LONG_VIDEO_PRODUCTION',
  'SHORT_VIDEO_PRODUCTION',
  'QUALITY_ASSURANCE',
  'COMPLIANCE_CHECK',
  'YOUTUBE_SCHEDULING',
  'PUBLISHING',
  'ANALYTICS',
  'PERFORMANCE_OPTIMIZATION',
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export type DepartmentId =
  | 'executive'
  | 'research'
  | 'editorial'
  | 'translation_voice'
  | 'production'
  | 'qa'
  | 'compliance'
  | 'publishing'
  | 'analytics';

export interface DepartmentStatus {
  id: DepartmentId;
  name: string;
  agentTitle: string;
  status: 'active' | 'idle' | 'warning' | 'error';
  activeJobs: number;
  completedJobs: number;
  failedJobs?: number;
  avgDurationMs?: number;
  errorRatePct?: number;
  responsibilities?: string;
  inputs?: string;
  outputs?: string;
  handoffCondition?: string;
  lastError?: string;
  currentTask: string;
  targetPage: NavPageId;
}

export interface DouyinSnapshot {
  capturedAt: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
}

export type ProductionPriorityTier = 'highest' | 'high' | 'normal' | 'hold';

export interface ContentScoreBreakdown {
  trendStrength: number;
  growthVelocity: number;
  audienceInterest: number;
  storytellingPotential: number;
  localizationPotential: number;
  retentionPotential: number;
  competitionLevel: number;
  productionComplexity: number;
  contentQuality: number;
  totalScore: number;
  ceoAdjustedDelta?: number;
  ceoNote?: string;
}

export interface DouyinTrendItem {
  id: string;
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  durationSec: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  growthRatePct: number;
  engagementRatePct: number;
  ageHours: number;
  vnYouthScore: number;
  competitionScore: number;
  localizationScore: number;
  potentialScore: number;
  productionPriority?: ProductionPriorityTier;
  priorityLabel?: string;
  scoreBreakdown?: ContentScoreBreakdown;
  duplicateOfTrendId?: string;
  discoveredAt?: string;
  filterStatus: 'approved' | 'rejected' | 'pending';
  filterReason: string;
  dataCompleteness: 'complete' | 'partial_history' | 'sample_dataset';
  sourceOrigin: string;
  sourceUrl: string;
  videoDownloadUrl?: string;
  localVideoUrl?: string;
  sourceAcquisitionStatus?: 'downloaded' | 'uploaded_local' | 'pending_download' | 'blocked_access' | 'error';
  acquisitionError?: string;
  sourceFileSizeBytes?: number;
  sourceFileName?: string;
  fetchedAt?: string;
  storageRelativePath?: string;
  snapshots: DouyinSnapshot[];
  chineseTranscriptHint?: string;
  contentVerification?: ContentVerificationReport;
  seriesKey?: string;
  seriesTitle?: string;
  episodeNumber?: number;
  contentGroup?: string;
  updatedAt: string;
}

export interface ContentVerificationReport {
  verified: boolean;
  matchesChannelTopic: boolean;
  hasStoryAndDialogue: boolean;
  isAdvertisementOrIrrelevant: boolean;
  detectedTopic: string;
  dialogueClarity: 'high' | 'medium' | 'low' | 'none';
  reason: string;
  method: 'multimodal_video_audio' | 'multimodal_audio_only' | 'fallback_blocked';
  checkedAt: string;
}

export interface SeriesWatchItem {
  id: string;
  seriesKey: string;
  seriesTitle: string;
  creator: string;
  category: string;
  lastEpisodeNumber: number;
  nextEpisodeNumber: number;
  lastDouyinId: string;
  lastTrendId?: string;
  lastSourceUrl?: string;
  updatedAt: string;
}

export interface RightsRecordItem {
  id: string;
  sourceTitle: string;
  sourceUrl: string;
  providerName: string;
  licenseType: 'explicit_license' | 'creative_commons' | 'original_partner' | 'unverified';
  licenseProofRef: string;
  audioClearance: 'purge_required_verified' | 'cleared' | 'blocked';
  policyRisk: 'low' | 'medium' | 'high';
  status: 'approved' | 'pending' | 'revoked';
  notes: string;
  verifiedAt: string;
}

export type ErrorCategory =
  | 'temporary_error'
  | 'configuration_error'
  | 'authentication_error'
  | 'quota_error'
  | 'resource_exhaustion'
  | 'permanent_integration_error'
  | 'media_processing_error';

export type AdaptiveMode = 'adaptive_ai' | 'manual_override';

export interface QualityTestRecord {
  level: 1 | 2 | 3 | 4 | 5;
  levelName: string;
  testName: string;
  target: 'long' | 'short' | 'both';
  actualResult: string;
  status: 'PASS' | 'FAIL';
  errorDetails?: string;
  repairAction?: string;
  retestResult?: string;
}

export interface QACheckResult {
  passed: boolean;
  checkedAt: string;
  levels?: QualityTestRecord[];
  longProbe?: {
    hasVideo: boolean;
    width: number;
    height: number;
    aspectRatio?: string;
    codecName?: string;
    fps?: number;
    durationSec: number;
    audioDurationSec?: number;
    syncDriftSec?: number;
    audioStreams: number;
    sampleRate: number;
    meanVolumeDb: number;
    maxVolumeDb?: number;
    fileSizeBytes?: number;
    blackFrameSegments?: number;
    missingFramesDetected?: boolean;
    subtitlesSynced?: boolean;
    safeAreaValid?: boolean;
    visualDialogueAligned?: boolean;
    encodingErrors?: string[];
    originalAudioPurged: boolean;
  };
  shortProbe?: {
    hasVideo: boolean;
    width: number;
    height: number;
    aspectRatio?: string;
    codecName?: string;
    fps?: number;
    durationSec: number;
    audioDurationSec?: number;
    syncDriftSec?: number;
    audioStreams: number;
    sampleRate: number;
    meanVolumeDb: number;
    maxVolumeDb?: number;
    fileSizeBytes?: number;
    blackFrameSegments?: number;
    missingFramesDetected?: boolean;
    subtitlesSynced?: boolean;
    safeAreaValid?: boolean;
    visualDialogueAligned?: boolean;
    encodingErrors?: string[];
    originalAudioPurged: boolean;
  };
  issues: string[];
  routedDepartment?: DepartmentId;
}

export interface DialogueCue {
  startSec: number;
  endSec: number;
  speaker: string;
  gender: 'male' | 'female' | 'narrator';
  text: string;
}

export interface TranslationAuditResult {
  verified: boolean;
  accuracyScore: number;
  removedFabrications: string[];
  correctedLines: string[];
  inaudibleCount: number;
  noSpeechVerified?: boolean;
  notes: string;
  checkedAt: string;
}

export interface AudioSeparationReport {
  method: 'demucs_ml' | 'stereo_mid_side_spectral' | 'mono_band_ducking' | 'no_audio_source';
  sourceChannels: number;
  backgroundPreserved: boolean;
  originalMeanDb: number;
  backgroundMeanDb: number;
  vocalAttenuationDb: number;
  backgroundBedPath: string;
  isolatedVocalPath: string;
  backgroundBedUrl: string;
  notes: string;
  processedAt: string;
}

export interface ProductionProjectItem {
  id: string;
  ownerId: string;
  trendId: string;
  rightId: string;
  title: string;
  vnTitle: string;
  sourceVideoPath?: string;
  sourceTranscriptZh: string;
  vnLongScript: string;
  vnShortScript: string;
  hookText: string;
  longSubtitles: string;
  shortSubtitles: string;
  longDialogueCues?: DialogueCue[];
  shortDialogueCues?: DialogueCue[];
  translationAudit?: TranslationAuditResult;
  noSpeechVerified?: boolean;
  audioSeparation?: AudioSeparationReport;
  voiceProfile: VoiceProfileId;
  voiceSpeed: number;
  longDurationMode?: AdaptiveMode;
  voiceSelectionMode?: AdaptiveMode;
  detectedGenre?: string;
  contentGroup?: string;
  seriesKey?: string;
  episodeNumber?: number;
  adaptivePlanReason?: string;
  completedStages?: PipelineStage[];
  longAudioUrl?: string;
  shortAudioUrl?: string;
  longVideoUrl?: string;
  shortVideoUrl?: string;
  outputLongPath?: string;
  outputShortPath?: string;
  outputLongUrl?: string;
  outputShortUrl?: string;
  outputLongDownloadUrl?: string;
  outputShortDownloadUrl?: string;
  outputVerifiedPlayable?: boolean;
  longThumbUrl?: string;
  shortThumbUrl?: string;
  longDurationSec: number;
  shortDurationSec: number;
  status:
    | 'queued'
    | 'analyzing'
    | 'scripting'
    | 'voicing'
    | 'rendering'
    | 'qa_review'
    | 'compliance_check'
    | 'ready_to_publish'
    | 'scheduled'
    | 'published'
    | 'paused_quota'
    | 'needs_intervention';
  qaResult?: QACheckResult;
  originalAudioPurged: boolean;
  estimatedCostUsd: number;
  longMetadata?: {
    title: string;
    description: string;
    hashtags: string[];
  };
  shortMetadata?: {
    title: string;
    description: string;
    hashtags: string[];
  };
  youtubeLongId?: string;
  youtubeShortId?: string;
  youtubeLongUrl?: string;
  youtubeShortUrl?: string;
  scenePlan?: SceneEditingPlan;
  experimentId?: string;
  ttsProviderUsed?: string;
  douyinId?: string;
  sourceUrl?: string;
  sourceFetchedAt?: string;
  acquisitionMethod?: string;
  stageTimestamps?: Record<string, { startedAt?: string; completedAt?: string; detail?: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface SceneSegmentPlan {
  index: number;
  startSec: number;
  endSec: number;
  eventSummary: string;
  narrativeRole: 'hook' | 'setup' | 'turning_point' | 'climax' | 'resolution';
  transitionStyle: string;
  visualContinuityNote: string;
  keepInLong: boolean;
  keepInShort: boolean;
}

export interface SceneEditingPlan {
  pacingProfile: string;
  storyCompletenessNote: string;
  removedRedundantSegments: string[];
  continuityWarnings: string[];
  scenes: SceneSegmentPlan[];
}

export interface VoiceDictionaryEntry {
  id: string;
  zhTerm: string;
  viPronunciation: string;
  notes: string;
}

export interface ExperimentRecord {
  id: string;
  name: string;
  hypothesis: string;
  changedVariables: string[];
  baselineConfig: {
    voiceProfile: VoiceProfileId;
    voiceSpeed: number;
    hookStyle: string;
    pacingStyle: string;
  };
  variantConfig: {
    voiceProfile: VoiceProfileId;
    voiceSpeed: number;
    hookStyle: string;
    pacingStyle: string;
  };
  baselineProjectId?: string;
  variantProjectId?: string;
  status: 'active' | 'winner_promoted' | 'rolled_back' | 'concluded';
  resultSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface PerformanceLearningSummary {
  analyzedReportsCount: number;
  liveDataReportsCount: number;
  topPerformingCategory: string | null;
  longAvgViews: number | null;
  shortAvgViews: number | null;
  longAvgRetentionPct: number | null;
  shortAvgRetentionPct: number | null;
  winningHookPatterns: string[];
  recommendedTopics: string[];
  dropOffInsights: string[];
  dataHonestyNote: string;
  updatedAt: string;
}

export interface SystemAuditItem {
  area: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT TESTED';
  rootCause?: string;
  affectedModule?: string;
  proposedCorrection?: string;
  repairResult?: string;
  retestResult?: string;
  detail: string;
  checkedAt: string;
}

export interface SystemAuditReport {
  id: string;
  runAt: string;
  summary: {
    pass: number;
    fail: number;
    blocked: number;
    notTested: number;
  };
  items: SystemAuditItem[];
}

export interface OptimizationCycleRecord {
  id: string;
  startedAt: string;
  completedAt: string;
  phase: 'MONITOR' | 'DETECT' | 'ANALYZE' | 'PRIORITIZE' | 'REPAIR' | 'TEST' | 'VERIFY' | 'RECORD' | 'OPTIMIZE';
  detectedWeakness: string;
  responsibleDepartment: DepartmentId;
  rootCause: string;
  correctiveAction: string;
  testResult: 'PASS' | 'FAIL' | 'BLOCKED';
  effective: boolean;
  rollbackAvailable: boolean;
}

export interface PipelineJobItem {
  id: string;
  projectId: string;
  stage: PipelineStage;
  agentName: string;
  department: DepartmentId;
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'retrying'
    | 'paused_quota'
    | 'dead_letter'
    | 'failed'
    | 'needs_intervention';
  progress?: number;
  checkpointStage?: PipelineStage;
  isDeadLetter?: boolean;
  errorCategory?: ErrorCategory;
  retryCount: number;
  maxRetries: number;
  nextRetryAt?: string;
  errorCode?: string;
  errorDescription?: string;
  resourceUsage?: {
    durationMs: number;
    geminiCalls: number;
    ttsChars: number;
    diskBytes: number;
  };
  inputSummary: string;
  outputSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishScheduleItem {
  id: string;
  projectId: string;
  format: 'long' | 'short';
  title: string;
  description: string;
  hashtags: string;
  playlistId: string;
  scheduledAtIso: string;
  timezone: string;
  status: 'queued' | 'uploading' | 'scheduled' | 'published' | 'quota_paused' | 'failed';
  youtubeVideoId?: string;
  youtubeUrl?: string;
  resumableUploadUri?: string;
  processingStatus?: string;
  lastError?: string;
  uploadAttempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface PerformanceReportItem {
  id: string;
  projectId: string;
  title: string;
  douyinSource: string;
  producedAt: string;
  publishedAt: string;
  youtubeVideoId: string;
  youtubeUrl: string;
  durationSec: number;
  format: 'long' | 'short';
  voiceProfile: string;
  processingStatus: string;
  dataStatus: 'live_youtube' | 'awaiting_youtube_data';
  views: number | null;
  impressions?: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  ctrPct: number | null;
  avgViewDurationSec: number | null;
  retentionPct: number | null;
  subscribersGained: number | null;
  trafficSources?: string[];
  estimatedCostUsd: number;
  performanceVerdict: string;
  nextContentRecommendation: string;
  createdAt: string;
  updatedAt: string;
}

export interface TerminalLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error' | 'ai';
  code: string;
  message: string;
  agent: string;
  jobId?: string;
  details?: string;
}

export interface AssetItem {
  id: string;
  name: string;
  type: 'source_video' | 'long_render' | 'short_render' | 'audio_vi' | 'thumbnail';
  url: string;
  sizeBytes: number;
  durationSec?: number;
  projectId?: string;
  contentGroup?: string;
  createdAt: string;
}

export interface SelfHealingCheck {
  component: string;
  status: 'healthy' | 'degraded' | 'error';
  errorCategory?: ErrorCategory;
  latencyMs: number;
  detail: string;
  autoRemediation?: string;
  checkedAt: string;
}

export interface ResourceManagerSnapshot {
  costPolicy: 'free_services_first';
  budgetVnd: number;
  geminiCallsToday: number;
  geminiDailyFreeLimit: number;
  ttsCharsToday: number;
  ttsDailyFreeLimit: number;
  youtubeUsedUnits: number;
  youtubeDailyLimit: number;
  storageUsedBytes: number;
  storageSoftLimitBytes: number;
  activeWorkers: number;
  avgProcessingTimeMs: number;
  cacheHitsToday?: number;
  overallStatus: 'healthy' | 'approaching_limit' | 'exhausted';
  pausedNonEssentialJobs: number;
  warnings: string[];
  checkedAt: string;
}

export interface DailyExecutiveReport {
  reportDate: string;
  totalResearchedVideos: number;
  rejectedVideos: number;
  eligibleVideos: number;
  producedProjects: number;
  qaPassedProjects: number;
  publishedVideos: number;
  failedOrDeadLetterJobs: number;
  avgProcessingTimeMs: number;
  autoHealedCount: number;
  bottleneckDepartment?: string | null;
  pendingIssues: string[];
  longPerformanceSummary: {
    count: number;
    totalViews: number | null;
    avgRetentionPct: number | null;
  };
  shortPerformanceSummary: {
    count: number;
    totalViews: number | null;
    avgRetentionPct: number | null;
  };
  resourceSummary: ResourceManagerSnapshot;
}

export interface WorkspaceSettingsData {
  autoPipelineEnabled: boolean;
  continuousProductionEnabled?: boolean;
  dailyLongCount: number;
  dailyShortCount: number;
  dailyTopPublishCount?: number;
  longPublishHour: number;
  shortPublishHour: number;
  timezone: string;
  monthlyBudgetUsd: number;
  costPolicy?: 'free_services_first';
  longDurationMode?: AdaptiveMode;
  voiceSelectionMode?: AdaptiveMode;
  defaultVoiceProfile: VoiceProfileId;
  defaultVoiceSpeed: number;
  douyinMode: 'official_partner_api' | 'manual_licensed_ingest';
  requirePublishApproval?: boolean;
  lockOriginalVoice?: boolean;
}

export interface DailyTopVideoCandidate {
  rank: number;
  projectId: string;
  title: string;
  douyinId?: string;
  sourceUrl?: string;
  createdAt: string;
  durationSec: number;
  qualityScore: number;
  qaPassRatio: number;
  translationAccuracyScore: number;
  meanVolumeDb: number | null;
  backgroundPreserved: boolean;
  potentialScore: number;
  selectedForTop: boolean;
  publishedToYouTube: boolean;
  youtubeUrl?: string;
  reasons: string[];
}

export interface DailyTopSelectionSummary {
  dateLocal: string;
  timezone: string;
  currentLocalTime: string;
  currentLocalHour: number;
  publishHour: number;
  pastPublishWindow: boolean;
  topLimit: number;
  totalProducedToday: number;
  qualifiedCount: number;
  selectedIds: string[];
  publishedIds: string[];
  hasYouTubeSessionToken: boolean;
  candidates: DailyTopVideoCandidate[];
}

export interface YouTubeChannelSummary {
  id: string;
  title: string;
  customUrl?: string;
  thumbnailUrl?: string;
  subscriberCount: string;
  videoCount: string;
  viewCount: string;
  playlists: Array<{ id: string; title: string; itemCount: number }>;
}

export interface SystemSnapshotResponse {
  departments: DepartmentStatus[];
  trends: DouyinTrendItem[];
  trendCategoryHistory?: Array<{ date: string; category: string; avgScore: number; count: number }>;
  rights: RightsRecordItem[];
  projects: ProductionProjectItem[];
  jobs: PipelineJobItem[];
  schedules: PublishScheduleItem[];
  reports: PerformanceReportItem[];
  logs: TerminalLogEntry[];
  assets: AssetItem[];
  settings: WorkspaceSettingsData;
  health: SelfHealingCheck[];
  quota: {
    youtubeUsedUnits: number;
    youtubeDailyLimit: number;
    geminiCallsToday: number;
    ttsCharactersToday: number;
    estimatedMonthlySpendUsd: number;
  };
  resourceManager: ResourceManagerSnapshot;
  dailyExecutiveReport: DailyExecutiveReport;
  voiceDictionary?: VoiceDictionaryEntry[];
  ttsProviders?: Array<{ id: string; name: string; available: boolean; costTier: 'free' | 'open_source' }>;
  experiments?: ExperimentRecord[];
  performanceLearning?: PerformanceLearningSummary;
  latestAudit?: SystemAuditReport | null;
  lastViralAudit?: ViralWinnerAuditResult | null;
  autopilotRecommendation?: AutopilotRecommendation | null;
  optimizationCycles?: OptimizationCycleRecord[];
  liveExecution?: LiveExecutionState;
  assistantSupervisor?: AssistantSupervisorState;
  seriesWatchlist?: SeriesWatchItem[];
  contentGroups?: Array<{ group: string; slug: string; projectCount: number; fileCount: number }>;
  storageInfo?: {
    bqiRootPath: string;
    environmentMode: 'cloud_server' | 'localhost';
    totalFiles: number;
    totalBytes: number;
  };
  douyinAdapter: {
    configured: boolean;
    mode: string;
    note: string;
  };
}

export interface ViralWinnerAuditCandidate {
  trendId: string;
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  contentGroup: string;
  contentGroupSlug: string;
  durationSec: number;
  views: number;
  likes: number;
  ageHours?: number;
  potentialScore: number;
  viralCompositeScore: number;
  sourceUrl: string;
  videoDownloadUrl?: string;
  localVideoPath?: string;
  aiReasoning: string;
}

export interface ViralWinnerAuditResult {
  auditId: string;
  auditedAt: string;
  totalCandidates: number;
  longCandidatesCount: number;
  minDurationSec: number;
  maxAgeDays: number;
  topicsRequested: string[];
  batchSource: string;
  winner: ViralWinnerAuditCandidate | null;
  ranking: ViralWinnerAuditCandidate[];
  groupedCounts: Array<{ slug: string; label: string; count: number }>;
  auditFileRelativePath?: string;
  warning?: string;
}

export interface AutopilotRecommendation {
  source: 'viral_audit_winner' | 'discovered_local_video' | 'douyin_radar_top' | 'none';
  sourceLabel: string;
  trendId?: string;
  douyinId?: string;
  title: string;
  creator?: string;
  category?: string;
  contentGroup?: string;
  durationSec?: number;
  potentialScore?: number;
  compositeScore: number;
  localVideoPath?: string;
  sourceUrl?: string;
  videoDownloadUrl?: string;
  hasLocalMp4: boolean;
  isSeriesFollowUp?: boolean;
  isViralWinner?: boolean;
  reasons: string[];
  connectedSources: {
    aiAnalysis: {
      active: boolean;
      summary: string;
      winnerTrendId?: string;
      winnerTitle?: string;
      scoredTrendsCount: number;
    };
    videoDiscovery: {
      active: boolean;
      summary: string;
      readyLocalCount: number;
      uploadedCount: number;
      topLocalTitle?: string;
    };
    douyinRadar: {
      active: boolean;
      summary: string;
      trendsCount: number;
      longTrendsCount: number;
      seriesCount: number;
    };
  };
}

export interface BqiStoredFile {
  id: string;
  folder:
    | '01_DOUYIN_SOURCES'
    | '02_ANALYSIS'
    | '03_TRANSLATION'
    | '04_VOICE'
    | '05_EDITING'
    | '06_FINAL_VIDEOS/Long_Videos'
    | '06_FINAL_VIDEOS/Shorts'
    | '06_FINAL_VIDEOS/Theo_Nhom'
    | '07_UPLOAD_HISTORY'
    | '08_LOGS';
  fileName: string;
  relativePath: string;
  serverPath: string;
  format: string;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  projectId?: string;
  contentGroup?: string;
  douyinId?: string;
  originalDouyinUrl?: string;
  status?: string;
  previewUrl?: string;
  downloadUrl: string;
}

export interface BqiStorageTreeResponse {
  rootPath: string;
  rootFolderName: 'BQI_P11';
  environmentMode: 'cloud_server' | 'localhost';
  environmentNotice: string;
  folders: Array<{
    folder: BqiStoredFile['folder'];
    label: string;
    fileCount: number;
    totalBytes: number;
  }>;
  files: BqiStoredFile[];
}

export interface VoiceAssistantActionResult {
  intent:
    | 'search_douyin'
    | 'select_and_edit'
    | 'redo_voice'
    | 'check_progress'
    | 'export_and_locate'
    | 'publish_control'
    | 'self_heal'
    | 'chat_reply';
  success: boolean;
  summary: string;
  data?: Record<string, unknown>;
  navigateTo?: NavPageId;
  downloadUrls?: Array<{ label: string; url: string; fileName: string; relativePath: string }>;
}

export interface AssistantSupervisorEvent {
  id: string;
  timestamp: string;
  type: 'watch' | 'auto_heal' | 'douyin_sync' | 'youtube_diag' | 'pipeline_assist';
  severity: 'info' | 'success' | 'warning' | 'error';
  message: string;
  actionTaken?: string;
}

export interface AssistantSupervisorState {
  active: boolean;
  mode: 'background_autonomous';
  heartbeatAt: string;
  cycleCount: number;
  lastSelfHealAt?: string;
  autoHealedTotal: number;
  activeIssuesCount: number;
  currentWatchSummary: string;
  lastYouTubeStatus?: {
    ok: boolean;
    code: string;
    message: string;
    activationUrl?: string;
    analyticsActivationUrl?: string;
    grantedScopes?: string[];
    channelTitle?: string;
    checkedAt: string;
  };
  events: AssistantSupervisorEvent[];
}

export interface VoiceAssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  audioUrl?: string;
  actionResult?: VoiceAssistantActionResult;
}

export interface LiveExecutionStep {
  index: number;
  department: DepartmentId;
  locationName: string;
  stageLabel: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  detail: string;
  startedAt?: string;
  completedAt?: string;
}

export interface LiveExecutionState {
  executionId: string;
  status: 'idle' | 'running' | 'completed' | 'error';
  mode: 'one_click_autopilot' | 'project_pipeline' | 'douyin_scan' | 'youtube_publish';
  projectId?: string;
  projectTitle?: string;
  currentDepartment: DepartmentId;
  currentLocation: string;
  currentAction: string;
  progressPct: number;
  currentStepIndex: number;
  totalSteps: number;
  startedAt?: string;
  updatedAt: string;
  errorMessage?: string;
  steps: LiveExecutionStep[];
}
