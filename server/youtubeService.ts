import fs from 'fs';
import type { YouTubeChannelSummary } from '../src/types/nexus.ts';
import { nexusStorage } from './storage.ts';

export const YOUTUBE_DEFAULT_PROJECT_ID = 'gen-lang-client-0844518176';
export const YOUTUBE_DEFAULT_PROJECT_NUMBER = '913987266567';
export const YOUTUBE_REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
] as const;

export function buildYouTubeActivationUrls(projectRef = YOUTUBE_DEFAULT_PROJECT_NUMBER): {
  activationUrl: string;
  analyticsActivationUrl: string;
} {
  const cleanRef = encodeURIComponent(projectRef || YOUTUBE_DEFAULT_PROJECT_NUMBER);
  return {
    activationUrl: `https://console.developers.google.com/apis/api/youtube.googleapis.com/overview?project=${cleanRef}`,
    analyticsActivationUrl: `https://console.developers.google.com/apis/api/youtubeanalytics.googleapis.com/overview?project=${cleanRef}`,
  };
}

export class YouTubeApiError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly activationUrl?: string;
  public readonly analyticsActivationUrl?: string;
  public readonly projectRef?: string;

  constructor(
    message: string,
    httpStatus = 502,
    code = 'YOUTUBE_API_ERROR',
    meta?: { activationUrl?: string; analyticsActivationUrl?: string; projectRef?: string },
  ) {
    super(message);
    this.name = 'YouTubeApiError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.activationUrl = meta?.activationUrl;
    this.analyticsActivationUrl = meta?.analyticsActivationUrl;
    this.projectRef = meta?.projectRef;
  }
}

export interface YouTubeDiagnosticResult {
  ok: boolean;
  code:
    | 'CONNECTED'
    | 'TOKEN_MISSING'
    | 'YOUTUBE_TOKEN_EXPIRED'
    | 'YOUTUBE_API_DISABLED'
    | 'YOUTUBE_PERMISSION_DENIED'
    | 'YOUTUBE_QUOTA_EXCEEDED'
    | 'NO_CHANNEL'
    | 'NETWORK_ERROR';
  message: string;
  nextAction: string;
  activationUrl: string;
  analyticsActivationUrl: string;
  projectRef: string;
  grantedScopes: string[];
  missingScopes: string[];
  channelTitle?: string;
  channelId?: string;
  subscriberCount?: string;
  playlistCount?: number;
  checkedAt: string;
}

