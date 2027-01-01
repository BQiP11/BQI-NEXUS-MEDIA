import fs from 'fs';
import path from 'path';
import type {
  AssetItem,
  BqiStorageTreeResponse,
  BqiStoredFile,
  DepartmentStatus,
  DouyinTrendItem,
  ExperimentRecord,
  OptimizationCycleRecord,
  PerformanceReportItem,
  PipelineJobItem,
  ProductionProjectItem,
  PublishScheduleItem,
  RightsRecordItem,
  SelfHealingCheck,
  SeriesWatchItem,
  SystemAuditReport,
  TerminalLogEntry,
  ViralWinnerAuditResult,
  VoiceDictionaryEntry,
  WorkspaceSettingsData,
} from '../src/types/nexus.ts';

export const DATA_ROOT = path.resolve(process.cwd(), '.nexus-data');
export const UPLOADS_DIR = path.join(DATA_ROOT, 'uploads');
export const AUDIO_DIR = path.join(DATA_ROOT, 'audio');
export const RENDERS_DIR = path.join(DATA_ROOT, 'renders');
export const THUMBS_DIR = path.join(DATA_ROOT, 'thumbs');
export const SUBS_DIR = path.join(DATA_ROOT, 'subtitles');
export const OUTPUT_DIR = path.resolve(process.cwd(), 'output');
const STATE_FILE = path.join(DATA_ROOT, 'state.json');

export const BQI_P11_ROOT = path.resolve(process.cwd(), 'BQI_P11');
export const BQI_FOLDERS = {
  DOUYIN_SOURCES: path.join(BQI_P11_ROOT, '01_DOUYIN_SOURCES'),
  ANALYSIS: path.join(BQI_P11_ROOT, '02_ANALYSIS'),
  TRANSLATION: path.join(BQI_P11_ROOT, '03_TRANSLATION'),
  VOICE: path.join(BQI_P11_ROOT, '04_VOICE'),
  EDITING: path.join(BQI_P11_ROOT, '05_EDITING'),
  FINAL_LONG: path.join(BQI_P11_ROOT, '06_FINAL_VIDEOS', 'Long_Videos'),
  FINAL_SHORTS: path.join(BQI_P11_ROOT, '06_FINAL_VIDEOS', 'Shorts'),
  FINAL_GROUPS: path.join(BQI_P11_ROOT, '06_FINAL_VIDEOS', 'Theo_Nhom'),
  UPLOAD_HISTORY: path.join(BQI_P11_ROOT, '07_UPLOAD_HISTORY'),
  LOGS: path.join(BQI_P11_ROOT, '08_LOGS'),
} as const;

export interface CachedAnalysisRecord {
  hash: string;
  kind: string;
  payload: unknown;
  createdAt: string;
}

export interface PersistedState {
  schemaVersion?: string;
  trends: DouyinTrendItem[];
  trendCategoryHistory: Array<{ date: string; category: string; avgScore: number; count: number }>;
  rights: RightsRecordItem[];
  projects: ProductionProjectItem[];
  jobs: PipelineJobItem[];
  schedules: PublishScheduleItem[];
  reports: PerformanceReportItem[];
  logs: TerminalLogEntry[];
  assets: AssetItem[];
  settings: WorkspaceSettingsData;
  health: SelfHealingCheck[];
  voiceDictionary: VoiceDictionaryEntry[];
  experiments: ExperimentRecord[];
  latestAudit: SystemAuditReport | null;
  lastViralAudit?: ViralWinnerAuditResult | null;
  optimizationCycles: OptimizationCycleRecord[];
  analysisCache: Record<string, CachedAnalysisRecord>;
  seriesWatchlist: SeriesWatchItem[];
  dailyTopSelection?: {
    date: string;
    selectedProjectIds: string[];
    publishedProjectIds: string[];
    selectedAt: string;
  };
  quota: {
    youtubeUsedUnits: number;
    youtubeDailyLimit: number;
    youtubeQuotaDate: string;
    geminiCallsToday: number;
    geminiDailyFreeLimit: number;
    ttsCharactersToday: number;
    ttsDailyFreeLimit: number;
    cacheHitsToday: number;
    estimatedMonthlySpendUsd: number;
    totalProcessingTimeMs: number;
    processedJobsCount: number;
    autoHealedCount: number;
  };
}

const DEFAULT_VOICE_DICTIONARY: VoiceDictionaryEntry[] = [
  {
    id: 'dict_douyin',
    zhTerm: '抖音',
    viPronunciation: 'Đẩu Âm',
    notes: 'Tên nền tảng gốc khi nhắc đến trong thuyết minh Việt hóa',
  },
  {
    id: 'dict_zongcai',
    zhTerm: '总裁',
    viPronunciation: 'tổng tài',
    notes: 'Thuật ngữ quen thuộc trong phim ngắn đô thị giới trẻ Việt',
  },
  {
    id: 'dict_xiaojie',
    zhTerm: '大小姐',
    viPronunciation: 'tiểu thư',
    notes: 'Xưng hô tự nhiên thay cho dịch máy đại tiểu thư',
  },
  {
    id: 'dict_baoan',
    zhTerm: '保安',
    viPronunciation: 'chú bảo vệ',
    notes: 'Ngữ cảnh đời thường Việt Nam',
  },
];

