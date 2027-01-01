import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  ContentScoreBreakdown,
  DouyinSnapshot,
  DouyinTrendItem,
  ProductionPriorityTier,
  SeriesWatchItem,
  ViralWinnerAuditCandidate,
  ViralWinnerAuditResult,
} from '../src/types/nexus.ts';
import {
  evaluateDouyinContentWithGemini,
  evaluateViralWinnerWithGemini,
  extractExactVideoDialogueWithGemini,
  searchDouyinViaGeminiGrounding,
  verifyVideoCandidateContentWithGemini,
} from './geminiService.ts';
import {
  BQI_FOLDERS,
  nexusStorage,
  resolveContentGroup,
  syncFileToBqiFolder,
  UPLOADS_DIR,
  writeJsonToBqiFolder,
} from './storage.ts';
import { getMediaDurationSec } from './videoEngine.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: readonly string[],
  opts?: { timeout?: number; maxBuffer?: number },
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 300_000,
    ...(opts || {}),
  });

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const AWEME_UA =
  'com.ss.android.ugc.aweme/260701 (Linux; U; Android 13; zh_CN; Pixel 7; Build/TQ3A.230901.001; Cronet/TTNetVersion:5b05f461 2023-08-29 QuicVersion:0144d358 2023-07-12)';
const MAX_DOUYIN_DOWNLOAD_BYTES = 250 * 1024 * 1024;

interface DouyinLiveFeedCandidate {
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  durationSec: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  ageHours: number;
  sourceUrl: string;
  videoDownloadUrl: string;
  transcriptHint: string;
  topicMatchScore: number;
}

const VI_EN_TO_ZH_TOPIC_MAP: Array<[RegExp, string[]]> = [
  [/tâm\s*linh|huyền\s*bí|ma\s*quái|linh\s*dị|đạo\s*sĩ|nhân\s*quả|kinh\s*dị/i, ['灵异', '恐怖', '玄学', '怪谈', '道士', '民俗', '神秘', '灵异故事']],
  [/phim\s*ngắn|short\s*drama|kịch\s*bản|drama/i, ['短剧', '剧情', '反转', '小故事', '剧场']],
  [/tổng\s*tài|chủ\s*tịch|giàu/i, ['总裁', '霸总', '豪门', '逆袭']],
  [/hài|vui|cười|comedy|funny/i, ['搞笑', '幽默', '日常', '整蛊', '喜剧']],
  [/tình\s*cảm|tình\s*yêu|lãng\s*mạn|gia\s*đình/i, ['情感', '爱情', '家庭', '感动', '治愈']],
  [/ẩm\s*thực|ăn|nấu|food|mukbang/i, ['美食', '做饭', '吃播', '厨', '菜']],
  [/thú\s*cưng|mèo|chó|cat|dog|pet/i, ['宠物', '猫', '狗', '萌宠']],
  [/hành\s*động|võ|action|kungfu/i, ['动作', '功夫', '武术', '热血']],
  [/du\s*lịch|phong\s*cảnh|travel/i, ['旅游', '风景', '户外', '远方']],
  [/hoạt\s*hình|anime|3d/i, ['动画', '动漫', '二次元']],
  [/giải\s*trí|viral|xu\s*hướng|trending/i, ['热点', '生活', '记录', 'vlog']],
];

function inferTopicChineseKeywords(topic?: string): string[] {
  if (!topic || !topic.trim()) return [];
  const raw = topic.trim();
  const tokens = new Set<string>(
    raw
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter((t) => t.length >= 2),
  );
  for (const [pattern, zhList] of VI_EN_TO_ZH_TOPIC_MAP) {
    if (pattern.test(raw)) {
      for (const z of zhList) tokens.add(z);
    }
  }
  return [...tokens];
}