export function parseGoogleYouTubeError(status: number, bodyText: string, prefix = 'YouTube API'): YouTubeApiError {
  let reason = '';
  let apiMessage = bodyText;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    apiMessage = parsed.error?.message || bodyText;
    reason = parsed.error?.errors?.[0]?.reason || '';
  } catch {
    // Plain text response
  }

  const projectMatch = apiMessage.match(/project\s+(\d{6,20}|[a-z0-9-]{6,})/i);
  const projectRef = projectMatch?.[1] || YOUTUBE_DEFAULT_PROJECT_NUMBER;
  const { activationUrl, analyticsActivationUrl } = buildYouTubeActivationUrls(projectRef);

  if (status === 401 || reason === 'authError' || /invalid credentials|unauthorized|expired/i.test(apiMessage)) {
    return new YouTubeApiError(
      'YOUTUBE_TOKEN_EXPIRED: Phiên YouTube OAuth đã hết hạn hoặc bị thu hồi. Vui lòng bấm "Kết nối YouTube OAuth" để làm mới token.',
      401,
      'YOUTUBE_TOKEN_EXPIRED',
      { activationUrl, analyticsActivationUrl, projectRef },
    );
  }
  if (reason === 'accessNotConfigured' || /has not been used in project|is disabled/i.test(apiMessage)) {
    return new YouTubeApiError(
      `YOUTUBE_API_DISABLED: YouTube Data API v3 chưa được bật trên Google Cloud Project (${projectRef}). Hãy bấm vào liên kết kích hoạt "YouTube Data API v3" (và "YouTube Analytics API") rồi bấm "Kiểm tra lại". (${apiMessage.slice(0, 160)})`,
      403,
      'YOUTUBE_API_DISABLED',
      { activationUrl, analyticsActivationUrl, projectRef },
    );
  }
  if (reason === 'insufficientPermissions' || reason === 'forbidden' || status === 403) {
    return new YouTubeApiError(
      `YOUTUBE_PERMISSION_DENIED: Tài khoản chưa đủ quyền YouTube (${reason || '403'}). Hãy bấm "Kết nối YouTube OAuth" và tích chọn tất cả quyền YouTube upload & analytics.`,
      403,
      'YOUTUBE_PERMISSION_DENIED',
      { activationUrl, analyticsActivationUrl, projectRef },
    );
  }
  if (reason === 'invalidPublishAt' || /publishAt/i.test(apiMessage)) {
    return new YouTubeApiError(
      'YOUTUBE_INVALID_PUBLISH_AT: Thời gian hẹn giờ xuất bản (publishAt) không hợp lệ hoặc đã ở quá khứ. Vui lòng chọn thời điểm trong tương lai.',
      400,
      'YOUTUBE_INVALID_PUBLISH_AT',
    );
  }
  if (reason === 'uploadLimitExceeded') {
    return new YouTubeApiError(
      'YOUTUBE_UPLOAD_LIMIT: Kênh YouTube đã đạt giới hạn số video tải lên trong ngày. Hãy thử lại sau 24 giờ.',
      429,
      'YOUTUBE_UPLOAD_LIMIT',
    );
  }
  if (reason === 'playlistNotFound') {
    return new YouTubeApiError(
      'YOUTUBE_PLAYLIST_NOT_FOUND: Không tìm thấy playlist đích trên kênh YouTube (có thể đã bị xóa).',
      404,
      'YOUTUBE_PLAYLIST_NOT_FOUND',
    );
  }
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    return new YouTubeApiError(
      'YOUTUBE_QUOTA_EXCEEDED: Đã hết hạn mức YouTube Data API v3 hôm nay.',
      429,
      'YOUTUBE_QUOTA_EXCEEDED',
    );
  }
  return new YouTubeApiError(`${prefix} (${status}): ${apiMessage.slice(0, 240)}`, status >= 400 ? status : 502);
}

function chargeQuota(units: number): void {
  const state = nexusStorage.getState();
  state.quota.youtubeUsedUnits += units;
  nexusStorage.save();
}

export function hasAvailableQuota(requiredUnits: number): boolean {
  const state = nexusStorage.getState();
  return state.quota.youtubeUsedUnits + requiredUnits <= state.quota.youtubeDailyLimit;
}