function ensureDirectories(): void {
  for (const dir of [
    DATA_ROOT,
    UPLOADS_DIR,
    AUDIO_DIR,
    RENDERS_DIR,
    THUMBS_DIR,
    SUBS_DIR,
    OUTPUT_DIR,
    BQI_P11_ROOT,
    ...Object.values(BQI_FOLDERS),
  ]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function syncFileToBqiFolder(
  sourceFilePath: string,
  targetFolder: keyof typeof BQI_FOLDERS,
  targetFileName?: string,
): { serverPath: string; relativePath: string } {
  ensureDirectories();
  const dir = BQI_FOLDERS[targetFolder];
  const fileName = path.basename(targetFileName || sourceFilePath);
  const dest = path.join(dir, fileName);
  if (path.resolve(sourceFilePath) !== path.resolve(dest) && fs.existsSync(sourceFilePath)) {
    fs.copyFileSync(sourceFilePath, dest);
  }
  const relativePath = path.relative(BQI_P11_ROOT, dest).replace(/\\/g, '/');
  return { serverPath: dest, relativePath: `BQI_P11/${relativePath}` };
}

export function syncFileToBqiFolderIfNeeded(
  sourceFilePath: string,
  targetFolder: keyof typeof BQI_FOLDERS,
  targetFileName?: string,
): boolean {
  if (!sourceFilePath || !fs.existsSync(sourceFilePath)) return false;
  ensureDirectories();
  const dir = BQI_FOLDERS[targetFolder];
  const fileName = path.basename(targetFileName || sourceFilePath);
  const dest = path.join(dir, fileName);
  if (path.resolve(sourceFilePath) === path.resolve(dest)) return false;
  try {
    const srcSize = fs.statSync(sourceFilePath).size;
    if (fs.existsSync(dest) && fs.statSync(dest).size === srcSize) {
      return false;
    }
    fs.copyFileSync(sourceFilePath, dest);
    return true;
  } catch {
    return false;
  }
}

export function mirrorToOutputDir(
  sourceFilePath: string,
  targetFileName?: string,
): { serverPath: string; fileName: string; sizeBytes: number } | null {
  if (!sourceFilePath || !fs.existsSync(sourceFilePath)) return null;
  ensureDirectories();
  const fileName = path.basename(targetFileName || sourceFilePath);
  const dest = path.join(OUTPUT_DIR, fileName);
  try {
    const srcSize = fs.statSync(sourceFilePath).size;
    if (srcSize <= 0) return null;
    if (path.resolve(sourceFilePath) !== path.resolve(dest)) {
      if (!fs.existsSync(dest) || fs.statSync(dest).size !== srcSize) {
        const tmpDest = `${dest}.tmp`;
        fs.copyFileSync(sourceFilePath, tmpDest);
        fs.renameSync(tmpDest, dest);
      }
    }
    return { serverPath: dest, fileName, sizeBytes: fs.statSync(dest).size };
  } catch {
    return null;
  }
}

export function resolveContentGroup(
  categoryOrGenre?: string,
  title?: string,
  isSeries?: boolean,
): { label: string; slug: string } {
  const hay = `${categoryOrGenre || ''} ${title || ''}`.toLowerCase();
  if (
    isSeries ||
    /(?:tập|phần|season|episode|ep\.?\s*\d+|第\s*\d+\s*[集部话期])/i.test(title || '')
  ) {
    return { label: 'Series nhiều tập', slug: 'series_nhieu_tap' };
  }
  if (/tâm\s*linh|huyền\s*bí|ma\s*quái|ma\s*mị|linh\s*dị|bóng\s*ma|âm\s*phủ|cương\s*thi|pháp\s*sư|đạo\s*sĩ|nhân\s*quả|kiếp\s*trước|灵异|鬼|玄学|恐怖|道士|民俗|怪谈|前世|因果/.test(hay)) {
    return { label: 'Tâm linh & Huyền bí', slug: 'tam_linh_huyen_bi' };
  }
  if (/tổng\s*tài|chủ\s*tịch|hào\s*môn|đô\s*thị|phim\s*ngắn|đại\s*tiểu\s*thư|总裁|霸总|短剧/.test(hay)) {
    return { label: 'Phim ngắn & Tổng tài', slug: 'phim_ngan_tong_tai' };
  }
  if (/hài|vui|cười|chế|parody|comedy|funny|搞笑|幽默|整蛊/.test(hay)) {
    return { label: 'Hài hước & Giải trí', slug: 'hai_huoc_giai_tri' };
  }
  if (/tình\s*cảm|gia\s*đình|cảm\s*động|cha\s*mẹ|tình\s*yêu|chữa\s*lành|情感|家庭|治愈/.test(hay)) {
    return { label: 'Tình cảm & Gia đình', slug: 'tinh_cam_gia_dinh' };
  }
  if (/hành\s*động|võ|trinh\s*thám|kịch\s*tính|cướp|cảnh\s*sát|twist|动作|悬疑|武术/.test(hay)) {
    return { label: 'Hành động & Kịch tính', slug: 'hanh_dong_kich_tinh' };
  }
  if (/hoạt\s*hình|anime|3d|kể\s*chuyện|cổ\s*tích|动画|动漫/.test(hay)) {
    return { label: 'Hoạt hình & Kể chuyện', slug: 'hoat_hinh_ke_chuyen' };
  }
  if (/ẩm\s*thực|nấu\s*ăn|món\s*ngon|đồ\s*ăn|review\s*quán|美食|做饭|吃播/.test(hay)) {
    return { label: 'Ẩm thực & Đời sống', slug: 'am_thuc_doi_song' };
  }
  if (/thú\s*cưng|mèo|chó|cún|boss|宠物|猫|狗/.test(hay)) {
    return { label: 'Thú cưng', slug: 'thu_cung' };
  }
  if (/du\s*lịch|khám\s*phá|phong\s*cảnh|thiên\s*nhiên|旅游|风景/.test(hay)) {
    return { label: 'Du lịch & Khám phá', slug: 'du_lich_kham_pha' };
  }
  return { label: 'Xu hướng tổng hợp', slug: 'xu_huong_tong_hop' };
}

const CONTENT_GROUP_LABELS: Record<string, string> = {
  series_nhieu_tap: 'Series nhiều tập',
  tam_linh_huyen_bi: 'Tâm linh & Huyền bí',
  phim_ngan_tong_tai: 'Phim ngắn & Tổng tài',
  hai_huoc_giai_tri: 'Hài hước & Giải trí',
  tinh_cam_gia_dinh: 'Tình cảm & Gia đình',
  hanh_dong_kich_tinh: 'Hành động & Kịch tính',
  hoat_hinh_ke_chuyen: 'Hoạt hình & Kể chuyện',
  am_thuc_doi_song: 'Ẩm thực & Đời sống',
  thu_cung: 'Thú cưng',
  du_lich_kham_pha: 'Du lịch & Khám phá',
  xu_huong_tong_hop: 'Xu hướng tổng hợp',
};

export function syncGroupedVideoToBqiFolder(
  sourceFilePath: string,
  groupSlug: string,
  formatSubfolder: 'Long_Videos' | 'Shorts',
  targetFileName?: string,
): { serverPath: string; relativePath: string } {
  ensureDirectories();
  const safeSlug = groupSlug.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'xu_huong_tong_hop';
  const targetDir = path.join(BQI_FOLDERS.FINAL_GROUPS, safeSlug, formatSubfolder);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const fileName = path.basename(targetFileName || sourceFilePath);
  const dest = path.join(targetDir, fileName);
  if (path.resolve(sourceFilePath) !== path.resolve(dest) && fs.existsSync(sourceFilePath)) {
    try {
      const srcSize = fs.statSync(sourceFilePath).size;
      if (!fs.existsSync(dest) || fs.statSync(dest).size !== srcSize) {
        fs.copyFileSync(sourceFilePath, dest);
      }
    } catch {
      fs.copyFileSync(sourceFilePath, dest);
    }
  }
  const relativePath = path.relative(BQI_P11_ROOT, dest).replace(/\\/g, '/');
  return { serverPath: dest, relativePath: `BQI_P11/${relativePath}` };
}

export function writeJsonToBqiFolder(
  targetFolder: keyof typeof BQI_FOLDERS,
  fileName: string,
  payload: unknown,
): { serverPath: string; relativePath: string } {
  ensureDirectories();
  const dir = BQI_FOLDERS[targetFolder];
  const safeName = path.basename(fileName);
  const dest = path.join(dir, safeName);
  fs.writeFileSync(dest, JSON.stringify(payload, null, 2), 'utf-8');
  const relativePath = path.relative(BQI_P11_ROOT, dest).replace(/\\/g, '/');
  return { serverPath: dest, relativePath: `BQI_P11/${relativePath}` };
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function createInitialState(): PersistedState {
  const ytLimit = Number(process.env.YOUTUBE_DAILY_QUOTA_UNITS || '10000') || 10000;
  const geminiFreeLimit = Number(process.env.GEMINI_FREE_DAILY_CALLS || '1400') || 1400;
  const ttsFreeLimit = Number(process.env.TTS_FREE_DAILY_CHARS || '120000') || 120000;
  return {
    schemaVersion: '1.4',
    trends: [],
    trendCategoryHistory: [],
    rights: [],
    projects: [],
    jobs: [],
    schedules: [],
    reports: [],
    logs: [],
    assets: [],
    settings: {
      autoPipelineEnabled: true,
      continuousProductionEnabled: true,
      dailyLongCount: 10,
      dailyShortCount: 10,
      dailyTopPublishCount: 2,
      longPublishHour: 20,
      shortPublishHour: 20,
      timezone: 'Asia/Ho_Chi_Minh',
      monthlyBudgetUsd: 0,
      costPolicy: 'free_services_first',
      longDurationMode: 'adaptive_ai',
      voiceSelectionMode: 'adaptive_ai',
      defaultVoiceProfile: 'storytelling',
      defaultVoiceSpeed: 1.04,
      douyinMode: process.env.DOUYIN_API_ENDPOINT ? 'official_partner_api' : 'manual_licensed_ingest',
      requirePublishApproval: true,
      lockOriginalVoice: true,
    },
    health: [],
    voiceDictionary: [...DEFAULT_VOICE_DICTIONARY],
    experiments: [],
    latestAudit: null,
    lastViralAudit: null,
    optimizationCycles: [],
    analysisCache: {},
    seriesWatchlist: [],
    quota: {
      youtubeUsedUnits: 0,
      youtubeDailyLimit: ytLimit,
      youtubeQuotaDate: todayKey(),
      geminiCallsToday: 0,
      geminiDailyFreeLimit: geminiFreeLimit,
      ttsCharactersToday: 0,
      ttsDailyFreeLimit: ttsFreeLimit,
      cacheHitsToday: 0,
      estimatedMonthlySpendUsd: 0,
      totalProcessingTimeMs: 0,
      processedJobsCount: 0,
      autoHealedCount: 0,
    },
  };
}

class NexusStorage {
  private state: PersistedState;

  constructor() {
    ensureDirectories();
    this.state = this.loadFromDisk();
    this.recoverInterruptedJobs();
  }

  private parseStateFile(filePath: string): PersistedState | null {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      const base = createInitialState();
      const isUpgradeFromV1 = !parsed.schemaVersion || parsed.schemaVersion === '1.0';
      const isPreAutonomousSchema = isUpgradeFromV1 || parsed.schemaVersion === '1.1' || parsed.schemaVersion === '1.2';
      const isPreContinuousTop2Schema = isPreAutonomousSchema || parsed.schemaVersion === '1.3';
      const needsMigration = parsed.schemaVersion !== '1.4';
      const merged: PersistedState = {
        ...base,
        ...parsed,
        schemaVersion: '1.4',
        trendCategoryHistory: Array.isArray(parsed.trendCategoryHistory) ? parsed.trendCategoryHistory : [],
        voiceDictionary:
          Array.isArray(parsed.voiceDictionary) && parsed.voiceDictionary.length > 0
            ? parsed.voiceDictionary
            : [...DEFAULT_VOICE_DICTIONARY],
        experiments: Array.isArray(parsed.experiments) ? parsed.experiments : [],
        latestAudit: parsed.latestAudit ?? null,
        lastViralAudit: parsed.lastViralAudit ?? null,
        optimizationCycles: Array.isArray(parsed.optimizationCycles) ? parsed.optimizationCycles : [],
        analysisCache:
          parsed.analysisCache && typeof parsed.analysisCache === 'object' ? parsed.analysisCache : {},
        seriesWatchlist: Array.isArray(parsed.seriesWatchlist) ? parsed.seriesWatchlist : [],
        settings: {
          ...base.settings,
          ...(parsed.settings || {}),
          ...(isUpgradeFromV1
            ? {
                monthlyBudgetUsd: 0,
                costPolicy: 'free_services_first',
                longDurationMode: 'adaptive_ai',
                voiceSelectionMode: 'adaptive_ai',
                dailyLongCount: 10,
                dailyShortCount: 10,
              }
            : {}),
          ...(isPreAutonomousSchema ? { autoPipelineEnabled: true } : {}),
          ...(isPreContinuousTop2Schema
            ? {
                continuousProductionEnabled: true,
                dailyTopPublishCount: 2,
                longPublishHour: 20,
                shortPublishHour: 20,
                dailyLongCount: Math.max(10, parsed.settings?.dailyLongCount || 10),
              }
            : {}),
        },
        quota: {
          ...base.quota,
          ...(parsed.quota || {}),
          cacheHitsToday: parsed.quota?.cacheHitsToday ?? 0,
        },
      };
      if (merged.quota.youtubeQuotaDate !== todayKey()) {
        merged.quota.youtubeUsedUnits = 0;
        merged.quota.geminiCallsToday = 0;
        merged.quota.ttsCharactersToday = 0;
        merged.quota.cacheHitsToday = 0;
        merged.quota.youtubeQuotaDate = todayKey();
      }
      if (needsMigration) {
        this.writeStateFile(merged);
      }
      return merged;
    } catch {
      return null;
    }
  }

  private loadFromDisk(): PersistedState {
    if (!fs.existsSync(STATE_FILE) && !fs.existsSync(`${STATE_FILE}.bak`)) {
      const fresh = createInitialState();
      this.writeStateFile(fresh);
      return fresh;
    }
    const primary = this.parseStateFile(STATE_FILE);
    if (primary) return primary;

    const backup = this.parseStateFile(`${STATE_FILE}.bak`);
    if (backup) {
      this.writeStateFile(backup);
      return backup;
    }

    const fresh = createInitialState();
    this.writeStateFile(fresh);
    return fresh;
  }

  private recoverInterruptedJobs(): void {
    let recovered = 0;
    for (const job of this.state.jobs) {
      if (job.status === 'running') {
        job.status = 'queued';
        job.updatedAt = new Date().toISOString();
        recovered++;
      }
    }
    if (recovered > 0) {
      this.appendLog({
        level: 'warn',
        code: 'QUEUE_RECOVERY_RESUMED',
        agent: 'Executive CEO Agent',
        message: `Recovered ${recovered} interrupted pipeline job(s) after server restart.`,
      });
    }
  }

  private writeStateFile(state: PersistedState): void {
    ensureDirectories();
    // Deduplicate assets by id while preserving newest entry order
    if (Array.isArray(state.assets) && state.assets.length > 0) {
      const seenAssetIds = new Set<string>();
      const dedupedAssets: typeof state.assets = [];
      for (const a of state.assets) {
        if (!a?.id || seenAssetIds.has(a.id)) continue;
        seenAssetIds.add(a.id);
        dedupedAssets.push(a);
      }
      if (dedupedAssets.length !== state.assets.length) {
        state.assets = dedupedAssets;
      }
    }
    // Keep job history bounded (preserve all active/failed/retrying jobs, trim old completed beyond 250)
    if (Array.isArray(state.jobs) && state.jobs.length > 300) {
      let completedKept = 0;
      state.jobs = state.jobs.filter((j) => {
        if (j.status !== 'completed') return true;
        completedKept += 1;
        return completedKept <= 250;
      });
    }
    if (fs.existsSync(STATE_FILE)) {
      try {
        const existingStat = fs.statSync(STATE_FILE);
        if (existingStat.isFile() && existingStat.size > 20) {
          fs.copyFileSync(STATE_FILE, `${STATE_FILE}.bak`);
        }
      } catch {
        // Non-fatal backup write failure
      }
    }
    const tmpFile = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpFile, STATE_FILE);
  }

  public save(): void {
    this.writeStateFile(this.state);
  }

  public getState(): PersistedState {
    if (this.state.quota.youtubeQuotaDate !== todayKey()) {
      this.state.quota.youtubeUsedUnits = 0;
      this.state.quota.geminiCallsToday = 0;
      this.state.quota.ttsCharactersToday = 0;
      this.state.quota.cacheHitsToday = 0;
      this.state.quota.youtubeQuotaDate = todayKey();
      this.save();
    }
    return this.state;
  }

  public appendLog(entry: Omit<TerminalLogEntry, 'id' | 'timestamp'>): TerminalLogEntry {
    const full: TerminalLogEntry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.state.logs.unshift(full);
    if (this.state.logs.length > 400) {
      this.state.logs.length = 400;
    }
    try {
      ensureDirectories();
      const logFile = path.join(BQI_FOLDERS.LOGS, `activity_${todayKey()}.jsonl`);
      fs.appendFileSync(logFile, `${JSON.stringify(full)}\n`, 'utf-8');
    } catch {
      // Non-fatal file log mirror error
    }
    this.save();
    return full;
  }

  public getBqiStorageTree(hostHeader?: string): BqiStorageTreeResponse {
    ensureDirectories();
    const isLocal = Boolean(
      hostHeader &&
        (hostHeader.startsWith('localhost') ||
          hostHeader.startsWith('127.0.0.1') ||
          hostHeader.startsWith('[::1]')),
    );
    const environmentMode: 'cloud_server' | 'localhost' = isLocal ? 'localhost' : 'cloud_server';
    const environmentNotice = isLocal
      ? `Ứng dụng đang chạy cục bộ; thư mục lưu trữ nằm trực tiếp tại ${BQI_P11_ROOT}.`
      : `Hệ thống đang chạy trên máy chủ đám mây (${BQI_P11_ROOT}). Nhấn "Tải về máy tính" hoặc "Lưu vào thư mục trên máy" để lưu video thành phẩm trực tiếp về máy tính của bạn.`;

    const folderSpecs: Array<{
      folder: BqiStoredFile['folder'];
      label: string;
      absDir: string;
    }> = [
      { folder: '01_DOUYIN_SOURCES', label: '01. Video Douyin nguồn', absDir: BQI_FOLDERS.DOUYIN_SOURCES },
      { folder: '02_ANALYSIS', label: '02. Phân tích nội dung', absDir: BQI_FOLDERS.ANALYSIS },
      { folder: '03_TRANSLATION', label: '03. Bản dịch & SRT', absDir: BQI_FOLDERS.TRANSLATION },
      { folder: '04_VOICE', label: '04. Giọng thuyết minh WAV', absDir: BQI_FOLDERS.VOICE },
      { folder: '05_EDITING', label: '05. Biên tập & Tách tiếng', absDir: BQI_FOLDERS.EDITING },
      { folder: '06_FINAL_VIDEOS/Long_Videos', label: '06A. Video Dài (16:9)', absDir: BQI_FOLDERS.FINAL_LONG },
      { folder: '06_FINAL_VIDEOS/Shorts', label: '06B. YouTube Shorts (9:16)', absDir: BQI_FOLDERS.FINAL_SHORTS },
      { folder: '07_UPLOAD_HISTORY', label: '07. Lịch sử đăng YouTube', absDir: BQI_FOLDERS.UPLOAD_HISTORY },
      { folder: '08_LOGS', label: '08. Nhật ký hệ thống', absDir: BQI_FOLDERS.LOGS },
    ];

    const files: BqiStoredFile[] = [];
    const folders: BqiStorageTreeResponse['folders'] = [];

    for (const spec of folderSpecs) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.existsSync(spec.absDir)
          ? fs.readdirSync(spec.absDir, { withFileTypes: true }).filter((d) => d.isFile())
          : [];
      } catch {
        entries = [];
      }
      let folderBytes = 0;
      let folderFileCount = 0;
      for (const entry of entries) {
        const absPath = path.join(spec.absDir, entry.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(absPath);
          if (!stat.isFile()) continue;
        } catch {
          continue;
        }
        folderFileCount += 1;
        folderBytes += stat.size;
        const ext = path.extname(entry.name).replace(/^\./, '').toUpperCase() || 'FILE';
        const subRel = `${spec.folder}/${entry.name}`;

        const projMatch = this.state.projects.find(
          (p) =>
            entry.name.includes(p.id) ||
            (p.sourceVideoPath && path.basename(p.sourceVideoPath) === entry.name),
        );
        const trendMatch = this.state.trends.find(
          (t) =>
            (t.sourceFileName && t.sourceFileName === entry.name) ||
            (t.douyinId && entry.name.includes(t.douyinId)) ||
            (projMatch && projMatch.trendId === t.id),
        );

        const isPreviewable = /\.(mp4|mov|webm|wav|mp3|png|jpg|jpeg|srt|json|jsonl|txt)$/i.test(entry.name);
        files.push({
          id: `${spec.folder}:${entry.name}`,
          folder: spec.folder,
          fileName: entry.name,
          relativePath: `BQI_P11/${subRel}`,
          serverPath: absPath,
          format: ext,
          sizeBytes: stat.size,
          createdAt: stat.birthtime.toISOString(),
          updatedAt: stat.mtime.toISOString(),
          projectId: projMatch?.id,
          contentGroup:
            projMatch?.contentGroup ||
            trendMatch?.contentGroup ||
            (spec.folder.startsWith('06_FINAL_VIDEOS')
              ? resolveContentGroup(projMatch?.detectedGenre || trendMatch?.category, projMatch?.vnTitle || projMatch?.title).label
              : undefined),
          douyinId: trendMatch?.douyinId,
          originalDouyinUrl: trendMatch?.sourceUrl,
          status: projMatch?.status || trendMatch?.sourceAcquisitionStatus || 'stored',
          previewUrl: isPreviewable ? `/api/media/bqi/${subRel}` : undefined,
          downloadUrl: `/api/download/bqi/${subRel}`,
        });
      }
      folders.push({
        folder: spec.folder,
        label: spec.label,
        fileCount: folderFileCount,
        totalBytes: folderBytes,
      });
    }

    // Scan 06_FINAL_VIDEOS/Theo_Nhom/<groupSlug>/(Long_Videos|Shorts)
    let groupedFileCount = 0;
    let groupedTotalBytes = 0;
    try {
      if (fs.existsSync(BQI_FOLDERS.FINAL_GROUPS)) {
        const groupDirs = fs.readdirSync(BQI_FOLDERS.FINAL_GROUPS, { withFileTypes: true }).filter((d) => d.isDirectory());
        for (const gDir of groupDirs) {
          for (const subFmt of ['Long_Videos', 'Shorts'] as const) {
            const subAbs = path.join(BQI_FOLDERS.FINAL_GROUPS, gDir.name, subFmt);
            if (!fs.existsSync(subAbs)) continue;
            const groupEntries = fs.readdirSync(subAbs, { withFileTypes: true }).filter((d) => d.isFile());
            for (const ge of groupEntries) {
              const absPath = path.join(subAbs, ge.name);
              let stat: fs.Stats;
              try {
                stat = fs.statSync(absPath);
                if (!stat.isFile()) continue;
              } catch {
                continue;
              }
              groupedFileCount += 1;
              groupedTotalBytes += stat.size;
              const projMatch = this.state.projects.find((p) => ge.name.includes(p.id));
              const trendMatch = projMatch
                ? this.state.trends.find((t) => t.id === projMatch.trendId)
                : undefined;
              const subRel = `06_FINAL_VIDEOS/Theo_Nhom/${gDir.name}/${subFmt}/${ge.name}`;
              const ext = path.extname(ge.name).replace(/^\./, '').toUpperCase() || 'MP4';
              const isPreviewable = /\.(mp4|mov|webm|png|jpg|jpeg)$/i.test(ge.name);
              files.push({
                id: `Theo_Nhom:${gDir.name}/${subFmt}/${ge.name}`,
                folder: '06_FINAL_VIDEOS/Theo_Nhom',
                fileName: ge.name,
                relativePath: `BQI_P11/${subRel}`,
                serverPath: absPath,
                format: ext,
                sizeBytes: stat.size,
                createdAt: stat.birthtime.toISOString(),
                updatedAt: stat.mtime.toISOString(),
                projectId: projMatch?.id,
                contentGroup:
                  projMatch?.contentGroup ||
                  trendMatch?.contentGroup ||
                  CONTENT_GROUP_LABELS[gDir.name] ||
                  gDir.name.replace(/_/g, ' '),
                douyinId: trendMatch?.douyinId,
                originalDouyinUrl: trendMatch?.sourceUrl,
                status: projMatch?.status || 'stored',
                previewUrl: isPreviewable ? `/api/media/bqi/${subRel}` : undefined,
                downloadUrl: `/api/download/bqi/${subRel}`,
              });
            }
          }
        }
      }
    } catch {
      // Ignore partial scan failures
    }
    folders.push({
      folder: '06_FINAL_VIDEOS/Theo_Nhom',
      label: '06C. Thành phẩm chia theo nhóm nội dung',
      fileCount: groupedFileCount,
      totalBytes: groupedTotalBytes,
    });

    files.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    return {
      rootPath: BQI_P11_ROOT,
      rootFolderName: 'BQI_P11',
      environmentMode,
      environmentNotice,
      folders,
      files,
    };
  }

  public computeDepartments(): DepartmentStatus[] {
    const jobs = this.state.jobs;
    const count = (dept: DepartmentStatus['id'], statuses: PipelineJobItem['status'][]) =>
      jobs.filter((j) => j.department === dept && statuses.includes(j.status)).length;

    const deptMetrics = (dept: DepartmentStatus['id']) => {
      const deptJobs = jobs.filter((j) => j.department === dept);
      const completed = deptJobs.filter((j) => j.status === 'completed');
      const failedJobs = deptJobs.filter(
        (j) => j.status === 'failed' || j.status === 'dead_letter' || j.status === 'needs_intervention',
      ).length;
      const durations = completed
        .map((j) => j.resourceUsage?.durationMs || 0)
        .filter((d) => d > 0);
      const avgDurationMs =
        durations.length > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0;
      const totalFinished = completed.length + failedJobs;
      const errorRatePct = totalFinished > 0 ? Number(((failedJobs / totalFinished) * 100).toFixed(1)) : 0;
      const lastErrored = deptJobs.find((j) => j.errorDescription);
      return {
        failedJobs,
        avgDurationMs,
        errorRatePct,
        lastError: lastErrored?.errorDescription,
      };
    };

    const latestTask = (dept: DepartmentStatus['id'], fallback: string) => {
      const active = jobs.find((j) => j.department === dept && (j.status === 'running' || j.status === 'retrying'));
      if (active) return `${active.stage}: ${active.inputSummary.slice(0, 64)}`;
      const recent = jobs.find((j) => j.department === dept);
      return recent ? `${recent.stage} (${recent.status})` : fallback;
    };

    const deptState = (dept: DepartmentStatus['id']): DepartmentStatus['status'] => {
      if (count(dept, ['needs_intervention', 'failed', 'dead_letter']) > 0) return 'error';
      if (count(dept, ['retrying', 'paused_quota']) > 0) return 'warning';
      if (count(dept, ['running', 'queued']) > 0) return 'active';
      return 'idle';
    };

    const execFailed = jobs.filter(
      (j) => j.status === 'failed' || j.status === 'dead_letter' || j.status === 'needs_intervention',
    ).length;
    const execCompleted = jobs.filter((j) => j.status === 'completed').length;
    const execTotal = execCompleted + execFailed;

    return [
      {
        id: 'executive',
        name: 'Ban Giám Đốc Điều Hành',
        agentTitle: 'Tổng Điều Phối AI CEO',
        status: this.state.settings.autoPipelineEnabled || jobs.some((j) => j.status === 'running') ? 'active' : 'idle',
        activeJobs: jobs.filter((j) => j.status === 'running' || j.status === 'queued').length,
        completedJobs: execCompleted,
        failedJobs: execFailed,
        avgDurationMs:
          this.state.quota.processedJobsCount > 0
            ? Math.round(this.state.quota.totalProcessingTimeMs / this.state.quota.processedJobsCount)
            : 0,
        errorRatePct: execTotal > 0 ? Number(((execFailed / execTotal) * 100).toFixed(1)) : 0,
        responsibilities: 'Điều phối toàn công ty, phát hiện nghẽn cổ chai, phân bổ hạn mức 0 VND & tự tối ưu.',
        inputs: 'Báo cáo 9 phòng ban, Quản lý Tài nguyên, Học hiệu suất',
        outputs: 'Ưu tiên sản xuất, kích hoạt tự phục hồi & báo cáo CEO',
        handoffCondition: 'Mỗi phòng ban hoàn tất điểm kiểm tra và không có lỗi chưa xử lý',
        currentTask: this.state.settings.autoPipelineEnabled
          ? 'Đang giám sát dây chuyền tự hành & tối ưu hóa liên tục'
          : 'Đang chờ lệnh vận hành hoặc lịch tự động',
        targetPage: 'command-center',
      },
      {
        id: 'research',
        name: 'Phòng Nghiên Cứu Douyin',
        agentTitle: 'Radar Xu Hướng & Chấm Điểm 9 Yếu Tố',
        status: deptState('research'),
        activeJobs: count('research', ['running', 'queued']),
        completedJobs: count('research', ['completed']),
        ...deptMetrics('research'),
        responsibilities: 'Thu thập xu hướng Douyin 7 ngày, theo dõi tập nối tiếp, lọc trùng lặp, chấm điểm 9 yếu tố 0–100.',
        inputs: 'Luồng Douyin / Nguồn được cấp phép + Danh sách series đang theo dõi',
        outputs: 'Ứng viên đạt chuẩn (>=70 điểm), nhóm nội dung & thứ tự ưu tiên',
        handoffCondition: 'Đã chấm điểm 9 yếu tố, không trùng lặp và có file MP4 thật',
        currentTask: latestTask('research', `Đã lập chỉ mục ${this.state.trends.length} video nguồn`),
        targetPage: 'douyin-radar',
      },
      {
        id: 'editorial',
        name: 'Phòng Biên Tập & Kịch Bản',
        agentTitle: 'Kiến Trúc Phân Cảnh & Biên Kịch Việt',
        status: deptState('editorial'),
        activeJobs: count('editorial', ['running', 'queued']),
        completedJobs: count('editorial', ['completed']),
        ...deptMetrics('editorial'),
        responsibilities: 'Nghe lời thoại gốc trong video, dịch chuẩn không bịa lời, viết kịch bản 16:9 & 9:16 tách biệt.',
        inputs: 'Lời thoại gốc nhân vật tiếng Trung, thể loại & thời lượng',
        outputs: 'Kế hoạch phân cảnh, Hook mở đầu & kịch bản Long/Shorts tiếng Việt',
        handoffCondition: 'Kịch bản song bản sát lời nhân vật & giữ mạch truyện',
        currentTask: latestTask('editorial', 'Sẵn sàng phân tích cảnh & viết kịch bản song bản'),
        targetPage: 'editorial-studio',
      },
      {
        id: 'translation_voice',
        name: 'Phòng Dịch Thuật & Giọng Đọc',
        agentTitle: 'Việt Hóa Lời Thoại & Thuyết Minh Giọng Cũ',
        status: deptState('translation_voice'),
        activeJobs: count('translation_voice', ['running', 'queued']),
        completedJobs: count('translation_voice', ['completed']),
        ...deptMetrics('translation_voice'),
        responsibilities: 'Áp dụng từ điển phát âm Trung-Việt, tổng hợp giọng đọc cũ quen thuộc qua hệ thống dự phòng đa luồng.',
        inputs: 'Kịch bản tiếng Việt, hồ sơ giọng kể chuyện mặc định',
        outputs: 'File WAV tiếng Việt tự nhiên, không méo tiếng, đồng bộ tốc độ',
        handoffCondition: 'Âm lượng đạt chuẩn (-60dB đến -0.1dB), không mất âm',
        currentTask: latestTask('translation_voice', 'Sẵn sàng thu âm thuyết minh tiếng Việt'),
        targetPage: 'voice-studio',
      },
      {
        id: 'production',
        name: 'Xưởng Dựng Video FFmpeg',
        agentTitle: 'Động Cơ Dựng Song Song 16:9 & 9:16',
        status: deptState('production'),
        activeJobs: count('production', ['running', 'queued']),
        completedJobs: count('production', ['completed']),
        ...deptMetrics('production'),
        responsibilities: 'Xóa 100% âm thanh gốc (-an), dựng bản 16:9 & 9:16 sạch không phụ đề và chia vào nhóm nội dung.',
        inputs: 'Video đã tách tiếng gốc, WAV thuyết minh tiếng Việt',
        outputs: 'MP4 1920x1080, MP4 1080x1920 phân theo nhóm & ảnh bìa',
        handoffCondition: 'File MP4 tồn tại, không phụ đề trên khung hình & đủ luồng audio',
        currentTask: latestTask('production', 'Dây chuyền dựng 16:9 & 9:16 đang chờ lệnh'),
        targetPage: 'video-production',
      },
      {
        id: 'qa',
        name: 'Phòng Kiểm Định Chất Lượng QA',
        agentTitle: 'Kiểm Định 5 Tầng FFprobe & Hình Ảnh',
        status: deptState('qa'),
        activeJobs: count('qa', ['running', 'queued']),
        completedJobs: count('qa', ['completed']),
        ...deptMetrics('qa'),
        responsibilities: 'Kiểm định 5 cấp độ: File, Âm thanh, Hình ảnh, Nội dung và Chấp nhận xuất bản.',
        inputs: 'Bản dựng Long & Shorts MP4, Kế hoạch phân cảnh',
        outputs: 'Báo cáo 5 cấp độ ĐẠT/LỖI & tự điều phối sửa lỗi nếu có sự cố',
        handoffCondition: 'Tất cả 5 cấp độ đều đạt chuẩn qua kiểm tra FFprobe/FFmpeg thật',
        currentTask: latestTask('qa', 'Trạm kiểm tra 5 tầng FFprobe & âm thanh sạch'),
        targetPage: 'quality-assurance',
      },
      {
        id: 'compliance',
        name: 'Kiểm Soát Audio & Nguồn Thật',
        agentTitle: 'Tách Thoại Gốc & Giữ Nhạc Nền',
        status: deptState('compliance'),
        activeJobs: count('compliance', ['running', 'queued']),
        completedJobs: count('compliance', ['completed']),
        ...deptMetrics('compliance'),
        responsibilities: 'Kiểm định tệp Douyin MP4 thật, tách giọng thoại gốc và giữ lại nhạc nền cùng hiệu ứng âm thanh.',
        inputs: 'Toàn bộ video Douyin đã tải hoặc tải lên',
        outputs: 'Luồng nhạc nền/SFX đã tách thoại & luồng hình ảnh sạch sẵn sàng phối thuyết minh',
        handoffCondition: 'Tệp MP4 Douyin hợp lệ — tự động xử lý 1 chạm',
        currentTask: latestTask('compliance', 'Chấp nhận nguồn Douyin thật · Tách thoại & giữ nền gốc'),
        targetPage: 'quality-assurance',
      },
      {
        id: 'publishing',
        name: 'Phòng Xuất Bản YouTube',
        agentTitle: 'Điều Phối Đăng Tải YouTube Data API',
        status: deptState('publishing'),
        activeJobs: count('publishing', ['running', 'queued']),
        completedJobs: count('publishing', ['completed']),
        ...deptMetrics('publishing'),
        responsibilities: 'Lập lịch và xuất bản Video Dài (19:00) & Shorts (12:30) kèm chống đăng trùng.',
        inputs: 'Dự án đạt QA 5 tầng + phiên kết nối YouTube OAuth',
        outputs: 'ID video YouTube thật & trạng thái xử lý',
        handoffCondition: 'Xác nhận HTTP 200 từ YouTube Data API v3',
        currentTask: latestTask('publishing', `Đang giữ ${this.state.schedules.length} lịch xuất bản`),
        targetPage: 'youtube-publishing',
      },
      {
        id: 'analytics',
        name: 'Phòng Phân Tích & Tối Ưu',
        agentTitle: 'Học Hiệu Suất & Thử Nghiệm Kênh',
        status: deptState('analytics'),
        activeJobs: count('analytics', ['running', 'queued']),
        completedJobs: count('analytics', ['completed']),
        ...deptMetrics('analytics'),
        responsibilities: 'Đồng bộ YouTube Analytics thật, học tỷ lệ giữ chân khán giả & tối ưu chủ đề.',
        inputs: 'YouTube Analytics API v3 + danh sách thử nghiệm',
        outputs: 'Báo cáo hiệu suất & đề xuất ưu tiên cho Ban Điều Hành',
        handoffCondition: 'Phân biệt rõ dữ liệu YouTube thực và trạng thái chờ đồng bộ',
        currentTask: latestTask('analytics', `Đang theo dõi ${this.state.reports.length} báo cáo hiệu suất`),
        targetPage: 'analytics-reports',
      },
    ];
  }
}

export const nexusStorage = new NexusStorage();