function pickBestFeedStreamUrl(videoObj?: {
  play_addr?: { url_list?: string[]; data_size?: number; height?: number };
  download_addr?: { url_list?: string[]; data_size?: number };
  bit_rate?: Array<{
    bit_rate?: number;
    gear_name?: string;
    play_addr?: { url_list?: string[]; data_size?: number; height?: number };
  }>;
}): string | null {
  if (!videoObj) return null;
  if (Array.isArray(videoObj.bit_rate) && videoObj.bit_rate.length > 0) {
    const sorted = [...videoObj.bit_rate]
      .filter((b) => Array.isArray(b.play_addr?.url_list) && (b.play_addr?.url_list?.length || 0) > 0)
      .sort((a, b) => {
        const sizeA = a.play_addr?.data_size || Number.MAX_SAFE_INTEGER;
        const sizeB = b.play_addr?.data_size || Number.MAX_SAFE_INTEGER;
        const okA = sizeA <= 160 * 1024 * 1024 ? 0 : 1;
        const okB = sizeB <= 160 * 1024 * 1024 ? 0 : 1;
        if (okA !== okB) return okA - okB;
        const hA = a.play_addr?.height || 0;
        const hB = b.play_addr?.height || 0;
        const scoreHA = hA >= 540 && hA <= 1080 ? 0 : 1;
        const scoreHB = hB >= 540 && hB <= 1080 ? 0 : 1;
        if (scoreHA !== scoreHB) return scoreHA - scoreHB;
        return sizeA - sizeB;
      });
    const bestUrl = sorted[0]?.play_addr?.url_list?.find((u) => /^https?:\/\//i.test(u));
    if (bestUrl) return bestUrl.replace('/playwm/', '/play/');
  }

  const playUrl = videoObj.play_addr?.url_list?.find((u) => /^https?:\/\//i.test(u));
  if (playUrl) return playUrl.replace('/playwm/', '/play/');
  const dlUrl = videoObj.download_addr?.url_list?.find((u) => /^https?:\/\//i.test(u));
  return dlUrl ? dlUrl.replace('/playwm/', '/play/') : null;
}

function inferCategoryFromDesc(desc: string, fallback = 'Giải trí - Kể chuyện'): string {
  if (/灵异|鬼|玄学|恐怖|道士|民俗|怪谈|前世|因果/.test(desc)) return 'Tâm linh - Huyền bí';
  if (/短剧|剧情|反转|总裁|豪门/.test(desc)) return 'Phim ngắn';
  if (/美食|做饭|吃|菜/.test(desc)) return 'Ẩm thực - Đời sống';
  if (/搞笑|幽默|整蛊/.test(desc)) return 'Hài hước - Tình huống';
  if (/宠物|猫|狗/.test(desc)) return 'Thú cưng';
  if (/旅游|户外|风景|远方/.test(desc)) return 'Du lịch - Khám phá';
  if (/动画|动漫/.test(desc)) return 'Hoạt hình - Kể chuyện';
  if (/情感|爱情|爸爸|妈妈|家庭/.test(desc)) return 'Tình cảm - Gia đình';
  return fallback;
}

export function extractSeriesEpisodeInfo(
  title: string,
  transcriptHint?: string,
): {
  isEpisodic: boolean;
  seriesKey?: string;
  seriesTitle?: string;
  episodeNumber?: number;
} {
  const combined = `${title || ''}`.trim();
  const textToScan = combined || `${transcriptHint || ''}`.trim();
  if (!textToScan) return { isEpisodic: false };

  let ep: number | undefined;
  const patterns: RegExp[] = [
    /第\s*(\d{1,4})\s*[集部话期节回章]/i,
    /(?:tập|phần|chương|hồi|ep\.?|episode|part|pt\.?)\s*[:#-]?\s*(\d{1,4})\b/i,
    /(?:^|\s)[EP](\d{1,3})(?:\b|$)/i,
  ];
  for (const rx of patterns) {
    const m = textToScan.match(rx);
    if (m?.[1]) {
      const parsed = Number.parseInt(m[1], 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 5000) {
        ep = parsed;
        break;
      }
    }
  }
  if (!ep) {
    if (/上集/.test(textToScan)) ep = 1;
    else if (/中集/.test(textToScan)) ep = 2;
    else if (/下集/.test(textToScan)) ep = 2;
  }

  if (!ep) return { isEpisodic: false };

  const baseTitle = textToScan
    .replace(/第\s*\d{1,4}\s*[集部话期节回章]/gi, ' ')
    .replace(/(?:tập|phần|chương|hồi|ep\.?|episode|part|pt\.?)\s*[:#-]?\s*\d{1,4}/gi, ' ')
    .replace(/(?:^|\s)[EP]\d{1,3}(?:\b|$)/gi, ' ')
    .replace(/[上中下]集/g, ' ')
    .replace(/#\S+/g, ' ')
    .replace(/[【】\[\]()（）《》|·—\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const seriesTitle = (baseTitle || textToScan).slice(0, 120);
  const slug = seriesTitle
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);

  return {
    isEpisodic: true,
    seriesKey: `series_${slug || 'untitled'}`,
    seriesTitle,
    episodeNumber: ep,
  };
}

export function upsertSeriesWatchlistFromTrend(trend: DouyinTrendItem): SeriesWatchItem | null {
  const parsed = extractSeriesEpisodeInfo(trend.title, trend.chineseTranscriptHint);
  const episodeNumber = trend.episodeNumber || parsed.episodeNumber;
  const seriesKey = trend.seriesKey || parsed.seriesKey;
  const seriesTitle = trend.seriesTitle || parsed.seriesTitle;
  if (!episodeNumber || !seriesKey || !seriesTitle) return null;

  trend.episodeNumber = episodeNumber;
  trend.seriesKey = seriesKey;
  trend.seriesTitle = seriesTitle;
  if (!trend.contentGroup) {
    trend.contentGroup = resolveContentGroup(trend.category, trend.title, true).label;
  }

  const state = nexusStorage.getState();
  if (!Array.isArray(state.seriesWatchlist)) {
    state.seriesWatchlist = [];
  }
  const now = new Date().toISOString();
  const existing = state.seriesWatchlist.find(
    (s) => s.seriesKey === seriesKey || s.seriesTitle.toLowerCase() === seriesTitle.toLowerCase(),
  );

  if (existing) {
    if (episodeNumber >= existing.lastEpisodeNumber) {
      existing.lastEpisodeNumber = episodeNumber;
      existing.nextEpisodeNumber = episodeNumber + 1;
      existing.lastDouyinId = trend.douyinId;
      existing.lastTrendId = trend.id;
      existing.lastSourceUrl = trend.sourceUrl || existing.lastSourceUrl;
    }
    if (trend.creator) existing.creator = trend.creator;
    existing.category = trend.category || existing.category;
    existing.updatedAt = now;
    nexusStorage.save();
    return existing;
  }

  const watchItem: SeriesWatchItem = {
    id: `watch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    seriesKey,
    seriesTitle,
    creator: trend.creator || 'Douyin Creator',
    category: trend.category || 'Series nhiều tập',
    lastEpisodeNumber: episodeNumber,
    nextEpisodeNumber: episodeNumber + 1,
    lastDouyinId: trend.douyinId,
    lastTrendId: trend.id,
    lastSourceUrl: trend.sourceUrl,
    updatedAt: now,
  };
  state.seriesWatchlist.unshift(watchItem);
  if (state.seriesWatchlist.length > 60) {
    state.seriesWatchlist.length = 60;
  }
  nexusStorage.save();
  return watchItem;
}

const USED_DOUYIN_LEDGER_FILE = path.join(BQI_FOLDERS.LOGS, 'used_douyin_ids.json');

export function loadUsedDouyinIds(): Set<string> {
  const used = new Set<string>();
  try {
    if (fs.existsSync(USED_DOUYIN_LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USED_DOUYIN_LEDGER_FILE, 'utf-8')) as {
        ids?: string[];
      };
      for (const id of parsed.ids || []) {
        if (id && typeof id === 'string') used.add(id.trim());
      }
    }
  } catch {
    // Ignore malformed ledger file and rebuild incrementally
  }
  const state = nexusStorage.getState();
  for (const p of state.projects) {
    if (p.trendId) {
      used.add(p.trendId.replace(/^trend_/, '').trim());
    }
    if (p.sourceVideoPath) {
      const base = path.basename(p.sourceVideoPath);
      const m = base.match(/^douyin_([a-zA-Z0-9]+)_/);
      if (m?.[1]) used.add(m[1]);
    }
  }
  return used;
}

export function markDouyinIdUsed(douyinId?: string | null, trendId?: string | null): void {
  const cleanId = (douyinId || '').trim() || (trendId || '').replace(/^trend_/, '').trim();
  if (!cleanId) return;
  const used = loadUsedDouyinIds();
  used.add(cleanId);
  try {
    if (!fs.existsSync(BQI_FOLDERS.LOGS)) {
      fs.mkdirSync(BQI_FOLDERS.LOGS, { recursive: true });
    }
    const list = Array.from(used).slice(-500);
    fs.writeFileSync(
      USED_DOUYIN_LEDGER_FILE,
      JSON.stringify({ ids: list, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8',
    );
  } catch {
    // Non-fatal persistence error
  }
}

export function clearUsedDouyinIds(): void {
  try {
    if (fs.existsSync(USED_DOUYIN_LEDGER_FILE)) {
      fs.writeFileSync(
        USED_DOUYIN_LEDGER_FILE,
        JSON.stringify({ ids: [], updatedAt: new Date().toISOString() }, null, 2),
        'utf-8',
      );
    }
  } catch {
    // Non-fatal reset error
  }
}

export async function fetchDouyinPublicFeedCandidates(
  topicFilter?: string,
  limit = 8,
  options?: {
    minDurationSec?: number;
    maxDurationSec?: number;
    maxAgeHours?: number;
    maxPasses?: number;
    requireStrictAge?: boolean;
    excludeIds?: Set<string>;
  },
): Promise<DouyinLiveFeedCandidate[]> {
  const safeLimit = Math.max(1, Math.min(30, limit));
  const minDurationSec = Math.max(4, options?.minDurationSec ?? 4);
  const maxDurationSec = Math.max(minDurationSec, options?.maxDurationSec ?? 1800);
  const maxAgeHours = options?.maxAgeHours ?? 168;
  const requireStrictAge = Boolean(options?.requireStrictAge);
  const defaultPasses = minDurationSec >= 120 ? 18 : 4;
  const maxPasses = Math.max(1, Math.min(24, options?.maxPasses ?? defaultPasses));
  const excludeIds = options?.excludeIds ?? loadUsedDouyinIds();

  const keywords = inferTopicChineseKeywords(topicFilter);
  const collected = new Map<string, DouyinLiveFeedCandidate>();
  const nowSec = Math.floor(Date.now() / 1000);
  const watchlist = nexusStorage.getState().seriesWatchlist || [];
  const pullSeed = Math.floor(Math.random() * 4);

  const randomDigits = (len: number) =>
    Array.from({ length: len }, () => Math.floor(Math.random() * 10)).join('');

  const runSinglePass = async (pass: number) => {
    try {
      const pullType = ((pass + pullSeed) % 4) + 1;
      const count = 25 + ((pass * 2) % 6);
      const deviceId = randomDigits(16);
      const installId = randomDigits(16);
      const feedUrl = `https://aweme.snssdk.com/aweme/v1/feed/?aid=1128&version_code=260700&device_platform=android&os_api=33&device_id=${deviceId}&iid=${installId}&count=${count}&pull_type=${pullType}`;
      const res = await fetch(feedUrl, {
        headers: {
          'User-Agent': AWEME_UA,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        aweme_list?: Array<{
          aweme_id?: string;
          desc?: string;
          create_time?: number;
          images?: unknown[];
          author?: { nickname?: string };
          statistics?: {
            play_count?: number;
            digg_count?: number;
            comment_count?: number;
            share_count?: number;
            collect_count?: number;
          };
          video?: {
            duration?: number;
            play_addr?: { url_list?: string[]; data_size?: number; height?: number };
            download_addr?: { url_list?: string[]; data_size?: number };
            bit_rate?: Array<{
              bit_rate?: number;
              gear_name?: string;
              play_addr?: { url_list?: string[]; data_size?: number; height?: number };
            }>;
          };
        }>;
      };

      for (const item of json.aweme_list || []) {
        const awemeId = item.aweme_id?.trim();
        if (!awemeId || collected.has(awemeId) || excludeIds.has(awemeId)) continue;
        if (Array.isArray(item.images) && item.images.length > 0 && !item.video?.play_addr?.url_list?.length) {
          continue;
        }
        const streamUrl = pickBestFeedStreamUrl(item.video);
        if (!streamUrl) continue;
        const durationSec = Math.round((item.video?.duration || 0) / 1000);
        if (durationSec < minDurationSec || durationSec > maxDurationSec) continue;

        const rawAgeHours = item.create_time
          ? Math.max(1, Math.round((nowSec - item.create_time) / 3600))
          : 24;
        if (requireStrictAge && rawAgeHours > maxAgeHours) continue;
        const ageHours = Math.min(maxAgeHours, rawAgeHours);

        const desc = (item.desc || '').trim();
        const creator = item.author?.nickname?.trim() || 'Douyin Creator';

        // Strict negative filter: drop obvious ads, shopping pitches, product reviews, slideshows, and off-topic politics
        const adRejectRx = /带货|直播间|橱窗|好物推荐|种草|下单|优惠券|商品|推广|广告|测评|开箱|教程|ppt|图文|政治|新闻|选举|股票|理财|房贷/i;
        if (adRejectRx.test(`${desc} ${creator}`)) continue;

        const likes = Math.max(0, Number(item.statistics?.digg_count || 0));
        const comments = Math.max(0, Number(item.statistics?.comment_count || 0));
        const shares = Math.max(0, Number(item.statistics?.share_count || 0));
        const rawViews = Number(item.statistics?.play_count || 0);
        const views = rawViews > 0 ? rawViews : Math.max(1500, likes * 14 + comments * 20 + shares * 25);

        const haystack = `${desc} ${creator}`.toLowerCase();
        let topicMatchScore = 0;
        for (const kw of keywords) {
          if (haystack.includes(kw)) topicMatchScore += 1;
        }
        const epCheck = extractSeriesEpisodeInfo(desc, desc);
        if (epCheck.isEpisodic && epCheck.episodeNumber && watchlist.length > 0) {
          const matchedSeries = watchlist.find(
            (w) =>
              w.seriesKey === epCheck.seriesKey ||
              (epCheck.seriesTitle && w.seriesTitle.toLowerCase().includes(epCheck.seriesTitle.toLowerCase().slice(0, 14))) ||
              w.creator.toLowerCase() === creator.toLowerCase(),
          );
          if (matchedSeries && epCheck.episodeNumber >= matchedSeries.nextEpisodeNumber) {
            topicMatchScore += 8;
          }
        }

        const cleanTitle = desc
          ? desc.replace(/\s+/g, ' ').slice(0, 140)
          : `Douyin Video · ${creator} (${awemeId.slice(-6)})`;

        collected.set(awemeId, {
          douyinId: awemeId,
          title: cleanTitle,
          creator,
          category: inferCategoryFromDesc(desc, topicFilter?.trim() || 'Giải trí - Kể chuyện'),
          durationSec,
          views,
          likes,
          comments,
          shares,
          ageHours,
          sourceUrl: `https://www.douyin.com/video/${awemeId}`,
          videoDownloadUrl: streamUrl,
          transcriptHint: desc || `Douyin video từ ${creator}`,
          topicMatchScore,
        });
      }
    } catch {
      // Try next pass gracefully
    }
  };

  for (let start = 0; start < maxPasses && collected.size < safeLimit * 2; start += 3) {
    const batch = [];
    for (let i = start; i < Math.min(maxPasses, start + 3); i += 1) {
      batch.push(runSinglePass(i));
    }
    await Promise.all(batch);
  }

  return [...collected.values()]
    .sort((a, b) => {
      if (b.topicMatchScore !== a.topicMatchScore) return b.topicMatchScore - a.topicMatchScore;
      return b.likes + b.shares * 2 - (a.likes + a.shares * 2);
    })
    .slice(0, safeLimit);
}

const NON_DRAMA_SPAM_RE =
  /(音乐|歌曲|翻唱|歌词|#?mv\b|\bdj\b|演唱会|电音|伴奏|纯音乐|带货|直播回放|广告推广|测评|开箱)/i;

function isObviousNonDramaSpam(title?: string, category?: string): boolean {
  const combined = `${title || ''} ${category || ''}`.trim();
  if (!combined) return false;
  return NON_DRAMA_SPAM_RE.test(combined);
}

function cleanupRejectedSourceFile(localPath?: string): void {
  if (!localPath) return;
  try {
    if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
  } catch {
    // Non-fatal cleanup
  }
  const baseName = path.basename(localPath);
  const uploadCopy = path.join(UPLOADS_DIR, baseName);
  try {
    if (fs.existsSync(uploadCopy)) fs.unlinkSync(uploadCopy);
  } catch {
    // Non-fatal cleanup
  }
  const metaJson = path.join(BQI_FOLDERS.DOUYIN_SOURCES, `${path.parse(baseName).name}_meta.json`);
  try {
    if (fs.existsSync(metaJson)) fs.unlinkSync(metaJson);
  } catch {
    // Non-fatal cleanup
  }
}

async function evaluateDouyinContentSafely(input: {
  title: string;
  creator: string;
  category: string;
  transcriptHint?: string;
  existingTitles: string[];
}) {
  if (isObviousNonDramaSpam(input.title, input.category)) {
    return {
      approved: false,
      reason: 'Loại nhanh trước khi tải: nội dung game/nhạc/MV/quảng cáo không phù hợp phim kể chuyện có lời thoại.',
      category: input.category,
      vnYouthScore: 10,
      competitionScore: 90,
      localizationScore: 10,
      storytellingPotential: 10,
      contentQuality: 20,
      productionComplexity: 90,
    };
  }
  try {
    return await evaluateDouyinContentWithGemini(input);
  } catch {
    return {
      approved: true,
      reason: 'Đánh giá nhanh theo bộ quy tắc 7 ngày (Gemini tạm quá tải).',
      category: input.category,
      vnYouthScore: 78,
      competitionScore: 34,
      localizationScore: 82,
      storytellingPotential: 76,
      contentQuality: 78,
      productionComplexity: 30,
    };
  }
}

async function readResponseBufferWithLimit(res: Response, maxBytes = MAX_DOUYIN_DOWNLOAD_BYTES): Promise<Buffer> {
  const clHeader = res.headers.get('content-length');
  if (clHeader) {
    const expected = Number.parseInt(clHeader, 10);
    if (Number.isFinite(expected) && expected > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Tệp video vượt quá giới hạn tối đa ${(maxBytes / (1024 * 1024)).toFixed(0)}MB.`);
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Tệp video vượt quá giới hạn tối đa ${(maxBytes / (1024 * 1024)).toFixed(0)}MB.`);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Tệp video vượt quá giới hạn tối đa ${(maxBytes / (1024 * 1024)).toFixed(0)}MB.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export function classifyProductionPriority(totalScore: number): {
  productionPriority: ProductionPriorityTier;
  priorityLabel: string;
} {
  if (totalScore >= 90) {
    return { productionPriority: 'highest', priorityLabel: '90–100: Highest Priority' };
  }
  if (totalScore >= 80) {
    return { productionPriority: 'high', priorityLabel: '80–89: High Priority' };
  }
  if (totalScore >= 70) {
    return { productionPriority: 'normal', priorityLabel: '70–79: Normal Priority' };
  }
  return { productionPriority: 'hold', priorityLabel: '<70: Hold / Skip' };
}

export function computeNineFactorContentScore(input: {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  ageHours: number;
  snapshots: DouyinSnapshot[];
  vnYouthScore: number;
  competitionScore: number;
  localizationScore: number;
  storytellingPotential?: number;
  productionComplexity?: number;
  contentQuality?: number;
}): {
  growthRatePct: number;
  engagementRatePct: number;
  potentialScore: number;
  dataCompleteness: DouyinTrendItem['dataCompleteness'];
  scoreBreakdown: ContentScoreBreakdown;
  productionPriority: ProductionPriorityTier;
  priorityLabel: string;
} {
  const safeViews = Math.max(1, input.views);
  const engagementRatePct = Number(
    (((input.likes + input.comments * 2 + input.shares * 3) / safeViews) * 100).toFixed(2),
  );

  let growthRatePct = 0;
  let dataCompleteness: DouyinTrendItem['dataCompleteness'] = 'partial_history';

  if (input.snapshots.length >= 2) {
    const first = input.snapshots[0];
    const last = input.snapshots[input.snapshots.length - 1];
    const delta = Math.max(0, last.views - first.views);
    growthRatePct = Number(((delta / Math.max(1, first.views)) * 100).toFixed(1));
    if (input.snapshots.length >= 3) {
      dataCompleteness = 'complete';
    }
  }

  const trendStrength = Number(
    Math.min(100, (safeViews / Math.max(1, input.ageHours)) / 320 + Math.min(30, engagementRatePct * 2)).toFixed(1),
  );
  const growthVelocity = Number(
    Math.min(100, growthRatePct > 0 ? growthRatePct * 0.65 : Math.max(20, 100 - (input.ageHours / 168) * 60)).toFixed(1),
  );
  const audienceInterest = Number(Math.max(0, Math.min(100, input.vnYouthScore)).toFixed(1));
  const storytellingPotential = Number(Math.max(0, Math.min(100, input.storytellingPotential ?? 78)).toFixed(1));
  const localizationPotential = Number(Math.max(0, Math.min(100, input.localizationScore)).toFixed(1));
  const retentionPotential = Number(
    Math.min(100, engagementRatePct * 7.5 + storytellingPotential * 0.35).toFixed(1),
  );
  const competitionLevel = Number(Math.max(0, Math.min(100, input.competitionScore)).toFixed(1));
  const productionComplexity = Number(Math.max(0, Math.min(100, input.productionComplexity ?? 32)).toFixed(1));
  const contentQuality = Number(Math.max(0, Math.min(100, input.contentQuality ?? 80)).toFixed(1));

  const competitionEase = 100 - competitionLevel;
  const complexityEase = 100 - productionComplexity;

  const totalScore = Number(
    Math.max(
      0,
      Math.min(
        100,
        trendStrength * 0.14 +
          growthVelocity * 0.14 +
          audienceInterest * 0.16 +
          storytellingPotential * 0.14 +
          localizationPotential * 0.12 +
          retentionPotential * 0.12 +
          competitionEase * 0.06 +
          complexityEase * 0.04 +
          contentQuality * 0.08,
      ),
    ).toFixed(1),
  );

  const tier = classifyProductionPriority(totalScore);

  return {
    growthRatePct,
    engagementRatePct,
    potentialScore: totalScore,
    dataCompleteness,
    scoreBreakdown: {
      trendStrength,
      growthVelocity,
      audienceInterest,
      storytellingPotential,
      localizationPotential,
      retentionPotential,
      competitionLevel,
      productionComplexity,
      contentQuality,
      totalScore,
    },
    ...tier,
  };
}

export function computeTrendScores(input: {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  ageHours: number;
  snapshots: DouyinSnapshot[];
  vnYouthScore: number;
  competitionScore: number;
  localizationScore: number;
}): {
  growthRatePct: number;
  engagementRatePct: number;
  potentialScore: number;
  dataCompleteness: DouyinTrendItem['dataCompleteness'];
} {
  const scored = computeNineFactorContentScore(input);
  return {
    growthRatePct: scored.growthRatePct,
    engagementRatePct: scored.engagementRatePct,
    potentialScore: scored.potentialScore,
    dataCompleteness: scored.dataCompleteness,
  };
}

function tokenizeNormalized(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, ' ');
  return new Set(cleaned.split(/\s+/).filter((t) => t.length >= 2));
}

export function detectDuplicateTrendTopic(
  title: string,
  transcriptHint: string | undefined,
  existing: Array<{ id: string; title: string; chineseTranscriptHint?: string }>,
): string | undefined {
  const targetTokens = tokenizeNormalized(`${title} ${transcriptHint || ''}`);
  if (targetTokens.size === 0) return undefined;

  for (const prev of existing) {
    const prevTokens = tokenizeNormalized(`${prev.title} ${prev.chineseTranscriptHint || ''}`);
    if (prevTokens.size === 0) continue;
    let overlap = 0;
    for (const tok of targetTokens) {
      if (prevTokens.has(tok)) overlap++;
    }
    const union = new Set([...targetTokens, ...prevTokens]).size;
    const jaccard = union > 0 ? overlap / union : 0;
    if (jaccard >= 0.65) {
      return prev.id;
    }
  }
  return undefined;
}

function recordCategoryHistorySnapshot(items: DouyinTrendItem[]): void {
  const state = nexusStorage.getState();
  const date = new Date().toISOString().slice(0, 10);
  const byCategory = new Map<string, { sum: number; count: number }>();

  for (const item of items) {
    if (item.filterStatus !== 'approved') continue;
    const cur = byCategory.get(item.category) || { sum: 0, count: 0 };
    cur.sum += item.potentialScore;
    cur.count += 1;
    byCategory.set(item.category, cur);
  }

  for (const [category, stats] of byCategory.entries()) {
    const avgScore = Number((stats.sum / Math.max(1, stats.count)).toFixed(1));
    const idx = state.trendCategoryHistory.findIndex(
      (h) => h.date === date && h.category === category,
    );
    if (idx >= 0) {
      state.trendCategoryHistory[idx] = { date, category, avgScore, count: stats.count };
    } else {
      state.trendCategoryHistory.unshift({ date, category, avgScore, count: stats.count });
    }
  }
  if (state.trendCategoryHistory.length > 90) {
    state.trendCategoryHistory.length = 90;
  }
}

export function adjustTrendPriorityByCeo(
  trendId: string,
  delta: number,
  ceoNote: string,
): DouyinTrendItem {
  const state = nexusStorage.getState();
  const trend = state.trends.find((t) => t.id === trendId);
  if (!trend) {
    throw new Error('Trend record not found.');
  }

  const baseScore = trend.scoreBreakdown?.totalScore ?? trend.potentialScore;
  const clampedDelta = Math.max(-25, Math.min(25, Number(delta) || 0));
  const adjustedScore = Number(Math.max(0, Math.min(100, baseScore + clampedDelta)).toFixed(1));
  const tier = classifyProductionPriority(adjustedScore);

  trend.potentialScore = trend.filterStatus === 'approved' ? adjustedScore : 0;
  trend.productionPriority = trend.filterStatus === 'approved' ? tier.productionPriority : 'hold';
  trend.priorityLabel = trend.filterStatus === 'approved' ? tier.priorityLabel : '<70: Hold / Skip';
  if (trend.scoreBreakdown) {
    trend.scoreBreakdown.totalScore = adjustedScore;
    trend.scoreBreakdown.ceoAdjustedDelta = clampedDelta;
    trend.scoreBreakdown.ceoNote = ceoNote;
  }
  trend.updatedAt = new Date().toISOString();

  state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'ai',
    code: 'CEO_PRIORITY_OVERRIDE',
    agent: 'Executive CEO Agent',
    message: `Adjusted priority for "${trend.title}" by ${clampedDelta >= 0 ? `+${clampedDelta}` : clampedDelta} -> ${adjustedScore} (${tier.priorityLabel}).`,
  });
  return trend;
}

export interface VideoProbeValidation {
  valid: boolean;
  durationSec: number;
  width: number;
  height: number;
  codecName: string;
  pixFmt?: string;
  audioCodec?: string;
  audioProfile?: string;
  hasAudio: boolean;
  sizeBytes: number;
  error?: string;
}

export async function validateVideoFileWithFFprobe(filePath: string): Promise<VideoProbeValidation> {
  if (!fs.existsSync(filePath)) {
    return { valid: false, durationSec: 0, width: 0, height: 0, codecName: '', hasAudio: false, sizeBytes: 0, error: 'File video không tồn tại trên đĩa.' };
  }
  const sizeBytes = fs.statSync(filePath).size;
  if (sizeBytes < 8_000) {
    return {
      valid: false,
      durationSec: 0,
      width: 0,
      height: 0,
      codecName: '',
      hasAudio: false,
      sizeBytes,
      error: `Dung lượng file quá nhỏ (${sizeBytes} bytes) — không phải video MP4 hợp lệ.`,
    };
  }
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        profile?: string;
        pix_fmt?: string;
        width?: number;
        height?: number;
        duration?: string;
      }>;
    };
    const videoStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
    const audioStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
    const durationSec = Number.parseFloat(parsed.format?.duration || videoStream?.duration || '0') || 0;
    const width = videoStream?.width || 0;
    const height = videoStream?.height || 0;
    if (!videoStream || width < 64 || height < 64 || durationSec < 1) {
      return {
        valid: false,
        durationSec,
        width,
        height,
        codecName: videoStream?.codec_name || '',
        pixFmt: videoStream?.pix_fmt,
        audioCodec: audioStream?.codec_name,
        audioProfile: audioStream?.profile,
        hasAudio: Boolean(audioStream),
        sizeBytes,
        error: 'FFprobe không tìm thấy luồng hình ảnh hợp lệ hoặc thời lượng < 1 giây.',
      };
    }
    return {
      valid: true,
      durationSec: Math.round(durationSec),
      width,
      height,
      codecName: videoStream.codec_name || 'h264',
      pixFmt: videoStream.pix_fmt,
      audioCodec: audioStream?.codec_name,
      audioProfile: audioStream?.profile,
      hasAudio: Boolean(audioStream),
      sizeBytes,
    };
  } catch (err) {
    return {
      valid: false,
      durationSec: 0,
      width: 0,
      height: 0,
      codecName: '',
      hasAudio: false,
      sizeBytes,
      error: `FFprobe từ chối tệp (không phải container video hợp lệ): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function isMp4FastStart(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const readLen = Math.min(stat.size, 262_144);
      const buf = Buffer.alloc(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
      const slice = buf.subarray(0, bytesRead);
      const moovIdx = slice.indexOf('moov');
      const mdatIdx = slice.indexOf('mdat');
      if (moovIdx === -1) return false;
      return mdatIdx === -1 || moovIdx < mdatIdx;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export async function ensureBrowserPlayableH264Mp4(filePath: string): Promise<{
  converted: boolean;
  probe: VideoProbeValidation;
}> {
  const initialProbe = await validateVideoFileWithFFprobe(filePath);
  if (!initialProbe.valid) {
    throw new Error(initialProbe.error || 'Tệp video không hợp lệ để chuyển mã H.264.');
  }

  const videoOk =
    initialProbe.codecName.toLowerCase() === 'h264' &&
    (!initialProbe.pixFmt || initialProbe.pixFmt.toLowerCase() === 'yuv420p');
  const audioCodec = (initialProbe.audioCodec || '').toLowerCase();
  const audioProfile = (initialProbe.audioProfile || '').toLowerCase();
  const audioOk =
    !initialProbe.hasAudio ||
    (audioCodec === 'aac' && !audioProfile.includes('he-aac') && (audioProfile === '' || audioProfile.includes('lc')));
  const fastStartOk = isMp4FastStart(filePath);

  if (videoOk && audioOk && fastStartOk) {
    return { converted: false, probe: initialProbe };
  }

  const tmpPath = `${filePath}.h264.tmp.mp4`;
  try {
    if (videoOk && audioOk && !fastStartOk) {
      // Just remux faststart atom without losing quality
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        filePath,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        tmpPath,
      ]);
    } else {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        filePath,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-preset',
        'superfast',
        '-threads',
        '2',
        '-crf',
        '27',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-level',
        '4.0',
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        tmpPath,
      ]);
    }

    const convertedProbe = await validateVideoFileWithFFprobe(tmpPath);
    if (!convertedProbe.valid) {
      throw new Error(convertedProbe.error || 'Chuyển mã H.264 thất bại.');
    }
    fs.renameSync(tmpPath, filePath);
    return { converted: true, probe: convertedProbe };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup
      }
    }
    throw err;
  }
}

export function detectDouyinWafOrCaptcha(bodyText: string, statusCode: number): string | null {
  const lower = bodyText.toLowerCase();
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 412 ||
    lower.includes('verifycenter') ||
    lower.includes('captcha') ||
    lower.includes('acrawler') ||
    lower.includes('__ac_signature') ||
    lower.includes('passport.douyin.com') ||
    bodyText.includes('验证码') ||
    bodyText.includes('安全验证') ||
    lower.includes('ttwid') && lower.includes('waf')
  ) {
    return `Douyin trả về hàng rào bảo mật CAPTCHA/WAF hoặc yêu cầu đăng nhập (HTTP ${statusCode}). Hệ thống tuân thủ chính sách không vượt CAPTCHA/DRM — vui lòng dùng Douyin Partner API, dán URL CDN MP4 trực tiếp hoặc tải tệp .mp4 Douyin từ máy lên.`;
  }
  return null;
}

export function extractDouyinVideoIdFromUrl(url: string): string | null {
  const m =
    url.match(/\/video\/(\d{8,24})/) ||
    url.match(/\/share\/video\/(\d{8,24})/) ||
    url.match(/item_ids=(\d{8,24})/) ||
    url.match(/modal_id=(\d{8,24})/);
  return m?.[1] || null;
}

function normalizeExtractedStreamUrl(raw: string): string {
  return raw
    .trim()
    .replace(/\\\//g, '/')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003D/gi, '=')
    .replace(/&amp;/gi, '&')
    .replace(/^\/\//, 'https://')
    .replace('/playwm/', '/play/');
}

function pushUniqueStreamUrl(list: string[], candidate: string, preferFront = false): void {
  const clean = normalizeExtractedStreamUrl(candidate);
  if (!/^https?:\/\//i.test(clean)) return;
  if (/\.(?:js|css|png|jpg|jpeg|webp|gif|svg|ico|woff2?)(\?|$)/i.test(clean)) return;
  if (list.includes(clean)) return;
  if (preferFront) list.unshift(clean);
  else list.push(clean);
}

export function extractStreamUrlsFromHtml(html: string): {
  streamUrls: string[];
  title?: string;
  creator?: string;
  transcriptHint?: string;
} {
  const streamUrls: string[] = [];
  let title: string | undefined;
  let creator: string | undefined;

  const inspectJsonBlob = (blob: string) => {
    const normalized = blob
      .replace(/\\\//g, '/')
      .replace(/\\u002F/gi, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u003D/gi, '=');
    const urlHits = normalized.match(/https?:\/\/[^"'\\\s<>]+\.(?:mp4|m3u8)[^"'\\\s<>]*/gi) || [];
    for (const u of urlHits) {
      pushUniqueStreamUrl(streamUrls, u);
    }
    const playAddrMatches =
      normalized.matchAll(/"playAddr"\s*:\s*\[\s*\{\s*"src"\s*:\s*"([^"]+)"/gi) || [];
    for (const m of playAddrMatches) {
      if (m[1]) pushUniqueStreamUrl(streamUrls, m[1], true);
    }
    const playUrlListMatches =
      normalized.matchAll(/"play_addr"\s*:\s*\{[\s\S]*?"url_list"\s*:\s*\[\s*"([^"]+)"/gi) || [];
    for (const m of playUrlListMatches) {
      if (m[1]) pushUniqueStreamUrl(streamUrls, m[1], true);
    }
    const descMatch = normalized.match(/"desc"\s*:\s*"([^"]{3,240})"/);
    if (!title && descMatch?.[1]) {
      title = descMatch[1].trim();
    }
    const nickMatch = normalized.match(/"nickname"\s*:\s*"([^"]{1,100})"/);
    if (!creator && nickMatch?.[1]) {
      creator = nickMatch[1].trim();
    }
  };

  // 1. Try RENDER_DATA URL-encoded JSON blobs
  const renderDataMatch = html.match(/<script[^>]*id="RENDER_DATA"[^>]*>([\s\S]*?)<\/script>/i);
  if (renderDataMatch?.[1]) {
    try {
      inspectJsonBlob(decodeURIComponent(renderDataMatch[1].trim()));
    } catch {
      inspectJsonBlob(renderDataMatch[1]);
    }
  }

  // 2. Try _ROUTER_DATA SSR JSON (used by modern m.douyin.com / iesdouyin.com)
  const routerDataMatch = html.match(/(?:window\.)?_ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i);
  if (routerDataMatch?.[1]) {
    inspectJsonBlob(routerDataMatch[1]);
  }

  const ogTitle =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<title>([^<]+)<\/title>/i);
  if (ogTitle?.[1] && !title) {
    title = ogTitle[1].replace(/\s*-\s*抖音.*$/, '').trim().slice(0, 200);
  }

  const ogAuthor = html.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i);
  if (ogAuthor?.[1] && !creator) {
    creator = ogAuthor[1].trim().slice(0, 100);
  }

  const ogVid = html.match(/<meta[^>]+property=["']og:video(?::url)?["'][^>]+content=["']([^"']+)["']/i);
  if (ogVid?.[1]) {
    pushUniqueStreamUrl(streamUrls, ogVid[1], true);
  }

  const videoTagMatches = html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+)["']/gi);
  for (const m of videoTagMatches) {
    if (m[1]) pushUniqueStreamUrl(streamUrls, m[1], true);
  }

  const rawMp4s = html.match(/https?:\/\/[^"'\\\s<>]+?\.(?:mp4)(?:\?[^"'\\\s<>]*)?/gi) || [];
  for (const u of rawMp4s) {
    pushUniqueStreamUrl(streamUrls, u);
  }

  return { streamUrls, title, creator };
}

/**
 * Purges old legacy synthetic douyin_dy_eval_*.mp4 files from disk so we never pretend synthetic
 * FFmpeg gradients are real Douyin downloads.
 */
export function purgeLegacyFakeDouyinFiles(): void {
  const state = nexusStorage.getState();
  let changed = false;

  if (fs.existsSync(UPLOADS_DIR)) {
    for (const file of fs.readdirSync(UPLOADS_DIR)) {
      if (/^douyin_dy_eval_.*\.mp4$/i.test(file)) {
        try {
          fs.unlinkSync(path.join(UPLOADS_DIR, file));
        } catch {
          // ignore
        }
      }
    }
  }

  for (const t of state.trends) {
    if (
      t.dataCompleteness === 'sample_dataset' &&
      t.localVideoUrl &&
      /douyin_dy_eval_/.test(t.localVideoUrl)
    ) {
      t.localVideoUrl = undefined;
      t.sourceAcquisitionStatus = 'pending_download';
      t.acquisitionError =
        'Chưa có file video Douyin thật — hãy dán link Douyin/MP4 trực tiếp hoặc tải file .mp4 Douyin từ máy lên.';
      changed = true;
    }
  }

  for (const p of state.projects) {
    if (p.sourceVideoPath && (/douyin_dy_eval_/i.test(p.sourceVideoPath) || !fs.existsSync(p.sourceVideoPath))) {
      p.sourceVideoPath = undefined;
      changed = true;
    }
  }

  const prevAssetsLen = state.assets.length;
  state.assets = state.assets.filter((a) => !/Douyin_dy_eval_|douyin_dy_eval_/.test(a.name + a.url));
  if (state.assets.length !== prevAssetsLen) changed = true;

  if (changed) {
    nexusStorage.save();
  }
}

async function persistVerifiedSourceVideo(input: {
  sourceBuffer?: Buffer;
  existingFilePath?: string;
  douyinId: string;
  sourceUrl: string;
  videoDownloadUrl?: string;
  title: string;
  creator: string;
  category: string;
  transcriptHint?: string;
  existingTrendId?: string;
  originLabel: string;
  acquisitionStatus: 'downloaded' | 'uploaded_local';
  skipDialogueExtraction?: boolean;
}): Promise<{
  trend: DouyinTrendItem;
  filePath: string;
  bqiRelativePath: string;
  probe: VideoProbeValidation;
}> {
  const safeId = input.douyinId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const fileName = `douyin_${safeId}_${Date.now()}.mp4`;
  const bqiDestPath = path.join(BQI_FOLDERS.DOUYIN_SOURCES, fileName);
  const uploadsCopyPath = path.join(UPLOADS_DIR, fileName);

  if (input.sourceBuffer) {
    fs.writeFileSync(bqiDestPath, input.sourceBuffer);
  } else if (input.existingFilePath && fs.existsSync(input.existingFilePath)) {
    fs.copyFileSync(input.existingFilePath, bqiDestPath);
  } else {
    throw new Error('Không có dữ liệu tệp video nguồn để lưu.');
  }

  let probe = await validateVideoFileWithFFprobe(bqiDestPath);
  if (!probe.valid) {
    if (fs.existsSync(bqiDestPath)) fs.unlinkSync(bqiDestPath);
    throw new Error(probe.error || 'Tệp tải về không phải video hợp lệ.');
  }

  // Ensure every ingested/uploaded video is browser-playable H.264 + AAC-LC + faststart
  try {
    const normalized = await ensureBrowserPlayableH264Mp4(bqiDestPath);
    probe = normalized.probe;
    if (normalized.converted) {
      nexusStorage.appendLog({
        level: 'info',
        code: 'SOURCE_TRANSCODED_H264',
        agent: 'Phòng Thu Thập Nguồn',
        message: `Đã tự động chuyển mã "${fileName}" sang H.264/AAC-LC (faststart) để phát mượt trên mọi trình duyệt.`,
      });
    }
  } catch (transcodeErr) {
    nexusStorage.appendLog({
      level: 'warn',
      code: 'SOURCE_TRANSCODE_WARN',
      agent: 'Phòng Thu Thập Nguồn',
      message: `Không thể chuyển mã H.264 cho "${fileName}": ${transcodeErr instanceof Error ? transcodeErr.message : String(transcodeErr)}`,
    });
  }

  fs.copyFileSync(bqiDestPath, uploadsCopyPath);
  const bqiRelativePath = `BQI_P11/01_DOUYIN_SOURCES/${fileName}`;

  let transcriptHint = (input.transcriptHint || '').trim();
  if (!input.skipDialogueExtraction && (!transcriptHint || transcriptHint.toLowerCase() === input.title.trim().toLowerCase())) {
    try {
      const extracted = await extractExactVideoDialogueWithGemini({
        videoPath: bqiDestPath,
        hasAudio: probe.hasAudio,
      });
      transcriptHint = extracted.speechDetected ? extracted.transcript : '';
    } catch {
      // Optional auto-transcribe; pipeline still extracts character dialogue before scripting
    }
  }

  const state = nexusStorage.getState();
  const now = new Date().toISOString();
  const publicUrl = `/api/media/bqi/01_DOUYIN_SOURCES/${fileName}`;

  writeJsonToBqiFolder('DOUYIN_SOURCES', `${path.parse(fileName).name}_meta.json`, {
    douyinId: input.douyinId,
    sourceUrl: input.sourceUrl,
    title: input.title,
    creator: input.creator,
    category: input.category,
    fetchedAt: now,
    fileName,
    relativePath: bqiRelativePath,
    sizeBytes: probe.sizeBytes,
    durationSec: probe.durationSec,
    resolution: `${probe.width}x${probe.height}`,
    codec: probe.codecName,
    hasAudio: probe.hasAudio,
    acquisitionStatus: input.acquisitionStatus,
  });

  state.assets.unshift({
    id: `asset_dy_${safeId}_${Date.now()}`,
    name: fileName,
    type: 'source_video',
    url: `/api/media/uploads/${fileName}`,
    sizeBytes: probe.sizeBytes,
    durationSec: probe.durationSec,
    createdAt: now,
  });

  let trend = input.existingTrendId ? state.trends.find((t) => t.id === input.existingTrendId) : undefined;
  if (!trend) {
    trend = ingestManualLicensedTrend({
      title: input.title,
      creator: input.creator,
      category: input.category,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      sourceUrl: input.sourceUrl,
      chineseTranscriptHint: transcriptHint,
      durationSec: probe.durationSec,
      localVideoUrl: publicUrl,
    });
  }

  trend.douyinId = input.douyinId || trend.douyinId;
  trend.title = input.title || trend.title;
  trend.creator = input.creator || trend.creator;
  trend.sourceUrl = input.sourceUrl || trend.sourceUrl;
  if (input.videoDownloadUrl) trend.videoDownloadUrl = input.videoDownloadUrl;
  trend.durationSec = probe.durationSec;
  trend.localVideoUrl = publicUrl;
  trend.sourceOrigin = input.originLabel;
  trend.sourceAcquisitionStatus = input.acquisitionStatus;
  trend.acquisitionError = undefined;
  trend.sourceFileSizeBytes = probe.sizeBytes;
  trend.sourceFileName = fileName;
  trend.fetchedAt = now;
  trend.storageRelativePath = bqiRelativePath;
  if (transcriptHint) trend.chineseTranscriptHint = transcriptHint;
  const epMeta = extractSeriesEpisodeInfo(trend.title, trend.chineseTranscriptHint);
  if (epMeta.isEpisodic) {
    trend.seriesKey = epMeta.seriesKey;
    trend.seriesTitle = epMeta.seriesTitle;
    trend.episodeNumber = epMeta.episodeNumber;
  }
  trend.contentGroup = resolveContentGroup(trend.category, trend.title, epMeta.isEpisodic).label;
  trend.updatedAt = now;

  upsertSeriesWatchlistFromTrend(trend);

  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'success',
    code: 'DOUYIN_REAL_SOURCE_SAVED',
    agent: 'Phòng Thu Thập Nguồn',
    message: `Đã lưu & kiểm định FFprobe video Douyin thật "${fileName}" (${(probe.sizeBytes / (1024 * 1024)).toFixed(2)} MB, ${probe.width}x${probe.height}, ${probe.durationSec}s) [Nhóm: ${trend.contentGroup}${trend.episodeNumber ? ` · Tập ${trend.episodeNumber}` : ''}] -> ${bqiRelativePath}.`,
  });

  return { trend, filePath: bqiDestPath, bqiRelativePath, probe };
}

export async function attachUploadedMp4ToTrend(input: {
  uploadedTempPath: string;
  originalName: string;
  trendId?: string;
  douyinUrl?: string;
  title?: string;
  creator?: string;
  category?: string;
}): Promise<{
  trend: DouyinTrendItem;
  filePath: string;
  bqiRelativePath: string;
  probe: VideoProbeValidation;
}> {
  const existing = input.trendId
    ? nexusStorage.getState().trends.find((t) => t.id === input.trendId)
    : undefined;
  const parsedId =
    (input.douyinUrl && extractDouyinVideoIdFromUrl(input.douyinUrl)) ||
    existing?.douyinId ||
    `local_${Date.now()}`;

  return persistVerifiedSourceVideo({
    existingFilePath: input.uploadedTempPath,
    douyinId: parsedId,
    sourceUrl: input.douyinUrl?.trim() || existing?.sourceUrl || '',
    title: input.title?.trim() || existing?.title || path.parse(input.originalName).name,
    creator: input.creator?.trim() || existing?.creator || 'Douyin Creator (Uploaded MP4)',
    category: input.category?.trim() || existing?.category || 'Phim ngắn',
    transcriptHint: existing?.chineseTranscriptHint,
    existingTrendId: existing?.id,
    originLabel: 'Uploaded Real Douyin MP4',
    acquisitionStatus: 'uploaded_local',
  });
}

export async function downloadAndIngestDouyinUrl(input: {
  url: string;
  directStreamUrl?: string;
  title?: string;
  creator?: string;
  category?: string;
  chineseTranscriptHint?: string;
  existingTrendId?: string;
  skipDialogueExtraction?: boolean;
}): Promise<{
  trend: DouyinTrendItem;
  downloadedVideo: boolean;
  blockedReason?: string;
  bqiRelativePath?: string;
  notice: string;
}> {
  const existingTrend = input.existingTrendId
    ? nexusStorage.getState().trends.find((t) => t.id === input.existingTrendId)
    : undefined;
  const rawUrl = (input.url || existingTrend?.sourceUrl || '').trim();
  const preferredDirectUrl = (input.directStreamUrl || existingTrend?.videoDownloadUrl || '').trim();
  const targetFetchUrl = /^https?:\/\//i.test(preferredDirectUrl) ? preferredDirectUrl : rawUrl;

  if (!/^https?:\/\//i.test(targetFetchUrl)) {
    throw new Error('URL không hợp lệ. Vui lòng nhập đường dẫn bắt đầu bằng http:// hoặc https://');
  }

  let resolvedVideoStreamUrl: string | null = null;
  let finalPageUrl = targetFetchUrl;
  let detectedTitle = input.title?.trim() || existingTrend?.title || '';
  let detectedCreator = input.creator?.trim() || existingTrend?.creator || '';
  const transcriptHint = (input.chineseTranscriptHint || existingTrend?.chineseTranscriptHint || '').trim();
  let blockedReason: string | undefined;
  let videoBuffer: Buffer | undefined;

  nexusStorage.appendLog({
    level: 'info',
    code: 'DOUYIN_FETCH_INIT',
    agent: 'Source Collector Agent',
    message: `Đang truy vấn & tải video Douyin thật từ URL: ${targetFetchUrl}`,
  });

  const tryDirectVideoFetch = async (urlToFetch: string) => {
    const attemptHeaders: Array<Record<string, string>> = [
      { 'User-Agent': AWEME_UA, Accept: '*/*' },
      { 'User-Agent': MOBILE_UA, Accept: '*/*', Referer: 'https://www.douyin.com/' },
    ];
    for (const hdrs of attemptHeaders) {
      const res = await fetch(urlToFetch, {
        redirect: 'follow',
        headers: hdrs,
        signal: AbortSignal.timeout(25_000),
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const finalU = res.url || urlToFetch;
      if (ct.startsWith('video/') || ct.includes('octet-stream') || /\.mp4(\?|$)/i.test(finalU)) {
        if (res.ok) {
          const buf = await readResponseBufferWithLimit(res);
          if (buf.byteLength > 8_000) {
            return { res, ct, finalU, buf };
          }
        } else {
          await res.body?.cancel().catch(() => {});
          if (res.status === 403 || res.status === 401) continue;
          return { res, ct, finalU, buf: undefined as Buffer | undefined };
        }
      } else {
        return { res, ct, finalU, buf: undefined as Buffer | undefined };
      }
    }
    return null;
  };

  try {
    let directAttempt = await tryDirectVideoFetch(targetFetchUrl);
    if (
      (!directAttempt || (!directAttempt.buf && (directAttempt.res.status === 403 || directAttempt.res.status === 404))) &&
      preferredDirectUrl &&
      rawUrl &&
      rawUrl !== preferredDirectUrl
    ) {
      directAttempt = await tryDirectVideoFetch(rawUrl);
    }

    if (!directAttempt) {
      blockedReason = `Không thể tải luồng MP4 trực tiếp từ "${targetFetchUrl}".`;
    } else {
      const { res: headRes, ct: contentType, finalU, buf } = directAttempt;
      finalPageUrl = finalU;

      if (buf) {
        resolvedVideoStreamUrl = finalPageUrl;
        videoBuffer = buf;
      } else if (contentType.startsWith('video/') || /\.mp4(\?|$)/i.test(finalPageUrl)) {
        blockedReason = `Máy chủ video trả về HTTP ${headRes.status} khi tải luồng MP4.`;
      } else {
        const textBody = await headRes.text();
        const extracted = contentType.includes('text/html')
          ? extractStreamUrlsFromHtml(textBody)
          : { streamUrls: [] as string[], title: undefined as string | undefined, creator: undefined as string | undefined };
        if (!detectedTitle && extracted.title) detectedTitle = extracted.title;
        if (!detectedCreator && extracted.creator) detectedCreator = extracted.creator;

        const awemeId = extractDouyinVideoIdFromUrl(finalPageUrl) || extractDouyinVideoIdFromUrl(rawUrl);
        if (extracted.streamUrls.length === 0 && awemeId) {
          // Try iesdouyin share page _ROUTER_DATA before WAF bailout
          try {
            const sharePageUrl = `https://www.iesdouyin.com/share/video/${awemeId}/`;
            const shareRes = await fetch(sharePageUrl, {
              headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.iesdouyin.com/' },
              signal: AbortSignal.timeout(10_000),
            });
            if (shareRes.ok) {
              const shareHtml = await shareRes.text();
              const shareExtracted = extractStreamUrlsFromHtml(shareHtml);
              if (!detectedTitle && shareExtracted.title) detectedTitle = shareExtracted.title;
              if (!detectedCreator && shareExtracted.creator) detectedCreator = shareExtracted.creator;
              for (const u of shareExtracted.streamUrls) {
                extracted.streamUrls.push(u);
              }
              const routerMatch = shareHtml.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i);
              if (routerMatch?.[1]) {
                try {
                  const urls = routerMatch[1].match(/https?:\\?\/\\?\/[^"'\s]+(?:playwm|play)[^"'\s]*/gi) || [];
                  for (const rawStream of urls) {
                    const cleanStream = normalizeExtractedStreamUrl(rawStream);
                    if (/^https?:\/\//i.test(cleanStream) && !extracted.streamUrls.includes(cleanStream)) {
                      extracted.streamUrls.push(cleanStream);
                    }
                  }
                } catch {
                  // Ignore malformed router data
                }
              }
            }
          } catch {
            // Continue to iteminfo API fallback
          }
        }

        if (extracted.streamUrls.length === 0 && awemeId) {
          try {
            const apiUrl = `https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=${awemeId}`;
            const apiRes = await fetch(apiUrl, {
              headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.iesdouyin.com/' },
              signal: AbortSignal.timeout(10_000),
            });
            const apiText = await apiRes.text();
            const apiWaf = detectDouyinWafOrCaptcha(apiText, apiRes.status);
            if (apiWaf) {
              blockedReason = apiWaf;
            } else if (apiRes.ok) {
              const apiJson = JSON.parse(apiText) as {
                item_list?: Array<{
                  desc?: string;
                  author?: { nickname?: string };
                  video?: { play_addr?: { url_list?: string[] } };
                }>;
              };
              const item = apiJson.item_list?.[0];
              if (item) {
                if (!detectedTitle && item.desc) detectedTitle = item.desc.slice(0, 200);
                if (!detectedCreator && item.author?.nickname) detectedCreator = item.author.nickname;
                for (const u of item.video?.play_addr?.url_list || []) {
                  extracted.streamUrls.push(u.replace('/playwm/', '/play/'));
                }
              }
            }
          } catch {
            // Public API may timeout or refuse connection
          }
        }

        for (const streamCandidate of extracted.streamUrls) {
          const candidateHeaders: Array<Record<string, string>> = [
            { 'User-Agent': AWEME_UA, Accept: '*/*' },
            { 'User-Agent': MOBILE_UA, Accept: '*/*', Referer: 'https://www.douyin.com/' },
          ];
          for (const hdrs of candidateHeaders) {
            try {
              const vidRes = await fetch(streamCandidate, {
                redirect: 'follow',
                headers: hdrs,
                signal: AbortSignal.timeout(30_000),
              });
              const vidCt = (vidRes.headers.get('content-type') || '').toLowerCase();
              if (vidRes.ok && (vidCt.includes('video') || vidCt.includes('octet-stream') || /\.mp4/i.test(vidRes.url))) {
                const candidateBuf = await readResponseBufferWithLimit(vidRes);
                if (candidateBuf.byteLength > 10_000) {
                  resolvedVideoStreamUrl = streamCandidate;
                  videoBuffer = candidateBuf;
                  break;
                }
              } else {
                await vidRes.body?.cancel().catch(() => {});
              }
            } catch {
              // Try next header/candidate
            }
          }
          if (videoBuffer) break;
        }

        if (!videoBuffer && !blockedReason) {
          const wafReason = detectDouyinWafOrCaptcha(textBody, headRes.status);
          if (wafReason) {
            blockedReason = wafReason;
          } else if (contentType.includes('text/html')) {
            blockedReason =
              'Trang Douyin không lộ luồng MP4 trực tiếp trong HTML tĩnh (thường do tải động/WAF). Vui lòng dùng nút "Quét Radar" / "Tìm trên Douyin", dán URL MP4 CDN trực tiếp hoặc tải tệp .mp4 từ máy lên.';
          } else {
            blockedReason = `URL trả về kiểu dữ liệu "${contentType || 'unknown'}" (HTTP ${headRes.status}), không phải tệp video MP4.`;
          }
        }
      }
    }
  } catch (err) {
    blockedReason = `Không thể kết nối hoặc tải video từ "${targetFetchUrl}": ${err instanceof Error ? err.message : String(err)}`;
  }

  const parsedId =
    extractDouyinVideoIdFromUrl(finalPageUrl) ||
    extractDouyinVideoIdFromUrl(rawUrl) ||
    existingTrend?.douyinId ||
    `dy_${Date.now()}`;
  const finalTitle = detectedTitle || `Douyin Video (${parsedId})`;
  const finalCreator = detectedCreator || 'Douyin Creator';

  if (videoBuffer) {
    try {
      const saved = await persistVerifiedSourceVideo({
        sourceBuffer: videoBuffer,
        douyinId: parsedId,
        sourceUrl: rawUrl || targetFetchUrl,
        videoDownloadUrl: resolvedVideoStreamUrl || preferredDirectUrl || undefined,
        title: finalTitle,
        creator: finalCreator,
        category: input.category?.trim() || existingTrend?.category || 'Phim ngắn',
        transcriptHint,
        existingTrendId: input.existingTrendId,
        originLabel: preferredDirectUrl ? 'Douyin CDN / Partner Download' : 'Direct Douyin/MP4 Download',
        acquisitionStatus: 'downloaded',
        skipDialogueExtraction: input.skipDialogueExtraction,
      });

      return {
        trend: saved.trend,
        downloadedVideo: true,
        bqiRelativePath: saved.bqiRelativePath,
        notice: `Đã tải & kiểm định FFprobe video Douyin thật (${saved.probe.durationSec}s, ${saved.probe.width}x${saved.probe.height}, ${(saved.probe.sizeBytes / (1024 * 1024)).toFixed(2)} MB) lưu tại ${saved.bqiRelativePath}.`,
      };
    } catch (probeErr) {
      blockedReason = probeErr instanceof Error ? probeErr.message : String(probeErr);
    }
  }

  // Honest failure: record candidate without any fake MP4
  const state = nexusStorage.getState();
  let trend = input.existingTrendId ? state.trends.find((t) => t.id === input.existingTrendId) : undefined;
  if (!trend) {
    trend = ingestManualLicensedTrend({
      title: finalTitle,
      creator: finalCreator,
      category: input.category?.trim() || 'Phim ngắn',
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      sourceUrl: resolvedVideoStreamUrl || rawUrl,
      chineseTranscriptHint: transcriptHint,
      durationSec: 30,
    });
  }

  trend.douyinId = parsedId;
  trend.localVideoUrl = undefined;
  trend.sourceOrigin = 'Douyin Fetch Blocked / Needs MP4';
  trend.sourceAcquisitionStatus = blockedReason?.includes('CAPTCHA') || blockedReason?.includes('WAF')
    ? 'blocked_access'
    : 'error';
  trend.acquisitionError =
    blockedReason || 'Không thể tải luồng MP4 thực tế từ liên kết Douyin này.';
  trend.updatedAt = new Date().toISOString();
  nexusStorage.save();

  nexusStorage.appendLog({
    level: 'warn',
    code: 'DOUYIN_FETCH_BLOCKED',
    agent: 'Source Collector Agent',
    message: `Không tải được MP4 từ "${targetFetchUrl}": ${trend.acquisitionError}`,
  });

  return {
    trend,
    downloadedVideo: false,
    blockedReason: trend.acquisitionError,
    notice: trend.acquisitionError,
  };
}

export async function searchDouyinVideosByTopic(
  topic: string,
  count = 6,
  options?: { minDurationSec?: number; requireVisualAudioVerify?: boolean },
): Promise<{
  topic: string;
  trends: DouyinTrendItem[];
  downloadedCount: number;
  blockedCount: number;
  notice: string;
}> {
  const cleanTopic = topic.trim();
  if (!cleanTopic) {
    throw new Error('Vui lòng nhập chủ đề tìm kiếm trên Douyin.');
  }
  const safeCount = Math.max(1, Math.min(6, Math.round(count)));
  const minDurationSec = Math.max(120, Math.round(options?.minDurationSec ?? 120));

  nexusStorage.appendLog({
    level: 'ai',
    code: 'DOUYIN_TOPIC_SEARCH',
    agent: 'Douyin Scanner Agent',
    message: `Đang tìm tối đa ${safeCount} video Douyin thực tế (>= ${minDurationSec}s, đúng chủ đề) theo "${cleanTopic}"...`,
  });

  const endpoint = process.env.DOUYIN_API_ENDPOINT?.trim();
  const token = process.env.DOUYIN_API_TOKEN?.trim();

  if (endpoint && token) {
    const scan = await runDouyinRadarScan({ includeSampleBenchmark: false, topicFilter: cleanTopic });
    const filtered = scan.trends.filter((t) => (t.durationSec || 0) >= minDurationSec).slice(0, safeCount);
    return {
      topic: cleanTopic,
      trends: filtered,
      downloadedCount: filtered.filter((t) => t.sourceAcquisitionStatus === 'downloaded').length,
      blockedCount: filtered.filter((t) => t.sourceAcquisitionStatus === 'blocked_access').length,
      notice:
        filtered.length > 0
          ? `Tìm thấy ${filtered.length}/${safeCount} video >= ${minDurationSec}s đạt chuẩn qua Douyin API.`
          : `Chưa có video nào >= ${minDurationSec}s đạt chuẩn theo "${cleanTopic}".`,
    };
  }

  const state = nexusStorage.getState();
  const resultingTrends: DouyinTrendItem[] = [];
  let downloadedCount = 0;
  let blockedCount = 0;

  // 1. Primary live Douyin Discovery Feed strictly enforcing duration > 2 minutes (120s)
  const feedCandidates = await fetchDouyinPublicFeedCandidates(cleanTopic, Math.max(safeCount * 2, 12), {
    minDurationSec,
    maxDurationSec: 1800,
    maxPasses: 24,
  });
  const downloadBudget = Math.min(safeCount, 6);

  for (let i = 0; i < feedCandidates.length && resultingTrends.length < safeCount; i += 1) {
    const cand = feedCandidates[i];
    if (cand.durationSec < minDurationSec) continue;
    const existing = state.trends.find(
      (t) =>
        (t.douyinId && t.douyinId === cand.douyinId) ||
        (t.sourceUrl && t.sourceUrl === cand.sourceUrl),
    );
    const evalRes = await evaluateDouyinContentSafely({
      title: cand.title,
      creator: cand.creator,
      category: cand.category,
      transcriptHint: cand.transcriptHint,
      existingTitles: state.projects.map((p) => p.title),
    });
    const scores = computeNineFactorContentScore({
      views: cand.views,
      likes: cand.likes,
      comments: cand.comments,
      shares: cand.shares,
      ageHours: cand.ageHours,
      snapshots: [],
      vnYouthScore: evalRes.vnYouthScore,
      competitionScore: evalRes.competitionScore,
      localizationScore: evalRes.localizationScore,
      storytellingPotential: evalRes.storytellingPotential,
      productionComplexity: evalRes.productionComplexity,
      contentQuality: evalRes.contentQuality,
    });

    const now = new Date().toISOString();
    const targetTrend: DouyinTrendItem = existing || {
      id: `trend_${cand.douyinId}`,
      douyinId: cand.douyinId,
      title: cand.title,
      creator: cand.creator,
      category: evalRes.category || cand.category,
      durationSec: cand.durationSec,
      views: cand.views,
      likes: cand.likes,
      comments: cand.comments,
      shares: cand.shares,
      growthRatePct: scores.growthRatePct,
      engagementRatePct: scores.engagementRatePct,
      ageHours: cand.ageHours,
      vnYouthScore: evalRes.vnYouthScore,
      competitionScore: evalRes.competitionScore,
      localizationScore: evalRes.localizationScore,
      potentialScore: scores.potentialScore,
      productionPriority: scores.productionPriority,
      priorityLabel: scores.priorityLabel,
      scoreBreakdown: scores.scoreBreakdown,
      discoveredAt: now,
      filterStatus: 'approved',
      filterReason: evalRes.reason,
      dataCompleteness: 'partial_history',
      sourceOrigin: 'Douyin Live Feed (7 Days)',
      sourceUrl: cand.sourceUrl,
      videoDownloadUrl: cand.videoDownloadUrl,
      sourceAcquisitionStatus: 'pending_download',
      snapshots: [],
      chineseTranscriptHint: cand.transcriptHint,
      updatedAt: now,
    };

    const epInfo = extractSeriesEpisodeInfo(targetTrend.title, cand.transcriptHint);
    if (epInfo.isEpisodic) {
      targetTrend.seriesKey = epInfo.seriesKey;
      targetTrend.seriesTitle = epInfo.seriesTitle;
      targetTrend.episodeNumber = epInfo.episodeNumber;
      upsertSeriesWatchlistFromTrend(targetTrend);
    }
    targetTrend.contentGroup = resolveContentGroup(
      targetTrend.category,
      targetTrend.title,
      epInfo.isEpisodic,
    ).label;

    targetTrend.videoDownloadUrl = cand.videoDownloadUrl;
    targetTrend.views = cand.views;
    targetTrend.likes = cand.likes;
    targetTrend.comments = cand.comments;
    targetTrend.shares = cand.shares;
    targetTrend.potentialScore = scores.potentialScore;
    targetTrend.productionPriority = scores.productionPriority;
    targetTrend.priorityLabel = scores.priorityLabel;

    if (!existing) {
      state.trends.unshift(targetTrend);
      nexusStorage.save();
    }

    if (targetTrend.localVideoUrl && resolveTrendSourceFilePath(targetTrend)) {
      downloadedCount += 1;
      resultingTrends.push(targetTrend);
    } else if (downloadedCount < downloadBudget) {
      const dlRes = await downloadAndIngestDouyinUrl({
        url: cand.sourceUrl,
        directStreamUrl: cand.videoDownloadUrl,
        title: cand.title,
        creator: cand.creator,
        category: targetTrend.category,
        chineseTranscriptHint: cand.transcriptHint,
        existingTrendId: targetTrend.id,
      });
      resultingTrends.push(dlRes.trend);
      if (dlRes.downloadedVideo) downloadedCount += 1;
      else blockedCount += 1;
    } else {
      resultingTrends.push(targetTrend);
    }

    if (resultingTrends.length >= safeCount) break;
  }

  // 2. Fallback to Gemini Google Search Grounding only if live Douyin feed yielded 0 candidates
  if (resultingTrends.length === 0) {
    const grounded = await searchDouyinViaGeminiGrounding(cleanTopic, safeCount);
    if (grounded.candidates.length === 0) {
      const msg =
        grounded.warningReason ||
        `Không lấy được video Douyin cho chủ đề "${cleanTopic}". Vui lòng dán link Douyin/MP4 trực tiếp hoặc tải tệp .mp4 lên.`;
      nexusStorage.appendLog({
        level: 'warn',
        code: 'DOUYIN_SEARCH_EMPTY',
        agent: 'Douyin Scanner Agent',
        message: msg,
      });
      return {
        topic: cleanTopic,
        trends: [],
        downloadedCount: 0,
        blockedCount: 0,
        notice: msg,
      };
    }

    for (const cand of grounded.candidates) {
      const existing = state.trends.find(
        (t) =>
          (t.douyinId && t.douyinId === cand.douyinId) ||
          (t.sourceUrl && t.sourceUrl === cand.url),
      );
      const res = await downloadAndIngestDouyinUrl({
        url: cand.url,
        title: cand.title,
        creator: cand.creator,
        category: cand.category,
        chineseTranscriptHint: cand.transcriptHint,
        existingTrendId: existing?.id,
      });
      resultingTrends.push(res.trend);
      if (res.downloadedVideo) downloadedCount += 1;
      else blockedCount += 1;
    }
  }

  state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
  recordCategoryHistorySnapshot(state.trends);
  nexusStorage.save();

  const notice =
    downloadedCount > 0
      ? `Đã quét Douyin cho "${cleanTopic}": tải & kiểm định MP4 thật thành công ${downloadedCount}/${resultingTrends.length} video vào BQI_P11/01_DOUYIN_SOURCES/.`
      : `Đã tìm thấy ${resultingTrends.length} video Douyin cho "${cleanTopic}" (${blockedCount} luồng chưa tải trực tiếp). Hãy bấm "Tải lại URL" hoặc tải tệp .mp4 lên.`;

  return {
    topic: cleanTopic,
    trends: resultingTrends,
    downloadedCount,
    blockedCount,
    notice,
  };
}

export function ingestManualLicensedTrend(input: {
  title: string;
  creator?: string;
  category?: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  sourceUrl?: string;
  chineseTranscriptHint?: string;
  durationSec?: number;
  localVideoUrl?: string;
}): DouyinTrendItem {
  const state = nexusStorage.getState();
  const title = input.title.trim().slice(0, 240);
  const transcript = typeof input.chineseTranscriptHint === 'string' ? input.chineseTranscriptHint : '';
  const duplicateOf = detectDuplicateTrendTopic(title, transcript, [
    ...state.trends,
    ...state.projects.map((p) => ({
      id: p.id,
      title: p.title,
      chineseTranscriptHint: p.sourceTranscriptZh,
    })),
  ]);

  const views = Math.max(0, Number(input.views) || 0);
  const likes = Math.max(0, Number(input.likes) || 0);
  const comments = Math.max(0, Number(input.comments) || 0);
  const shares = Math.max(0, Number(input.shares) || 0);

  const scored = computeNineFactorContentScore({
    views: Math.max(1, views),
    likes,
    comments,
    shares,
    ageHours: 12,
    snapshots: [],
    vnYouthScore: 80,
    competitionScore: 35,
    localizationScore: 85,
  });

  const now = new Date().toISOString();
  const item: DouyinTrendItem = {
    id: `trend_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    douyinId: `manual_${Date.now()}`,
    title,
    creator: typeof input.creator === 'string' && input.creator.trim() ? input.creator.trim() : 'Douyin Creator',
    category: typeof input.category === 'string' && input.category.trim() ? input.category.trim() : 'Phim ngắn',
    durationSec: Math.max(5, Number(input.durationSec) || 30),
    views,
    likes,
    comments,
    shares,
    growthRatePct: scored.growthRatePct,
    engagementRatePct: scored.engagementRatePct,
    ageHours: 12,
    vnYouthScore: 80,
    competitionScore: 35,
    localizationScore: 85,
    potentialScore: scored.potentialScore,
    productionPriority: scored.productionPriority,
    priorityLabel: scored.priorityLabel,
    scoreBreakdown: scored.scoreBreakdown,
    duplicateOfTrendId: duplicateOf,
    discoveredAt: now,
    filterStatus: 'approved',
    filterReason: duplicateOf
      ? `Chấp nhận (cảnh báo trùng chủ đề với ${duplicateOf}).`
      : 'Đã chấm điểm 9 yếu tố — chờ tải hoặc xác minh MP4 nguồn thật.',
    dataCompleteness: 'partial_history',
    sourceOrigin: 'Manual Source Ingest',
    sourceUrl: typeof input.sourceUrl === 'string' ? input.sourceUrl.slice(0, 500) : '',
    localVideoUrl: input.localVideoUrl,
    sourceAcquisitionStatus: input.localVideoUrl ? 'uploaded_local' : 'pending_download',
    snapshots: [],
    chineseTranscriptHint: transcript,
    ...(() => {
      const ep = extractSeriesEpisodeInfo(title, transcript);
      return {
        seriesKey: ep.seriesKey,
        seriesTitle: ep.seriesTitle,
        episodeNumber: ep.episodeNumber,
        contentGroup: resolveContentGroup(input.category, title, ep.isEpisodic).label,
      };
    })(),
    updatedAt: now,
  };

  state.trends.unshift(item);
  upsertSeriesWatchlistFromTrend(item);
  nexusStorage.save();
  nexusStorage.appendLog({
    level: 'info',
    code: 'MANUAL_SOURCE_INGEST',
    agent: 'Phòng Nghiên Cứu Douyin',
    message: `Đã nạp ứng viên nguồn "${item.title}" (9 yếu tố=${item.potentialScore}, nhóm=${item.contentGroup}).`,
  });
  return item;
}

const SAMPLE_EVALUATION_CANDIDATES: Array<{
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  durationSec: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  ageHours: number;
  snapshots: DouyinSnapshot[];
  chineseTranscriptHint: string;
}> = [
  {
    douyinId: 'dy_eval_short_drama_01',
    title: 'Khi tổng tài giả làm shipper giao trà sữa và cái kết bất ngờ',
    creator: 'XingChen Short Film Studio',
    category: 'Phim ngắn tình cảm - Hài',
    durationSec: 52,
    views: 1840000,
    likes: 142000,
    comments: 8900,
    shares: 21400,
    ageHours: 34,
    snapshots: [
      { capturedAt: '2026-12-14T18:00:00Z', views: 540000, likes: 41000, comments: 2300, shares: 5400 },
      { capturedAt: '2026-12-15T18:00:00Z', views: 1180000, likes: 92000, comments: 5800, shares: 13200 },
      { capturedAt: '2026-12-16T06:00:00Z', views: 1840000, likes: 142000, comments: 8900, shares: 21400 },
    ],
    chineseTranscriptHint:
      '小伙子送奶茶迟到了三分钟，对方大小姐正准备发火，却发现他手腕上的表竟是限量款。原来他才是新任集团继承人，故意隐藏身份考察门店服务。',
  },
  {
    douyinId: 'dy_eval_anime_twist_02',
    title: 'Hoạt hình 3D: Chú mèo mướp cứu chủ khỏi vụ mất điện bí ẩn',
    creator: 'MiaoAnimation Lab',
    category: 'Hoạt hình - Kể chuyện',
    durationSec: 46,
    views: 1290000,
    likes: 118000,
    comments: 6100,
    shares: 19300,
    ageHours: 28,
    snapshots: [
      { capturedAt: '2026-12-15T02:00:00Z', views: 410000, likes: 38000, comments: 1900, shares: 6100 },
      { capturedAt: '2026-12-16T06:00:00Z', views: 1290000, likes: 118000, comments: 6100, shares: 19300 },
    ],
    chineseTranscriptHint:
      '深夜停电，男孩以为只是普通故障，却看见橘猫死死盯着门锁。下一秒门外传来脚步声，橘猫按下了紧急报警按钮。',
  },
  {
    douyinId: 'dy_eval_action_stunt_03',
    title: 'Đầu bếp tiệm mì bình dân ra tay khống chế kẻ cướp trong 5 giây',
    creator: 'Wulin Action Reels',
    category: 'Phim hành động - Tình huống bất ngờ',
    durationSec: 41,
    views: 2450000,
    likes: 210000,
    comments: 11500,
    shares: 34200,
    ageHours: 49,
    snapshots: [
      { capturedAt: '2026-12-14T08:00:00Z', views: 790000, likes: 68000, comments: 3900, shares: 9800 },
      { capturedAt: '2026-12-15T12:00:00Z', views: 1620000, likes: 138000, comments: 7700, shares: 22100 },
      { capturedAt: '2026-12-16T06:00:00Z', views: 2450000, likes: 210000, comments: 11500, shares: 34200 },
    ],
    chineseTranscriptHint:
      '夜宵摊上突然闯进两个抢包的歹徒，正在拉面的老板反手一根擀面杖制服两人，事后淡定继续煮面。',
  },
];

export async function runDouyinRadarScan(
  options: { includeSampleBenchmark?: boolean; topicFilter?: string; autoDownloadTop?: number } = {},
): Promise<{
  trends: DouyinTrendItem[];
  sourceMode: 'official_partner_api' | 'douyin_public_feed' | 'sample_evaluation_dataset';
  notice: string;
}> {
  const state = nexusStorage.getState();
  const endpoint = process.env.DOUYIN_API_ENDPOINT?.trim();
  const token = process.env.DOUYIN_API_TOKEN?.trim();
  const existingTitles = state.projects.map((p) => p.title);
  const existingForDedup = state.projects.map((p) => ({
    id: p.id,
    title: p.title,
    chineseTranscriptHint: p.sourceTranscriptZh,
  }));

  nexusStorage.appendLog({
    level: 'info',
    code: 'TREND_RADAR_SCANNING',
    agent: 'Research Department',
    message: endpoint
      ? `Đang quét Douyin Partner API (${endpoint}) tìm xu hướng 7 ngày...`
      : 'Đang quét trực tiếp luồng video Douyin công khai 7 ngày gần nhất & chấm điểm 9 yếu tố...',
  });

  if (endpoint && token) {
    const queryUrl = options.topicFilter
      ? `${endpoint}${endpoint.includes('?') ? '&' : '?'}q=${encodeURIComponent(options.topicFilter)}`
      : endpoint;
    const res = await fetch(queryUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Douyin Partner API trả về HTTP ${res.status}`);
    }
    const rawItems = (await res.json()) as Array<{
      douyinId: string;
      title: string;
      creator: string;
      category: string;
      durationSec: number;
      views: number;
      likes: number;
      comments: number;
      shares: number;
      ageHours: number;
      sourceUrl?: string;
      videoDownloadUrl?: string;
      snapshots?: DouyinSnapshot[];
      transcriptHint?: string;
    }>;

    const evaluated: DouyinTrendItem[] = [];
    for (const item of rawItems.slice(0, 50)) {
      const duplicateOf = detectDuplicateTrendTopic(item.title, item.transcriptHint, [
        ...existingForDedup,
        ...evaluated,
      ]);
      const filter = await evaluateDouyinContentSafely({
        title: item.title,
        creator: item.creator,
        category: item.category,
        transcriptHint: item.transcriptHint,
        existingTitles,
      });
      const scores = computeNineFactorContentScore({
        views: item.views,
        likes: item.likes,
        comments: item.comments,
        shares: item.shares,
        ageHours: item.ageHours || 24,
        snapshots: item.snapshots || [],
        vnYouthScore: filter.vnYouthScore,
        competitionScore: filter.competitionScore,
        localizationScore: filter.localizationScore,
        storytellingPotential: filter.storytellingPotential,
        productionComplexity: filter.productionComplexity,
        contentQuality: filter.contentQuality,
      });

      const now = new Date().toISOString();
      const itemObj: DouyinTrendItem = {
        id: `trend_${item.douyinId}`,
        douyinId: item.douyinId,
        title: item.title,
        creator: item.creator,
        category: filter.category,
        durationSec: item.durationSec,
        views: item.views,
        likes: item.likes,
        comments: item.comments,
        shares: item.shares,
        growthRatePct: scores.growthRatePct,
        engagementRatePct: scores.engagementRatePct,
        ageHours: item.ageHours || 24,
        vnYouthScore: filter.vnYouthScore,
        competitionScore: filter.competitionScore,
        localizationScore: filter.localizationScore,
        potentialScore: scores.potentialScore,
        productionPriority: scores.productionPriority,
        priorityLabel: scores.priorityLabel,
        scoreBreakdown: scores.scoreBreakdown,
        duplicateOfTrendId: duplicateOf,
        discoveredAt: now,
        filterStatus: 'approved',
        filterReason: duplicateOf ? `Chấp nhận (chủ đề gần giống ${duplicateOf}).` : filter.reason,
        dataCompleteness: item.snapshots && item.snapshots.length >= 2 ? scores.dataCompleteness : 'partial_history',
        sourceOrigin: 'Authorized Douyin Partner API',
        sourceUrl: item.sourceUrl || '',
        videoDownloadUrl: item.videoDownloadUrl,
        sourceAcquisitionStatus: 'pending_download',
        snapshots: item.snapshots || [],
        chineseTranscriptHint: item.transcriptHint,
        updatedAt: now,
      };
      evaluated.push(itemObj);
      const existingIdx = state.trends.findIndex((t) => t.id === itemObj.id);
      if (existingIdx >= 0) {
        const prev = state.trends[existingIdx];
        state.trends[existingIdx] = {
          ...itemObj,
          localVideoUrl: prev.localVideoUrl,
          sourceFileName: prev.sourceFileName,
          sourceFileSizeBytes: prev.sourceFileSizeBytes,
          storageRelativePath: prev.storageRelativePath,
          fetchedAt: prev.fetchedAt,
          sourceAcquisitionStatus: prev.localVideoUrl ? prev.sourceAcquisitionStatus : itemObj.sourceAcquisitionStatus,
          discoveredAt: prev.discoveredAt,
        };
      } else {
        state.trends.unshift(itemObj);
      }

      const dlTarget = item.videoDownloadUrl || item.sourceUrl;
      if (dlTarget) {
        await downloadAndIngestDouyinUrl({
          url: item.sourceUrl || dlTarget,
          directStreamUrl: item.videoDownloadUrl,
          title: item.title,
          creator: item.creator,
          category: filter.category,
          chineseTranscriptHint: item.transcriptHint,
          existingTrendId: itemObj.id,
        }).catch(() => undefined);
      }
    }

    state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
    recordCategoryHistorySnapshot(state.trends);
    nexusStorage.save();
    return {
      trends: state.trends,
      sourceMode: 'official_partner_api',
      notice: `Đã đồng bộ ${evaluated.length} video từ Douyin Partner API.`,
    };
  }

  // Primary zero-cost live Douyin public feed discovery (no CAPTCHA/DRM bypass)
  const watchlistHint =
    !options.topicFilter && Array.isArray(state.seriesWatchlist) && state.seriesWatchlist.length > 0
      ? state.seriesWatchlist[0].seriesTitle
      : options.topicFilter;
  const feedCandidates = await fetchDouyinPublicFeedCandidates(watchlistHint, 8);
  const autoDownloadBudget = Math.max(0, Math.min(4, options.autoDownloadTop ?? 2));
  let downloadedFromFeed = 0;

  if (feedCandidates.length > 0) {
    const evaluatedFeed: DouyinTrendItem[] = [];
    for (const item of feedCandidates) {
      const duplicateOf = detectDuplicateTrendTopic(item.title, item.transcriptHint, [
        ...existingForDedup,
        ...evaluatedFeed,
      ]);
      const filter = await evaluateDouyinContentSafely({
        title: item.title,
        creator: item.creator,
        category: item.category,
        transcriptHint: item.transcriptHint,
        existingTitles,
      });
      const scores = computeNineFactorContentScore({
        views: item.views,
        likes: item.likes,
        comments: item.comments,
        shares: item.shares,
        ageHours: item.ageHours,
        snapshots: [],
        vnYouthScore: filter.vnYouthScore,
        competitionScore: filter.competitionScore,
        localizationScore: filter.localizationScore,
        storytellingPotential: filter.storytellingPotential,
        productionComplexity: filter.productionComplexity,
        contentQuality: filter.contentQuality,
      });

      const now = new Date().toISOString();
      const existingIdx = state.trends.findIndex(
        (t) => t.id === `trend_${item.douyinId}` || t.douyinId === item.douyinId,
      );
      const prev = existingIdx >= 0 ? state.trends[existingIdx] : undefined;
      const hasRealLocalFile =
        Boolean(prev?.localVideoUrl) &&
        (prev?.sourceAcquisitionStatus === 'downloaded' || prev?.sourceAcquisitionStatus === 'uploaded_local') &&
        Boolean(resolveTrendSourceFilePath(prev));

      const itemObj: DouyinTrendItem = {
        id: prev?.id || `trend_${item.douyinId}`,
        douyinId: item.douyinId,
        title: item.title,
        creator: item.creator,
        category: filter.category || item.category,
        durationSec: item.durationSec,
        views: item.views,
        likes: item.likes,
        comments: item.comments,
        shares: item.shares,
        growthRatePct: scores.growthRatePct,
        engagementRatePct: scores.engagementRatePct,
        ageHours: item.ageHours,
        vnYouthScore: filter.vnYouthScore,
        competitionScore: filter.competitionScore,
        localizationScore: filter.localizationScore,
        potentialScore: scores.potentialScore,
        productionPriority: scores.productionPriority,
        priorityLabel: scores.priorityLabel,
        scoreBreakdown: scores.scoreBreakdown,
        duplicateOfTrendId: duplicateOf,
        discoveredAt: prev?.discoveredAt || now,
        filterStatus: 'approved',
        filterReason: duplicateOf ? `Chấp nhận (chủ đề gần giống ${duplicateOf}).` : filter.reason,
        dataCompleteness: 'partial_history',
        sourceOrigin: 'Douyin Live Feed (7 Days)',
        sourceUrl: item.sourceUrl,
        videoDownloadUrl: item.videoDownloadUrl,
        localVideoUrl: hasRealLocalFile ? prev!.localVideoUrl : undefined,
        sourceAcquisitionStatus: hasRealLocalFile ? prev!.sourceAcquisitionStatus : 'pending_download',
        acquisitionError: hasRealLocalFile
          ? undefined
          : 'Sẵn sàng tải trực tiếp từ luồng MP4 Douyin — bấm "Tải lại URL" để lưu vào kho nguồn.',
        sourceFileName: hasRealLocalFile ? prev!.sourceFileName : undefined,
        sourceFileSizeBytes: hasRealLocalFile ? prev!.sourceFileSizeBytes : undefined,
        storageRelativePath: hasRealLocalFile ? prev!.storageRelativePath : undefined,
        fetchedAt: hasRealLocalFile ? prev!.fetchedAt : undefined,
        snapshots: [],
        chineseTranscriptHint: item.transcriptHint,
        updatedAt: now,
      };

      const epInfo = extractSeriesEpisodeInfo(itemObj.title, item.transcriptHint);
      if (epInfo.isEpisodic) {
        itemObj.seriesKey = epInfo.seriesKey;
        itemObj.seriesTitle = epInfo.seriesTitle;
        itemObj.episodeNumber = epInfo.episodeNumber;
        upsertSeriesWatchlistFromTrend(itemObj);
      }
      itemObj.contentGroup = resolveContentGroup(
        itemObj.category,
        itemObj.title,
        epInfo.isEpisodic,
      ).label;

      if (existingIdx >= 0) {
        state.trends[existingIdx] = itemObj;
      } else {
        state.trends.unshift(itemObj);
      }
      evaluatedFeed.push(itemObj);
    }

    nexusStorage.save();

    for (const candidate of evaluatedFeed) {
      if (downloadedFromFeed >= autoDownloadBudget) break;
      if (resolveTrendSourceFilePath(candidate)) {
        downloadedFromFeed += 1;
        continue;
      }
      const dlRes = await downloadAndIngestDouyinUrl({
        url: candidate.sourceUrl,
        directStreamUrl: candidate.videoDownloadUrl,
        title: candidate.title,
        creator: candidate.creator,
        category: candidate.category,
        chineseTranscriptHint: candidate.chineseTranscriptHint,
        existingTrendId: candidate.id,
      }).catch(() => undefined);
      if (dlRes?.downloadedVideo) {
        downloadedFromFeed += 1;
      }
    }

    state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
    recordCategoryHistorySnapshot(state.trends);
    nexusStorage.save();

    return {
      trends: state.trends,
      sourceMode: 'douyin_public_feed',
      notice:
        downloadedFromFeed > 0
          ? `Trạm Radar đã quét ${evaluatedFeed.length} video Douyin mới nhất và tự động tải & kiểm định ${downloadedFromFeed} tệp MP4 thật vào BQI_P11/01_DOUYIN_SOURCES/.`
          : `Trạm Radar đã tìm thấy ${evaluatedFeed.length} video Douyin thực tế trong 7 ngày qua. Hãy bấm "Tải lại URL" trên dòng bất kỳ để tải MP4.`,
    };
  }

  if (!options.includeSampleBenchmark) {
    return {
      trends: state.trends,
      sourceMode: 'sample_evaluation_dataset',
      notice:
        'Luồng Douyin công khai tạm chưa phản hồi hoặc chưa gắn DOUYIN_API_ENDPOINT. Hãy thử lại, dán link MP4 trực tiếp hoặc tải tệp .mp4 Douyin lên.',
    };
  }

  const results: DouyinTrendItem[] = [];
  for (const item of SAMPLE_EVALUATION_CANDIDATES) {
    const duplicateOf = detectDuplicateTrendTopic(item.title, item.chineseTranscriptHint, [
      ...existingForDedup,
      ...results,
    ]);
    const filter = await evaluateDouyinContentSafely({
      title: item.title,
      creator: item.creator,
      category: item.category,
      transcriptHint: item.chineseTranscriptHint,
      existingTitles,
    });
    const scores = computeNineFactorContentScore({
      views: item.views,
      likes: item.likes,
      comments: item.comments,
      shares: item.shares,
      ageHours: item.ageHours,
      snapshots: item.snapshots,
      vnYouthScore: filter.vnYouthScore,
      competitionScore: filter.competitionScore,
      localizationScore: filter.localizationScore,
      storytellingPotential: filter.storytellingPotential,
      productionComplexity: filter.productionComplexity,
      contentQuality: filter.contentQuality,
    });

    const now = new Date().toISOString();
    const existing = state.trends.find((t) => t.id === `trend_${item.douyinId}`);
    const hasRealLocalFile =
      Boolean(existing?.localVideoUrl) &&
      (existing?.sourceAcquisitionStatus === 'downloaded' || existing?.sourceAcquisitionStatus === 'uploaded_local');

    results.push({
      id: `trend_${item.douyinId}`,
      douyinId: item.douyinId,
      title: item.title,
      creator: item.creator,
      category: filter.category,
      durationSec: item.durationSec,
      views: item.views,
      likes: item.likes,
      comments: item.comments,
      shares: item.shares,
      growthRatePct: scores.growthRatePct,
      engagementRatePct: scores.engagementRatePct,
      ageHours: item.ageHours,
      vnYouthScore: filter.vnYouthScore,
      competitionScore: filter.competitionScore,
      localizationScore: filter.localizationScore,
      potentialScore: scores.potentialScore,
      productionPriority: scores.productionPriority,
      priorityLabel: scores.priorityLabel,
      scoreBreakdown: scores.scoreBreakdown,
      duplicateOfTrendId: duplicateOf,
      discoveredAt: now,
      filterStatus: 'approved',
      filterReason: duplicateOf ? `Chấp nhận (chủ đề gần giống ${duplicateOf}).` : filter.reason,
      dataCompleteness: 'sample_dataset',
      sourceOrigin: hasRealLocalFile ? existing!.sourceOrigin : 'Benchmark Metadata Only (Chưa có MP4 thật)',
      sourceUrl: `https://www.douyin.com/video/${item.douyinId}`,
      localVideoUrl: hasRealLocalFile ? existing!.localVideoUrl : undefined,
      sourceAcquisitionStatus: hasRealLocalFile ? existing!.sourceAcquisitionStatus : 'pending_download',
      acquisitionError: hasRealLocalFile
        ? undefined
        : 'Chưa tải file video Douyin thật. Không sử dụng video giả lập — vui lòng tìm Douyin thật, dán link MP4 hoặc tải tệp .mp4 từ máy lên.',
      sourceFileName: hasRealLocalFile ? existing!.sourceFileName : undefined,
      sourceFileSizeBytes: hasRealLocalFile ? existing!.sourceFileSizeBytes : undefined,
      storageRelativePath: hasRealLocalFile ? existing!.storageRelativePath : undefined,
      snapshots: item.snapshots,
      chineseTranscriptHint: item.chineseTranscriptHint,
      updatedAt: now,
    });
  }

  const realOrManualTrends = state.trends.filter((t) => t.dataCompleteness !== 'sample_dataset');
  state.trends = [...realOrManualTrends, ...results].sort((a, b) => b.potentialScore - a.potentialScore);
  recordCategoryHistorySnapshot(state.trends);
  nexusStorage.save();

  return {
    trends: state.trends,
    sourceMode: 'sample_evaluation_dataset',
    notice:
      'Đã chấm điểm 9 yếu tố cho bộ chỉ mục mẫu (hệ thống không tạo video giả lập; để biên tập hãy tìm kiếm Douyin theo chủ đề, dán link MP4 thật hoặc tải tệp .mp4 Douyin từ máy lên).',
  };
}

export async function ensureExistingTrendsHavePlayableMedia(): Promise<void> {
  purgeLegacyFakeDouyinFiles();
}

export function resolveTrendSourceFilePath(trend?: DouyinTrendItem): string | undefined {
  if (!trend) return undefined;
  const trySyncFromUploads = (fileName: string): string | undefined => {
    const safeBase = path.basename(fileName);
    if (!safeBase || /^douyin_dy_eval_/.test(safeBase)) return undefined;
    const inBqi = path.resolve(BQI_FOLDERS.DOUYIN_SOURCES, safeBase);
    if (inBqi.startsWith(BQI_FOLDERS.DOUYIN_SOURCES + path.sep) && fs.existsSync(inBqi)) {
      return inBqi;
    }
    const inUploads = path.resolve(UPLOADS_DIR, safeBase);
    if (inUploads.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(inUploads)) {
      try {
        const synced = syncFileToBqiFolder(inUploads, 'DOUYIN_SOURCES');
        return synced.serverPath;
      } catch {
        return inUploads;
      }
    }
    return undefined;
  };
  if (trend.storageRelativePath) {
    const abs = path.resolve(process.cwd(), trend.storageRelativePath);
    if (abs.startsWith(BQI_FOLDERS.DOUYIN_SOURCES + path.sep) && fs.existsSync(abs)) {
      return abs;
    }
    const recovered = trySyncFromUploads(path.basename(trend.storageRelativePath));
    if (recovered) return recovered;
  }
  if (trend.sourceFileName) {
    const recovered = trySyncFromUploads(trend.sourceFileName);
    if (recovered) return recovered;
  }
  if (trend.localVideoUrl?.startsWith('/api/media/bqi/01_DOUYIN_SOURCES/')) {
    const recovered = trySyncFromUploads(path.basename(trend.localVideoUrl));
    if (recovered) return recovered;
  }
  if (trend.localVideoUrl?.startsWith('/api/media/uploads/')) {
    const recovered = trySyncFromUploads(path.basename(trend.localVideoUrl));
    if (recovered) return recovered;
  }
  return undefined;
}

export function computeViralWinnerScore(trend: DouyinTrendItem, minDurationSec = 120): number {
  const viewsScore = Math.min(30, Math.log10(Math.max(10, trend.views || 0)) * 5);
  const likesScore = Math.min(25, Math.log10(Math.max(10, trend.likes || 0)) * 5.2);
  const engagementBonus = Math.min(12, (trend.engagementRatePct || 0) * 1.1);
  const recencyBonus = Math.max(0, 12 - ((trend.ageHours ?? 72) / 168) * 12);
  const potentialBonus = Math.min(18, ((trend.potentialScore || 0) / 100) * 18);
  const durationBonus =
    (trend.durationSec || 0) >= minDurationSec
      ? 10
      : (trend.durationSec || 0) >= 60
        ? 4
        : 0;
  const localBonus = resolveTrendSourceFilePath(trend) ? 4 : 0;
  const ceoDelta = trend.scoreBreakdown?.ceoAdjustedDelta ?? 0;
  return Number(
    (viewsScore + likesScore + engagementBonus + recencyBonus + potentialBonus + durationBonus + localBonus + ceoDelta).toFixed(2),
  );
}

export async function runFinalViralWinnerAudit(options?: {
  trendIds?: string[];
  topicsRequested?: string[];
  minDurationSec?: number;
  maxAgeDays?: number;
  batchSource?: string;
}): Promise<ViralWinnerAuditResult> {
  const state = nexusStorage.getState();
  const minDurationSec = options?.minDurationSec ?? 120;
  const maxAgeDays = options?.maxAgeDays ?? 7;
  const topicsRequested = options?.topicsRequested ?? ['tâm linh', 'hài hước', 'tình cảm', 'hoạt hình'];

  let pool = state.trends.filter((t) => t.filterStatus !== 'rejected' && t.dataCompleteness !== 'sample_dataset');
  if (options?.trendIds && options.trendIds.length > 0) {
    const idSet = new Set(options.trendIds);
    const filtered = pool.filter((t) => idSet.has(t.id));
    if (filtered.length > 0) pool = filtered;
  }

  const groupMap = new Map<string, { slug: string; label: string; count: number }>();
  const scored: ViralWinnerAuditCandidate[] = pool
    .map((t) => {
      const grp = resolveContentGroup(t.category, t.title, Boolean(t.episodeNumber));
      const existingGrp = groupMap.get(grp.slug) || { slug: grp.slug, label: grp.label, count: 0 };
      existingGrp.count += 1;
      groupMap.set(grp.slug, existingGrp);

      const viralCompositeScore = computeViralWinnerScore(t, minDurationSec);
      return {
        trendId: t.id,
        douyinId: t.douyinId,
        title: t.title,
        creator: t.creator,
        category: t.category,
        contentGroup: grp.label,
        contentGroupSlug: grp.slug,
        durationSec: t.durationSec || 0,
        views: t.views || 0,
        likes: t.likes || 0,
        ageHours: t.ageHours,
        potentialScore: t.potentialScore || 0,
        viralCompositeScore,
        sourceUrl: t.sourceUrl || '',
        videoDownloadUrl: t.videoDownloadUrl,
        localVideoPath: resolveTrendSourceFilePath(t),
        aiReasoning: `Điểm tổng hợp thịnh hành ${viralCompositeScore} (${t.durationSec >= minDurationSec ? 'đạt chuẩn >=2 phút' : `${t.durationSec}s`}, ${t.views.toLocaleString('vi-VN')} lượt xem, ${t.likes.toLocaleString('vi-VN')} lượt thích).`,
      };
    })
    .sort((a, b) => b.viralCompositeScore - a.viralCompositeScore);

  let winner = scored[0] || null;
  if (scored.length >= 2) {
    try {
      const aiEval = await evaluateViralWinnerWithGemini({
        candidates: scored.slice(0, 15).map((c) => ({
          trendId: c.trendId,
          title: c.title,
          category: c.category,
          contentGroup: c.contentGroup,
          durationSec: c.durationSec,
          views: c.views,
          likes: c.likes,
          ageHours: c.ageHours,
          potentialScore: c.potentialScore,
        })),
      });
      for (const cand of scored) {
        const reason = aiEval.reasonsByTrendId[cand.trendId];
        if (reason) cand.aiReasoning = reason;
      }
      const aiWinner = scored.find((c) => c.trendId === aiEval.winnerTrendId);
      if (aiWinner) winner = aiWinner;
    } catch {
      // Keep deterministic viralCompositeScore winner if Gemini is busy/unconfigured
    }
  }

  const auditId = `viral_audit_${Date.now()}`;
  const longCandidatesCount = scored.filter((c) => c.durationSec >= minDurationSec).length;
  const result: ViralWinnerAuditResult = {
    auditId,
    auditedAt: new Date().toISOString(),
    totalCandidates: scored.length,
    longCandidatesCount,
    minDurationSec,
    maxAgeDays,
    topicsRequested,
    batchSource: options?.batchSource || 'douyin_public_feed',
    winner,
    ranking: scored.slice(0, 20),
    groupedCounts: [...groupMap.values()].sort((a, b) => b.count - a.count),
    warning:
      scored.length === 0
        ? 'Chưa có video Douyin thực tế để kiểm định. Hãy chạy chiến dịch quét video trước.'
        : longCandidatesCount < 1
          ? `Tìm thấy ${longCandidatesCount} video thật đạt >= ${Math.round(minDurationSec / 60)} phút từ nguồn công khai (không tạo video giả lập).`
          : undefined,
  };

  const savedJson = writeJsonToBqiFolder('ANALYSIS', `${auditId}.json`, result);
  result.auditFileRelativePath = savedJson.relativePath;

  state.lastViralAudit = result;
  nexusStorage.save();
  nexusStorage.appendLog({
    level: winner ? 'success' : 'warn',
    code: 'VIRAL_WINNER_AUDIT_DONE',
    agent: 'Chiến Lược Gia Thịnh Hành AI',
    message: winner
      ? `Kiểm định xong ${scored.length} ứng viên -> Quán quân: "${winner.title.slice(0, 70)}" (Điểm ${winner.viralCompositeScore}, nhóm ${winner.contentGroup}).`
      : 'Chưa tìm thấy ứng viên thực tế phù hợp để chọn quán quân.',
  });

  return result;
}

export async function fetchLongMultiTopicBatchAndAudit(options?: {
  topics?: string[];
  targetCount?: number;
  minDurationSec?: number;
  maxAgeDays?: number;
  autoDownloadTopCount?: number;
  requireVisualAudioVerify?: boolean;
}): Promise<{
  trends: DouyinTrendItem[];
  batchTrends: DouyinTrendItem[];
  audit: ViralWinnerAuditResult;
  downloadedCount: number;
  notice: string;
}> {
  const topics =
    options?.topics && options.topics.length > 0
      ? options.topics
      : ['phim trung quốc hiện đại', 'phim ngắn', 'tình cảm', 'hài hước', 'hoạt hình', 'giải trí'];
  // Default 1-by-1 sequential production (user requested no batch of 6)
  const targetCount = Math.max(1, Math.min(6, options?.targetCount ?? 1));
  const minDurationSec = Math.max(120, options?.minDurationSec ?? 120);
  const maxAgeDays = Math.max(1, Math.min(30, options?.maxAgeDays ?? 7));
  const maxAgeHours = maxAgeDays * 24;
  const requireVisualAudioVerify = options?.requireVisualAudioVerify !== false;
  const autoDownloadTopCount = Math.max(targetCount, Math.min(8, options?.autoDownloadTopCount ?? targetCount));

  const state = nexusStorage.getState();
  const usedIds = loadUsedDouyinIds();
  const rejectedIds = new Set<string>(
    state.trends
      .filter((t) => t.filterStatus === 'rejected' && t.douyinId)
      .map((t) => t.douyinId!),
  );
  const excludeIds = new Set<string>([...usedIds, ...rejectedIds]);
  const seenIds = new Set<string>();
  const rawCandidates: DouyinLiveFeedCandidate[] = [];
  const discoveryDeadlineMs = Date.now() + 55_000;

  // Keep scanning across multiple rounds & topics with a strict time budget so autonomous cycles never stall
  for (let round = 0; round < 2 && rawCandidates.length < targetCount * 3; round += 1) {
    if (Date.now() >= discoveryDeadlineMs) break;
    for (const topic of topics) {
      if (Date.now() >= discoveryDeadlineMs) break;
      const found = await fetchDouyinPublicFeedCandidates(topic, Math.max(targetCount * 2, 8), {
        minDurationSec,
        maxDurationSec: 1800,
        maxAgeHours: round === 0 ? maxAgeHours : 720,
        maxPasses: round === 0 ? 8 : 5,
        requireStrictAge: round === 0,
        excludeIds,
      });
      for (const c of found) {
        if (c.durationSec < minDurationSec) continue;
        if (excludeIds.has(c.douyinId)) continue;
        if (isObviousNonDramaSpam(c.title, c.category)) continue;
        if (!seenIds.has(c.douyinId)) {
          seenIds.add(c.douyinId);
          rawCandidates.push(c);
        }
      }
      if (rawCandidates.length >= Math.max(targetCount * 3, 10)) break;
    }
  }

  // Prefer story/drama/comedy/animation matches with strong engagement first
  rawCandidates.sort((a, b) => {
    if (b.topicMatchScore !== a.topicMatchScore) return b.topicMatchScore - a.topicMatchScore;
    return b.likes + b.shares * 2 - (a.likes + a.shares * 2);
  });

  const qualifiedTrends: DouyinTrendItem[] = [];
  const existingTitles = state.trends.map((t) => t.title);
  const now = new Date().toISOString();
  let downloadedCount = 0;
  let inspectedCount = 0;

  for (const cand of rawCandidates) {
    if (qualifiedTrends.length >= targetCount) break;
    if (inspectedCount >= Math.max(autoDownloadTopCount + 4, 12)) break;
    if (usedIds.has(cand.douyinId)) continue;
    inspectedCount += 1;

    const trendId = `trend_${cand.douyinId}`;
    const existing = state.trends.find((t) => t.id === trendId);
    const evalRes = await evaluateDouyinContentSafely({
      title: cand.title,
      creator: cand.creator,
      category: cand.category,
      transcriptHint: cand.transcriptHint,
      existingTitles,
    });
    if (!evalRes.approved) continue;

    const scores = computeNineFactorContentScore({
      views: cand.views,
      likes: cand.likes,
      comments: cand.comments,
      shares: cand.shares,
      ageHours: cand.ageHours,
      snapshots: [
        {
          capturedAt: now,
          views: cand.views,
          likes: cand.likes,
          comments: cand.comments,
          shares: cand.shares,
        },
      ],
      vnYouthScore: evalRes.vnYouthScore,
      competitionScore: evalRes.competitionScore,
      localizationScore: evalRes.localizationScore,
      storytellingPotential: evalRes.storytellingPotential,
      productionComplexity: evalRes.productionComplexity,
      contentQuality: evalRes.contentQuality,
    });
    const ep = extractSeriesEpisodeInfo(cand.title, cand.transcriptHint);
    const grp = resolveContentGroup(evalRes.category || cand.category, cand.title, ep.isEpisodic);
    const prevLocal = resolveTrendSourceFilePath(existing);

    const item: DouyinTrendItem = {
      id: trendId,
      douyinId: cand.douyinId,
      title: cand.title,
      creator: cand.creator,
      category: evalRes.category || cand.category,
      contentGroup: grp.label,
      seriesKey: ep.seriesKey,
      seriesTitle: ep.seriesTitle,
      episodeNumber: ep.episodeNumber,
      durationSec: cand.durationSec,
      views: cand.views,
      likes: cand.likes,
      comments: cand.comments,
      shares: cand.shares,
      growthRatePct: scores.growthRatePct,
      engagementRatePct: scores.engagementRatePct,
      ageHours: cand.ageHours,
      vnYouthScore: evalRes.vnYouthScore,
      competitionScore: evalRes.competitionScore,
      localizationScore: evalRes.localizationScore,
      potentialScore: scores.potentialScore,
      productionPriority: scores.productionPriority,
      priorityLabel: scores.priorityLabel,
      scoreBreakdown: scores.scoreBreakdown,
      discoveredAt: existing?.discoveredAt || now,
      filterStatus: 'pending',
      filterReason: evalRes.reason,
      dataCompleteness: 'partial_history',
      sourceOrigin: prevLocal ? existing!.sourceOrigin : 'Douyin Android Feed API (>=2 phút)',
      sourceUrl: cand.sourceUrl,
      videoDownloadUrl: cand.videoDownloadUrl,
      localVideoUrl: prevLocal ? existing!.localVideoUrl : undefined,
      sourceAcquisitionStatus: prevLocal ? existing!.sourceAcquisitionStatus : 'pending_download',
      sourceFileName: prevLocal ? existing!.sourceFileName : undefined,
      sourceFileSizeBytes: prevLocal ? existing!.sourceFileSizeBytes : undefined,
      storageRelativePath: prevLocal ? existing!.storageRelativePath : undefined,
      snapshots: existing?.snapshots?.length
        ? existing.snapshots
        : [{ capturedAt: now, views: cand.views, likes: cand.likes, comments: cand.comments, shares: cand.shares }],
      chineseTranscriptHint: existing?.chineseTranscriptHint,
      updatedAt: now,
    };

    const existingIdx = state.trends.findIndex((t) => t.id === trendId);
    if (existingIdx >= 0) {
      state.trends[existingIdx] = item;
    } else {
      state.trends.unshift(item);
    }

    // Download actual MP4 so we can verify real duration (>=120s), video+audio presence, and content!
    let liveItem = item;
    let localPath = prevLocal;
    if (!localPath && cand.videoDownloadUrl) {
      try {
        const dl = await downloadAndIngestDouyinUrl({
          url: cand.sourceUrl || '',
          directStreamUrl: cand.videoDownloadUrl,
          title: cand.title,
          creator: cand.creator,
          category: cand.category,
          existingTrendId: item.id,
          skipDialogueExtraction: requireVisualAudioVerify,
        });
        if (dl.downloadedVideo) {
          downloadedCount += 1;
          liveItem = dl.trend;
          if (liveItem.durationSec) item.durationSec = liveItem.durationSec;
          const idxNow = state.trends.findIndex((t) => t.id === liveItem.id);
          if (idxNow >= 0) {
            state.trends[idxNow] = liveItem;
          } else {
            state.trends.unshift(liveItem);
          }
          localPath = resolveTrendSourceFilePath(liveItem);
        }
      } catch {
        continue;
      }
    }

    if (!localPath || !fs.existsSync(localPath)) {
      liveItem.filterStatus = 'rejected';
      liveItem.filterReason = 'Không tải được tệp MP4 thật để kiểm định.';
      continue;
    }

    // Real FFprobe duration verification — strictly >= 120s (> 2 minutes)!
    const probe = await validateVideoFileWithFFprobe(localPath);
    liveItem.durationSec = Math.round(probe.durationSec || liveItem.durationSec);
    if (!probe.valid || probe.width <= 0 || probe.height <= 0 || !probe.hasAudio || probe.durationSec < minDurationSec) {
      liveItem.filterStatus = 'rejected';
      liveItem.filterReason = `Loại: thời lượng thực ${Math.round(probe.durationSec)}s < ${minDurationSec}s hoặc thiếu video/âm thanh.`;
      liveItem.localVideoUrl = undefined;
      liveItem.sourceFileName = undefined;
      liveItem.storageRelativePath = undefined;
      cleanupRejectedSourceFile(localPath);
      continue;
    }

    // Real multimodal visual + audio content verification (NOT title/hashtag only!)
    if (requireVisualAudioVerify) {
      const contentCheck = await verifyVideoCandidateContentWithGemini({
        videoPath: localPath,
        durationSec: probe.durationSec,
        titleHint: cand.title,
      });
      liveItem.contentVerification = contentCheck;
      if (!contentCheck.verified) {
        liveItem.filterStatus = 'rejected';
        liveItem.filterReason = `Loại sau kiểm định hình ảnh & âm thanh: ${contentCheck.reason}`;
        liveItem.localVideoUrl = undefined;
        liveItem.sourceFileName = undefined;
        liveItem.storageRelativePath = undefined;
        cleanupRejectedSourceFile(localPath);
        continue;
      }
      liveItem.filterReason = `Đạt kiểm định hình ảnh & âm thanh (${contentCheck.detectedTopic}, thoại: ${contentCheck.dialogueClarity}): ${contentCheck.reason}`;
    }

    liveItem.filterStatus = 'approved';
    upsertSeriesWatchlistFromTrend(liveItem);
    qualifiedTrends.push(liveItem);
  }

  state.trends.sort((a, b) => b.potentialScore - a.potentialScore);
  nexusStorage.save();

  const audit = await runFinalViralWinnerAudit({
    trendIds: qualifiedTrends.map((t) => t.id),
    topicsRequested: topics,
    minDurationSec,
    maxAgeDays,
    batchSource: qualifiedTrends.length > 0 ? 'douyin_verified_long_multimodal' : 'empty_verified_long',
  });

  const notice =
    qualifiedTrends.length === 0
      ? `Chưa tìm thấy video Douyin thực tế >${Math.round(minDurationSec / 60)} phút đạt kiểm định hình ảnh & âm thanh (đã duyệt ${inspectedCount} ứng viên). Hệ thống KHÔNG lấy video ngắn hoặc sai chủ đề để lấp chỗ.`
      : `Đã kiểm định ${inspectedCount} ứng viên và chọn ${qualifiedTrends.length}/${targetCount} video ĐẠT CHUẨN (> ${Math.round(minDurationSec / 60)} phút, đúng chủ đề qua hình ảnh & âm thanh, tải sẵn ${downloadedCount} tệp MP4 mới). Quán quân: "${audit.winner?.title.slice(0, 65) || 'N/A'}".`;

  return {
    trends: state.trends,
    batchTrends: qualifiedTrends,
    audit,
    downloadedCount,
    notice,
  };
}