export async function fetchYouTubeChannelSummary(accessToken: string): Promise<YouTubeChannelSummary | null> {
  if (!hasAvailableQuota(2)) {
    throw new YouTubeApiError('YouTube daily API quota limit reached. Non-essential requests paused.', 429, 'YOUTUBE_QUOTA_EXCEEDED');
  }

  const channelRes = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  chargeQuota(1);

  if (!channelRes.ok) {
    const errText = await channelRes.text();
    throw parseGoogleYouTubeError(channelRes.status, errText, 'YouTube Channels API error');
  }

  const channelData = (await channelRes.json()) as {
    items?: Array<{
      id: string;
      snippet: { title: string; customUrl?: string; thumbnails?: { default?: { url?: string } } };
      statistics: { subscriberCount?: string; videoCount?: string; viewCount?: string };
    }>;
  };

  const ch = channelData.items?.[0];
  if (!ch) return null;

  const playlistRes = await fetch(
    'https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=25',
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  chargeQuota(1);

  let playlists: Array<{ id: string; title: string; itemCount: number }> = [];
  if (playlistRes.ok) {
    const pJson = (await playlistRes.json()) as {
      items?: Array<{
        id: string;
        snippet: { title: string };
        contentDetails?: { itemCount?: number };
      }>;
    };
    playlists = (pJson.items || []).map((p) => ({
      id: p.id,
      title: p.snippet.title,
      itemCount: p.contentDetails?.itemCount || 0,
    }));
  }

  return {
    id: ch.id,
    title: ch.snippet.title,
    customUrl: ch.snippet.customUrl,
    thumbnailUrl: ch.snippet.thumbnails?.default?.url,
    subscriberCount: ch.statistics.subscriberCount || '0',
    videoCount: ch.statistics.videoCount || '0',
    viewCount: ch.statistics.viewCount || '0',
    playlists,
  };
}

export async function queryResumableUploadOffset(
  uploadUri: string,
  totalBytes: number,
): Promise<number> {
  try {
    const checkRes = await fetch(uploadUri, {
      method: 'PUT',
      headers: {
        'Content-Length': '0',
        'Content-Range': `bytes */${totalBytes}`,
      },
    });
    if (checkRes.status === 200 || checkRes.status === 201) {
      return totalBytes;
    }
    if (checkRes.status === 308) {
      const range = checkRes.headers.get('range');
      if (!range) return 0;
      const match = /bytes=0-(\d+)/i.exec(range);
      return match ? Math.min(totalBytes, Number(match[1]) + 1) : 0;
    }
    return -1;
  } catch {
    return -1;
  }
}

export async function uploadVideoToYouTube(input: {
  accessToken: string;
  filePath: string;
  title: string;
  description: string;
  tags: string[];
  publishAtIso?: string;
  playlistId?: string;
  existingUploadUri?: string;
  onSessionCreated?: (uploadUri: string) => void;
}): Promise<{ youtubeVideoId: string; youtubeUrl: string; processingStatus: string }> {
  if (!fs.existsSync(input.filePath)) {
    throw new Error(`Video binary not found on disk: ${input.filePath}`);
  }
  if (!hasAvailableQuota(1600)) {
    throw new Error('YOUTUBE_QUOTA_EXCEEDED: Insufficient daily YouTube quota units for video upload.');
  }

  const fileBuffer = fs.readFileSync(input.filePath);
  const totalBytes = fileBuffer.byteLength;
  const metadata = {
    snippet: {
      title: input.title.slice(0, 100),
      description: input.description.slice(0, 4900),
      tags: input.tags.slice(0, 15),
      categoryId: '24', // Entertainment
      defaultLanguage: 'vi',
      defaultAudioLanguage: 'vi',
    },
    status: input.publishAtIso
      ? {
          privacyStatus: 'private',
          publishAt: input.publishAtIso,
          selfDeclaredMadeForKids: false,
        }
      : {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: false,
        },
  };

  let uploadLocation = input.existingUploadUri || '';
  let resumeOffset = 0;

  if (uploadLocation) {
    const probed = await queryResumableUploadOffset(uploadLocation, totalBytes);
    if (probed >= 0 && probed < totalBytes) {
      resumeOffset = probed;
    } else {
      uploadLocation = '';
    }
  }

  // Step 1: Initiate Resumable Upload Session if none reusable
  if (!uploadLocation) {
    const initRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(totalBytes),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify(metadata),
      },
    );

    if (!initRes.ok) {
      const errText = await initRes.text();
      throw parseGoogleYouTubeError(initRes.status, errText, 'YouTube upload session init failed');
    }

    const loc = initRes.headers.get('location');
    if (!loc) {
      throw new Error('YouTube upload init succeeded but returned no resumable upload Location header.');
    }
    uploadLocation = loc;
    input.onSessionCreated?.(uploadLocation);
  }

  // Step 2: Upload MP4 Binary (full or resumed byte range)
  const chunk = resumeOffset > 0 ? fileBuffer.subarray(resumeOffset) : fileBuffer;
  const uploadHeaders: Record<string, string> = {
    'Content-Type': 'video/mp4',
    'Content-Length': String(chunk.byteLength),
  };
  if (resumeOffset > 0) {
    uploadHeaders['Content-Range'] = `bytes ${resumeOffset}-${totalBytes - 1}/${totalBytes}`;
  }

  const uploadRes = await fetch(uploadLocation, {
    method: 'PUT',
    headers: uploadHeaders,
    body: chunk,
  });
  chargeQuota(1600);

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw parseGoogleYouTubeError(uploadRes.status, errText, 'YouTube binary upload failed');
  }

  const uploaded = (await uploadRes.json()) as {
    id: string;
    status?: { uploadStatus?: string };
  };

  const youtubeVideoId = uploaded.id;
  const youtubeUrl = `https://www.youtube.com/watch?v=${youtubeVideoId}`;

  // Step 3: Add to playlist if specified
  if (input.playlistId && hasAvailableQuota(50)) {
    const plRes = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        snippet: {
          playlistId: input.playlistId,
          resourceId: {
            kind: 'youtube#video',
            videoId: youtubeVideoId,
          },
        },
      }),
    });
    if (plRes.ok) chargeQuota(50);
  }

  return {
    youtubeVideoId,
    youtubeUrl,
    processingStatus: uploaded.status?.uploadStatus || 'uploaded',
  };
}

export async function fetchYouTubeVideoMetrics(
  accessToken: string,
  youtubeVideoId: string,
): Promise<{
  processingStatus: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  avgViewDurationSec: number | null;
  subscribersGained: number | null;
  dataStatus: 'live_youtube' | 'awaiting_youtube_data';
}> {
  if (!hasAvailableQuota(2)) {
    throw new Error('YouTube daily quota reached.');
  }

  const videoRes = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=statistics,processingDetails,status&id=${encodeURIComponent(youtubeVideoId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  chargeQuota(1);

  if (!videoRes.ok) {
    const errText = await videoRes.text();
    throw parseGoogleYouTubeError(videoRes.status, errText, 'YouTube video stats query failed');
  }

  const videoJson = (await videoRes.json()) as {
    items?: Array<{
      processingDetails?: { processingStatus?: string };
      status?: { uploadStatus?: string };
      statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
    }>;
  };

  const item = videoJson.items?.[0];
  if (!item) {
    return {
      processingStatus: 'not_found',
      views: null,
      likes: null,
      comments: null,
      shares: null,
      avgViewDurationSec: null,
      subscribersGained: null,
      dataStatus: 'awaiting_youtube_data',
    };
  }

  const processingStatus =
    item.processingDetails?.processingStatus || item.status?.uploadStatus || 'processing';
  const views = item.statistics?.viewCount !== undefined ? Number(item.statistics.viewCount) : null;
  const likes = item.statistics?.likeCount !== undefined ? Number(item.statistics.likeCount) : null;
  const comments = item.statistics?.commentCount !== undefined ? Number(item.statistics.commentCount) : null;

  let shares: number | null = null;
  let avgViewDurationSec: number | null = null;
  let subscribersGained: number | null = null;

  try {
    const startDate = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
    const endDate = new Date().toISOString().slice(0, 10);
    const analyticsRes = await fetch(
      `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate=${startDate}&endDate=${endDate}&metrics=shares,averageViewDuration,subscribersGained&filters=video==${encodeURIComponent(youtubeVideoId)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    chargeQuota(1);
    if (analyticsRes.ok) {
      const aJson = (await analyticsRes.json()) as { rows?: Array<number[]> };
      const row = aJson.rows?.[0];
      if (row) {
        shares = Number(row[0] ?? 0);
        avgViewDurationSec = Number(row[1] ?? 0);
        subscribersGained = Number(row[2] ?? 0);
      }
    }
  } catch {
    // Analytics API may lag 24-48h for newly uploaded videos; leave null honestly.
  }

  return {
    processingStatus,
    views,
    likes,
    comments,
    shares,
    avgViewDurationSec,
    subscribersGained,
    dataStatus: views !== null ? 'live_youtube' : 'awaiting_youtube_data',
  };
}

export async function diagnoseYouTubeConnection(accessToken?: string): Promise<YouTubeDiagnosticResult> {
  const checkedAt = new Date().toISOString();
  const { activationUrl, analyticsActivationUrl } = buildYouTubeActivationUrls(YOUTUBE_DEFAULT_PROJECT_NUMBER);

  if (!accessToken || !accessToken.trim()) {
    return {
      ok: false,
      code: 'TOKEN_MISSING',
      message: 'Chưa có YouTube OAuth Access Token trong phiên làm việc hiện tại.',
      nextAction: 'Bấm "Kết nối YouTube OAuth" để đăng nhập Google và cấp quyền quản lý/upload kênh YouTube.',
      activationUrl,
      analyticsActivationUrl,
      projectRef: YOUTUBE_DEFAULT_PROJECT_NUMBER,
      grantedScopes: [],
      missingScopes: [...YOUTUBE_REQUIRED_SCOPES],
      checkedAt,
    };
  }

  let grantedScopes: string[] = [];
  let missingScopes: string[] = [...YOUTUBE_REQUIRED_SCOPES];

  try {
    const tokenInfoRes = await fetch(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!tokenInfoRes.ok) {
      return {
        ok: false,
        code: 'YOUTUBE_TOKEN_EXPIRED',
        message: 'Phiên YouTube OAuth Access Token đã hết hạn hoặc không hợp lệ.',
        nextAction: 'Bấm "Làm mới YouTube OAuth" để Google cấp Access Token mới.',
        activationUrl,
        analyticsActivationUrl,
        projectRef: YOUTUBE_DEFAULT_PROJECT_NUMBER,
        grantedScopes: [],
        missingScopes: [...YOUTUBE_REQUIRED_SCOPES],
        checkedAt,
      };
    }
    const tokenInfo = (await tokenInfoRes.json()) as { scope?: string };
    grantedScopes = (tokenInfo.scope || '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    missingScopes = YOUTUBE_REQUIRED_SCOPES.filter((req) => !grantedScopes.includes(req));
  } catch {
    // Non-fatal; proceed to live YouTube Data API probe
  }

  try {
    const summary = await fetchYouTubeChannelSummary(accessToken);
    if (!summary) {
      return {
        ok: false,
        code: 'NO_CHANNEL',
        message: 'Tài khoản Google đã cấp OAuth nhưng chưa có kênh YouTube nào được tạo.',
        nextAction: 'Tạo kênh YouTube cho tài khoản Google này trên youtube.com rồi bấm "Kiểm tra lại".',
        activationUrl,
        analyticsActivationUrl,
        projectRef: YOUTUBE_DEFAULT_PROJECT_NUMBER,
        grantedScopes,
        missingScopes,
        checkedAt,
      };
    }

    return {
      ok: true,
      code: missingScopes.length > 0 ? 'YOUTUBE_PERMISSION_DENIED' : 'CONNECTED',
      message:
        missingScopes.length > 0
          ? `Đã đọc được kênh "${summary.title}", nhưng còn thiếu quyền: ${missingScopes.join(', ')}.`
          : `Kết nối YouTube Data API v3 & kênh "${summary.title}" hoạt động bình thường.`,
      nextAction:
        missingScopes.length > 0
          ? 'Bấm "Làm mới YouTube OAuth" và tích chọn đầy đủ 4 quyền YouTube để tải video & đồng bộ Analytics.'
          : 'Sẵn sàng tải video Long/Shorts lên YouTube.',
      activationUrl,
      analyticsActivationUrl,
      projectRef: YOUTUBE_DEFAULT_PROJECT_NUMBER,
      grantedScopes,
      missingScopes,
      channelTitle: summary.title,
      channelId: summary.id,
      subscriberCount: summary.subscriberCount,
      playlistCount: summary.playlists.length,
      checkedAt,
    };
  } catch (err) {
    if (err instanceof YouTubeApiError) {
      const code =
        err.code === 'YOUTUBE_API_DISABLED' ||
        err.code === 'YOUTUBE_TOKEN_EXPIRED' ||
        err.code === 'YOUTUBE_PERMISSION_DENIED' ||
        err.code === 'YOUTUBE_QUOTA_EXCEEDED'
          ? err.code
          : 'YOUTUBE_PERMISSION_DENIED';
      return {
        ok: false,
        code,
        message: err.message,
        nextAction:
          code === 'YOUTUBE_API_DISABLED'
            ? 'Mở Google Cloud Console bằng nút kích hoạt bên dưới, bật YouTube Data API v3 & YouTube Analytics API, đợi 30 giây rồi bấm "Kiểm tra lại".'
            : 'Bấm "Làm mới YouTube OAuth" để cấp lại token và quyền YouTube.',
        activationUrl: err.activationUrl || activationUrl,
        analyticsActivationUrl: err.analyticsActivationUrl || analyticsActivationUrl,
        projectRef: err.projectRef || YOUTUBE_DEFAULT_PROJECT_NUMBER,
        grantedScopes,
        missingScopes,
        checkedAt,
      };
    }
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: err instanceof Error ? err.message : 'Lỗi kết nối YouTube API.',
      nextAction: 'Kiểm tra mạng máy chủ và thử bấm "Kiểm tra lại".',
      activationUrl,
      analyticsActivationUrl,
      projectRef: YOUTUBE_DEFAULT_PROJECT_NUMBER,
      grantedScopes,
      missingScopes,
      checkedAt,
    };
  }
}
