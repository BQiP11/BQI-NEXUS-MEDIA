import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  CheckCircle2,
  ExternalLink,
  Film,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  TrendingUp,
  Youtube,
} from 'lucide-react';
import { nexusApi, type YouTubeDiagnosticInfo } from '../lib/api';
import {
  getYouTubeAccessToken,
  refreshYouTubeOAuthToken,
  subscribeYouTubeToken,
} from '../lib/firebase';
import type {
  DailyTopSelectionSummary,
  NavPageId,
  PublishScheduleItem,
  SystemSnapshotResponse,
  YouTubeChannelSummary,
} from '../types/nexus';

function toLocalDateTimeInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseLocalDateTimeInput(val: string): string | null {
  if (!val || !val.trim()) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

interface DistributionProps {
  snapshot: SystemSnapshotResponse;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onSelectProject?: (projectId: string) => void;
}

interface PendingConfirmState {
  schedule: PublishScheduleItem;
  publishImmediately: boolean;
  title: string;
  description: string;
  playlistId: string;
  scheduledAtIso: string;
}

export function YouTubePublishingPage({
  snapshot,
  onRefresh,
  onNavigate,
  onNotify,
  onSelectProject,
}: DistributionProps) {
  const [channel, setChannel] = useState<YouTubeChannelSummary | null>(null);
  const [channelChecked, setChannelChecked] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [ytDiag, setYtDiag] = useState<YouTubeDiagnosticInfo | null>(null);
  const [loadingChannel, setLoadingChannel] = useState(false);
  const [hasYtToken, setHasYtToken] = useState(Boolean(getYouTubeAccessToken()));
  const [creatingSlotsFor, setCreatingSlotsFor] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<PendingConfirmState | null>(null);
  const [dailyTop, setDailyTop] = useState<DailyTopSelectionSummary | null>(null);
  const [runningDailyTop, setRunningDailyTop] = useState(false);

  const loadDailyTop = async () => {
    try {
      const data = await nexusApi.getDailyTopSelection();
      setDailyTop(data);
    } catch {
      // Non-fatal preview error
    }
  };

  useEffect(() => {
    void loadDailyTop();
  }, [snapshot.projects.length, snapshot.schedules.length]);

  const handleTriggerDailyTop = async () => {
    setRunningDailyTop(true);
    try {
      const res = await nexusApi.publishDailyTop({ force: true });
      setDailyTop(res.summary);
      await onRefresh();
      onNotify(res.message, res.newlyPublishedCount > 0 ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể bình chọn Top 2 hôm nay.', 'error');
    } finally {
      setRunningDailyTop(false);
    }
  };

  const [draftEdits, setDraftEdits] = useState<
    Record<string, { title: string; description: string; playlistId: string; scheduledAtIso: string }>
  >({});

  const loadChannel = async () => {
    const token = getYouTubeAccessToken();
    setHasYtToken(Boolean(token));
    if (!token) {
      setChannel(null);
      setChannelChecked(false);
      setChannelError(null);
      setYtDiag(null);
      return;
    }
    setLoadingChannel(true);
    setChannelError(null);
    try {
      const diag = await nexusApi.diagnoseYouTube();
      setYtDiag(diag);
      if (diag.ok) {
        const data = await nexusApi.getYouTubeChannel();
        setChannel(data);
        setChannelChecked(true);
      } else {
        setChannel(null);
        setChannelChecked(true);
        setChannelError(diag.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể đọc thông tin kênh YouTube.';
      setChannel(null);
      setChannelChecked(true);
      setChannelError(msg);
      onNotify(msg, 'error');
    } finally {
      setLoadingChannel(false);
    }
  };

  useEffect(() => {
    const unsub = subscribeYouTubeToken((tok) => {
      setHasYtToken(Boolean(tok));
      if (!tok) {
        setChannel(null);
        setChannelChecked(false);
        setYtDiag(null);
      }
    });
    void loadChannel();
    return () => unsub();
  }, []);

  const handleReconnectYouTube = async () => {
    setChannelError(null);
    try {
      const token = await refreshYouTubeOAuthToken();
      setHasYtToken(Boolean(token));
      if (token) {
        onNotify('Đã cấp OAuth YouTube thành công — đang kiểm tra YouTube Data API v3...', 'success');
        await Promise.all([loadChannel(), onRefresh()]);
      } else {
        onNotify('Không nhận được YouTube access token từ Google OAuth.', 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kết nối YouTube OAuth thất bại.';
      setChannelError(msg);
      onNotify(msg, 'error');
    }
  };

  const getDraft = (s: PublishScheduleItem) => {
    return (
      draftEdits[s.id] || {
        title: s.title,
        description: s.description,
        playlistId: s.playlistId || '',
        scheduledAtIso: s.scheduledAtIso,
      }
    );
  };

  const updateDraft = (
    id: string,
    s: PublishScheduleItem,
    patch: Partial<{ title: string; description: string; playlistId: string; scheduledAtIso: string }>,
  ) => {
    const current = getDraft(s);
    setDraftEdits((prev) => ({
      ...prev,
      [id]: { ...current, ...patch },
    }));
  };

  const handleCreateSlots = async (projectId: string) => {
    setCreatingSlotsFor(projectId);
    try {
      await nexusApi.createScheduleSlots(projectId);
      await onRefresh();
      onNotify('Đã tạo 2 lịch xuất bản (Long 16:9 & Shorts 9:16) cho dự án.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tạo lịch thất bại.', 'error');
    } finally {
      setCreatingSlotsFor(null);
    }
  };

  const requestPublishConfirmation = (
    schedule: PublishScheduleItem,
    publishImmediately: boolean,
  ) => {
    if (!getYouTubeAccessToken()) {
      onNotify('Vui lòng kết nối YouTube OAuth trước khi tải video lên kênh.', 'error');
      return;
    }
    const draft = getDraft(schedule);
    setConfirmState({
      schedule,
      publishImmediately,
      title: draft.title.trim() || schedule.title,
      description: draft.description,
      playlistId: draft.playlistId,
      scheduledAtIso: draft.scheduledAtIso,
    });
  };

  const handleConfirmPublish = async () => {
    if (!confirmState) return;
    const target = confirmState;
    setConfirmState(null);
    setPublishingId(target.schedule.id);
    try {
      const updated = await nexusApi.publishSchedule(target.schedule.id, {
        publishImmediately: target.publishImmediately,
        playlistId: target.playlistId || undefined,
        scheduledAtIso: target.scheduledAtIso,
        title: target.title,
        description: target.description,
      });
      await onRefresh();
      onNotify(
        updated.youtubeUrl
          ? `Đã tải lên YouTube thành công (${updated.youtubeVideoId}).`
          : 'Đã cập nhật hàng đợi xuất bản YouTube.',
        'success',
      );
    } catch (err) {
      await onRefresh();
      onNotify(err instanceof Error ? err.message : 'Xuất bản YouTube thất bại.', 'error');
    } finally {
      setPublishingId(null);
    }
  };

  const readyProjects = snapshot.projects.filter(
    (p) =>
      p.qaResult?.passed &&
      !snapshot.schedules.some((s) => s.projectId === p.id),
  );

  const quotaPct = Math.min(
    100,
    Math.round((snapshot.quota.youtubeUsedUnits / snapshot.quota.youtubeDailyLimit) * 100),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Trung tâm Xuất bản YouTube
          </h1>
          <p className="text-sm text-slate-400">
            Xuất bản thực tế qua YouTube Data API v3 (tải lên nối tiếp OAuth 2.0, hẹn giờ đăng &amp; danh sách phát).
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleReconnectYouTube}
            className="flex items-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400"
          >
            <Youtube className="h-3.5 w-3.5" />
            {hasYtToken ? 'Làm mới YouTube OAuth' : 'Kết nối YouTube OAuth'}
          </button>
          <button
            type="button"
            onClick={() => void loadChannel()}
            disabled={loadingChannel}
            className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:border-cyan-400/50 disabled:opacity-50"
          >
            {loadingChannel ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Tải thông tin kênh
          </button>
        </div>
      </div>

      {/* Daily Top-2 Best Videos Selection (After 20:00) */}
      {dailyTop && (
        <div className="nexus-surface rounded-xl border border-emerald-500/25 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Bình chọn Top {dailyTop.topLimit} video tốt nhất trong ngày (tự đăng sau {dailyTop.publishHour}:00)
              </h2>
              <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                Ngày {dailyTop.dateLocal} ({dailyTop.currentLocalTime} · {dailyTop.timezone}) · Đã tạo {dailyTop.totalProducedToday} video · Đạt chuẩn QA + lời thoại dịch Việt: {dailyTop.qualifiedCount} video · Đã đăng Top hôm nay: {dailyTop.publishedIds.length}/{dailyTop.topLimit}
              </p>
            </div>
            <button
              type="button"
              disabled={runningDailyTop || dailyTop.qualifiedCount === 0}
              onClick={() => void handleTriggerDailyTop()}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {runningDailyTop && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Chọn &amp; Đăng Top {dailyTop.topLimit} ngay</span>
            </button>
          </div>

          {dailyTop.candidates.length === 0 ? (
            <p className="text-xs text-slate-400">
              Chưa có video đạt chuẩn QA + có lời thoại dịch Việt (&gt;= 2 phút) trong hôm nay. Hệ thống đang chạy liên tục từng video một không nghỉ để nạp vào danh sách bình chọn.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                    <th className="py-2 pr-3">Hạng</th>
                    <th className="py-2 pr-3">Video</th>
                    <th className="py-2 pr-3 text-right">Điểm CL</th>
                    <th className="py-2 pr-3 text-right">Dịch thoại</th>
                    <th className="py-2 pr-3 text-right">Âm lượng</th>
                    <th className="py-2 pr-3">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyTop.candidates.map((c) => (
                    <tr key={c.projectId} className="border-b border-slate-800/60">
                      <td className="py-2 pr-3 font-mono tabular-nums text-white">#{c.rank}</td>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-white line-clamp-1">{c.title}</div>
                        <div className="text-[10px] text-slate-400">
                          {Math.floor(c.durationSec / 60)}p{c.durationSec % 60}s · {c.reasons.slice(0, 3).join(' · ')}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums font-semibold text-emerald-300">
                        {c.qualityScore}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                        {c.translationAccuracyScore}/100
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                        {c.meanVolumeDb !== null ? `${c.meanVolumeDb} dB` : '—'}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-[11px]">
                        {c.publishedToYouTube ? (
                          <span className="text-emerald-400 font-medium">Đã đăng YouTube</span>
                        ) : c.selectedForTop ? (
                          <span className="text-cyan-300 font-medium">Ứng viên Top {dailyTop.topLimit}</span>
                        ) : (
                          <span className="text-slate-500">Dự phòng</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="nexus-surface rounded-xl p-5 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Trạng thái kênh YouTube</h2>
            <span className="font-mono text-xs text-slate-400">
              {hasYtToken ? 'ĐÃ KẾT NỐI OAUTH' : 'CHƯA KẾT NỐI OAUTH'}
            </span>
          </div>

          {channel ? (
            <div className="mt-4 flex flex-wrap items-center gap-4">
              {channel.thumbnailUrl && (
                <img
                  src={channel.thumbnailUrl}
                  alt={channel.title}
                  className="h-14 w-14 rounded-lg border border-slate-700 object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-base font-bold text-white">{channel.title}</div>
                <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
                  {channel.customUrl || channel.id} · {Number(channel.subscriberCount).toLocaleString('vi-VN')} người đăng ký ·{' '}
                  {Number(channel.videoCount).toLocaleString('vi-VN')} video ·{' '}
                  {Number(channel.viewCount).toLocaleString('vi-VN')} lượt xem
                </div>
              </div>
              <div className="text-right font-mono text-xs text-emerald-400">
                {channel.playlists.length} danh sách phát khả dụng
              </div>
            </div>
          ) : channelError || (ytDiag && !ytDiag.ok) ? (
            <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-xs text-rose-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-rose-300">
                  Chẩn đoán YouTube API ({ytDiag?.code || 'LỖI'}):
                </div>
                {ytDiag?.projectRef && (
                  <span className="font-mono text-[11px] text-amber-300">
                    Dự án GCP #{ytDiag.projectRef}
                  </span>
                )}
              </div>
              <p>{channelError || ytDiag?.message}</p>
              {ytDiag?.nextAction && (
                <p className="text-amber-200">
                  <span className="font-semibold">Cách khắc phục:</span> {ytDiag.nextAction}
                </p>
              )}
              {ytDiag?.missingScopes && ytDiag.missingScopes.length > 0 && ytDiag.code !== 'TOKEN_MISSING' && (
                <p className="font-mono text-[11px] text-slate-300">
                  Quyền còn thiếu: {ytDiag.missingScopes.map((s) => s.split('/').pop()).join(', ')}
                </p>
              )}
              {ytDiag && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href={ytDiag.activationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Bật YouTube Data API v3</span>
                  </a>
                  <a
                    href={ytDiag.analyticsActivationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Bật YouTube Analytics API</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => void loadChannel()}
                    disabled={loadingChannel}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingChannel ? 'animate-spin' : ''}`} />
                    <span>Kiểm tra lại API</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-950/20 p-4 text-xs text-amber-200">
              {hasYtToken
                ? channelChecked
                  ? 'Tài khoản Google này đã cấp quyền OAuth nhưng chưa có kênh YouTube nào được tạo. Hãy tạo một kênh trên youtube.com rồi bấm "Tải thông tin kênh".'
                  : 'Đã có OAuth token. Bấm "Tải thông tin kênh" để lấy danh sách kênh và playlist thực tế.'
                : 'Chưa có YouTube OAuth Access Token trong phiên này (token chỉ giữ tạm theo phiên trình duyệt). Bấm "Kết nối YouTube OAuth" để cấp quyền upload & đọc số liệu.'}
            </div>
          )}
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Hạn mức YouTube API</h2>
            <span className="font-mono text-xs text-cyan-300 tabular-nums">{quotaPct}%</span>
          </div>
          <div className="mt-3 text-2xl font-bold text-white tabular-nums">
            {snapshot.quota.youtubeUsedUnits.toLocaleString('vi-VN')}{' '}
            <span className="text-xs font-normal text-slate-400">
              / {snapshot.quota.youtubeDailyLimit.toLocaleString('vi-VN')} đơn vị
            </span>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${quotaPct >= 85 ? 'bg-rose-500' : 'bg-cyan-400'}`}
              style={{ width: `${quotaPct}%` }}
            />
          </div>
          <p className="mt-3 text-xs text-slate-400">
            Mỗi lượt tải video tốn ~1.600 đơn vị. Khi vượt ngưỡng an toàn, hàng đợi tự chuyển sang trạng thái tạm dừng chờ hạn mức.
          </p>
        </div>
      </div>

      {readyProjects.length > 0 && (
        <div className="nexus-surface rounded-xl p-5">
          <h2 className="text-sm font-semibold text-white">
            Dự án đã đạt kiểm định — Sẵn sàng xếp lịch ({readyProjects.length})
          </h2>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {readyProjects.map((proj) => (
              <div
                key={proj.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-white">
                    {proj.vnTitle || proj.title}
                  </div>
                  <div className="mt-1 font-mono text-xs text-emerald-400 tabular-nums">
                    Video Dài {proj.longDurationSec}s · Shorts {proj.shortDurationSec}s · Đã xóa âm thanh gốc
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {(proj.longVideoUrl || proj.shortVideoUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject?.(proj.id);
                        onNavigate('video-production');
                      }}
                      className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                    >
                      Xem video
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCreateSlots(proj.id)}
                    disabled={creatingSlotsFor === proj.id}
                    className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 whitespace-nowrap"
                  >
                    {creatingSlotsFor === proj.id ? 'Đang tạo...' : 'Tạo 2 lịch đăng'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">
            Hàng đợi xuất bản YouTube ({snapshot.schedules.length})
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('publishing-calendar')}
            className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
          >
            Xem lịch tổng thể &rarr;
          </button>
        </div>

        {snapshot.schedules.length === 0 ? (
          <div className="nexus-surface rounded-xl p-8 text-center text-sm text-slate-400">
            Chưa có video nào trong hàng đợi xuất bản. Hãy chạy dây chuyền sản xuất tại Studio Dựng Video hoặc tạo lịch từ dự án đạt kiểm định.
          </div>
        ) : (
          snapshot.schedules.map((s) => {
            const draft = getDraft(s);
            const isLocked = s.status === 'published' || s.status === 'scheduled';
            const isWorking = publishingId === s.id;

            return (
              <div key={s.id} className="nexus-surface rounded-xl p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
                  <div>
                    <div className="font-mono text-xs text-cyan-300">
                      {s.format === 'long' ? 'VIDEO DÀI 16:9 (1920×1080)' : 'SHORTS 9:16 (1080×1920)'} ·{' '}
                      <span
                        className={
                          s.status === 'published' || s.status === 'scheduled'
                            ? 'text-emerald-400'
                            : s.status === 'failed' || s.status === 'quota_paused'
                              ? 'text-rose-400'
                              : 'text-amber-300'
                        }
                      >
                        {s.status === 'published'
                          ? 'ĐÃ XUẤT BẢN'
                          : s.status === 'scheduled'
                            ? 'ĐÃ HẸN GIỜ'
                            : s.status === 'failed'
                              ? 'LỖI TẢI LÊN'
                              : s.status === 'quota_paused'
                                ? 'TẠM DỪNG HẠN MỨC'
                                : 'CHỜ XUẤT BẢN'}
                      </span>{' '}
                      · Số lần thử: <span className="tabular-nums">{s.uploadAttempts}</span>
                    </div>
                    <div className="mt-1 text-base font-bold text-white">{s.title}</div>
                  </div>

                  {s.youtubeUrl && (
                    <a
                      href={s.youtubeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-1.5 font-mono text-xs text-emerald-300 hover:bg-emerald-900/40"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {s.youtubeVideoId}
                    </a>
                  )}
                </div>

                {s.lastError && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/25 p-3 text-xs text-rose-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <span>{s.lastError}</span>
                  </div>
                )}

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-400">
                        Tiêu đề video YouTube
                      </label>
                      <input
                        type="text"
                        disabled={isLocked}
                        value={draft.title}
                        onChange={(e) => updateDraft(s.id, s, { title: e.target.value })}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-400">
                        Mô tả &amp; Hashtags ({s.hashtags})
                      </label>
                      <textarea
                        rows={3}
                        disabled={isLocked}
                        value={draft.description}
                        onChange={(e) => updateDraft(s.id, s, { description: e.target.value })}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                      />
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-400">
                        Thời gian lên lịch ({s.timezone})
                      </label>
                      <input
                        type="datetime-local"
                        disabled={isLocked}
                        value={toLocalDateTimeInput(draft.scheduledAtIso)}
                        onChange={(e) => {
                          const nextIso = parseLocalDateTimeInput(e.target.value);
                          if (nextIso) {
                            updateDraft(s.id, s, { scheduledAtIso: nextIso });
                          }
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-400">
                        Playlist đích trên kênh
                      </label>
                      <select
                        disabled={isLocked}
                        value={draft.playlistId}
                        onChange={(e) => updateDraft(s.id, s, { playlistId: e.target.value })}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                      >
                        <option value="">-- Không thêm vào playlist --</option>
                        {channel?.playlists.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.title} ({pl.itemCount} videos)
                          </option>
                        ))}
                      </select>
                    </div>

                    {!isLocked && (
                      <div className="flex flex-wrap gap-2 pt-2">
                        <button
                          type="button"
                          disabled={isWorking}
                          onClick={() => requestPublishConfirmation(s, false)}
                          className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                        >
                          {isWorking ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CalendarIcon className="h-3.5 w-3.5" />
                          )}
                          Upload &amp; Hẹn giờ YouTube
                        </button>
                        <button
                          type="button"
                          disabled={isWorking}
                          onClick={() => requestPublishConfirmation(s, true)}
                          className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
                        >
                          <Send className="h-3.5 w-3.5" />
                          Đăng công khai ngay
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
        >
          <div className="nexus-surface w-full max-w-lg rounded-2xl border border-cyan-500/40 p-6 shadow-2xl">
            <div className="flex items-center gap-2.5 text-cyan-300">
              <ShieldCheck className="h-5 w-5" />
              <h3 className="font-display text-lg font-bold text-white">
                Xác nhận tải video lên YouTube
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              Thao tác này sẽ gửi file MP4 thực tế từ máy chủ lên kênh YouTube đã kết nối OAuth và tiêu tốn ~1,600 API quota units.
            </p>

            <div className="mt-4 space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3.5 text-xs">
              <div>
                <span className="text-slate-400">Tiêu đề:</span>{' '}
                <span className="font-semibold text-white">{confirmState.title}</span>
              </div>
              <div>
                <span className="text-slate-400">Định dạng:</span>{' '}
                <span className="font-mono text-cyan-300">
                  {confirmState.schedule.format === 'long' ? 'Long 16:9 (1920×1080)' : 'YouTube Short 9:16 (1080×1920)'}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Chế độ đăng:</span>{' '}
                <span className="font-semibold text-amber-300">
                  {confirmState.publishImmediately
                    ? 'Public ngay sau khi YouTube xử lý xong'
                    : `Private + publishAt (${new Date(confirmState.scheduledAtIso).toLocaleString('vi-VN')})`}
                </span>
              </div>
              {confirmState.playlistId && (
                <div>
                  <span className="text-slate-400">Playlist ID:</span>{' '}
                  <span className="font-mono text-slate-200">{confirmState.playlistId}</span>
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPublish()}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                Xác nhận xuất bản lên YouTube
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function PublishingCalendarPage({ snapshot, onNavigate }: DistributionProps) {
  const sorted = [...snapshot.schedules].sort(
    (a, b) => new Date(a.scheduledAtIso).getTime() - new Date(b.scheduledAtIso).getTime(),
  );

  // Group by local date label
  const grouped = sorted.reduce<Record<string, PublishScheduleItem[]>>((acc, item) => {
    const dayKey = new Date(item.scheduledAtIso).toLocaleDateString('vi-VN', {
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: snapshot.settings.timezone || 'Asia/Ho_Chi_Minh',
    });
    if (!acc[dayKey]) acc[dayKey] = [];
    acc[dayKey].push(item);
    return acc;
  }, {});

  const dayEntries = Object.entries(grouped);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Lịch Xuất bản Tự động
          </h1>
          <p className="text-sm text-slate-400">
            Lịch xuất bản tự động hàng ngày: {snapshot.settings.dailyLongCount} Video Dài (16:9 lúc{' '}
            {snapshot.settings.longPublishHour}:00) &amp; {snapshot.settings.dailyShortCount} Shorts (9:16 lúc{' '}
            {snapshot.settings.shortPublishHour}:00) · {snapshot.settings.timezone}.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('youtube-publishing')}
          className="rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
        >
          Quản lý Xuất bản YouTube
        </button>
      </div>

      {dayEntries.length === 0 ? (
        <div className="nexus-surface rounded-xl p-8 text-center text-sm text-slate-400">
          Lịch xuất bản hiện đang trống. Khi dự án hoàn thành bước kiểm định, hệ thống sẽ tự động xếp khung giờ theo cấu hình.
        </div>
      ) : (
        <div className="space-y-4">
          {dayEntries.map(([dayLabel, items]) => (
            <div key={dayLabel} className="nexus-surface rounded-xl p-5">
              <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
                <h2 className="font-display text-sm font-bold text-cyan-300">{dayLabel}</h2>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {items.length} khung giờ
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3.5"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-slate-400 tabular-nums">
                        {new Date(item.scheduledAtIso).toLocaleTimeString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          timeZone: item.timezone || 'Asia/Ho_Chi_Minh',
                        })}{' '}
                        · {item.format === 'long' ? 'VIDEO DÀI 16:9' : 'SHORTS 9:16'} ·{' '}
                        <span className="text-cyan-300">
                          {item.status === 'published' ? 'ĐÃ ĐĂNG' : item.status === 'scheduled' ? 'ĐÃ HẸN GIỜ' : 'ĐANG CHỜ'}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-sm font-semibold text-white">
                        {item.title}
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-slate-500">
                        {item.hashtags}
                      </div>
                    </div>

                    {item.youtubeUrl ? (
                      <a
                        href={item.youtubeUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 rounded-md border border-emerald-500/40 px-2.5 py-1 font-mono text-xs text-emerald-300 hover:bg-emerald-950/30"
                      >
                        Xem YouTube
                      </a>
                    ) : (
                      <Film className="h-4 w-4 shrink-0 text-slate-500" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AnalyticsReportsPage({ snapshot, onRefresh, onNotify }: DistributionProps) {
  const [periodFilter, setPeriodFilter] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(
    snapshot.reports[0]?.id || null,
  );
  const [expName, setExpName] = useState('');
  const [expHypothesis, setExpHypothesis] = useState('');
  const [expVar1, setExpVar1] = useState('hook_style');
  const [expVar2, setExpVar2] = useState('voice_speed');
  const [expVoice, setExpVoice] = useState<'youthful' | 'storytelling' | 'cinematic' | 'comedic'>('youthful');
  const [expSpeed, setExpSpeed] = useState(1.08);
  const [creatingExp, setCreatingExp] = useState(false);

  const nowMs = Date.now();
  const filteredReports = snapshot.reports.filter((r) => {
    const ageDays = (nowMs - new Date(r.publishedAt || r.createdAt).getTime()) / 86_400_000;
    if (periodFilter === 'daily') return ageDays <= 2;
    if (periodFilter === 'weekly') return ageDays <= 8;
    return ageDays <= 35;
  });
  const selectedReport =
    snapshot.reports.find((r) => r.id === selectedReportId) ||
    filteredReports[0] ||
    snapshot.reports[0] ||
    null;

  const handleSyncReport = async (reportId: string) => {
    if (!getYouTubeAccessToken()) {
      onNotify('Cần kết nối YouTube OAuth tại YouTube Publishing để đồng bộ số liệu thật.', 'error');
      return;
    }
    setSyncingId(reportId);
    try {
      await nexusApi.syncReportMetrics(reportId);
      await onRefresh();
      onNotify('Đã đồng bộ dữ liệu hiệu suất trực tiếp từ YouTube Analytics API.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đồng bộ số liệu thất bại.', 'error');
    } finally {
      setSyncingId(null);
    }
  };

  const handleCreateExp = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingExp(true);
    try {
      const vars = [expVar1, expVar2].filter(Boolean).slice(0, 2);
      await nexusApi.createExperiment({
        name: expName,
        hypothesis: expHypothesis,
        changedVariables: vars,
        variantVoiceProfile: expVoice,
        variantVoiceSpeed: expSpeed,
        variantHookStyle: 'Fast 3s twist hook',
        variantPacingStyle: 'High-tempo storytelling',
      });
      await onRefresh();
      setExpName('');
      setExpHypothesis('');
      onNotify('Đã khởi tạo thử nghiệm kiểm soát (<= 2 biến).', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tạo thử nghiệm thất bại', 'error');
    } finally {
      setCreatingExp(false);
    }
  };

  const handleResolveExp = async (id: string, action: 'promote_winner' | 'rollback') => {
    try {
      await nexusApi.resolveExperiment(id, action);
      await onRefresh();
      onNotify(
        action === 'promote_winner'
          ? 'Đã áp dụng cấu hình chiến thắng vào thiết lập mặc định.'
          : 'Đã rollback an toàn về cấu hình baseline.',
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Thao tác thử nghiệm thất bại', 'error');
    }
  };

  const liveReports = filteredReports.filter((r) => r.dataStatus === 'live_youtube');
  const totalViews = liveReports.reduce((acc, r) => acc + (r.views || 0), 0);
  const totalLikes = liveReports.reduce((acc, r) => acc + (r.likes || 0), 0);
  const totalCost = filteredReports.reduce((acc, r) => acc + (r.estimatedCostUsd || 0), 0);
  const learning = snapshot.performanceLearning;
  const experiments = snapshot.experiments || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Phân tích Hiệu suất &amp; Thử nghiệm Tự học
          </h1>
          <p className="text-sm text-slate-400">
            Báo cáo 21 trường dữ liệu YouTube thực tế, bộ máy tự học hiệu suất và thử nghiệm A/B có kiểm soát (tối đa 2 biến).
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
          {(['daily', 'weekly', 'monthly'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setPeriodFilter(tab)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                periodFilter === tab
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {tab === 'daily' ? 'Hằng ngày' : tab === 'weekly' ? 'Hằng tuần' : 'Hằng tháng'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="nexus-surface rounded-xl p-4">
          <div className="text-xs text-slate-400">Báo cáo trong kỳ</div>
          <div className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
            {filteredReports.length}
          </div>
          <div className="mt-1 font-mono text-xs text-cyan-300 tabular-nums">
            {liveReports.length} đã có số liệu YouTube
          </div>
        </div>
        <div className="nexus-surface rounded-xl p-4">
          <div className="text-xs text-slate-400">Tổng lượt xem xác thực</div>
          <div className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
            {liveReports.length > 0 ? totalViews.toLocaleString('vi-VN') : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">Từ dữ liệu YouTube thực tế</div>
        </div>
        <div className="nexus-surface rounded-xl p-4">
          <div className="text-xs text-slate-400">Tổng lượt thích</div>
          <div className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
            {liveReports.length > 0 ? totalLikes.toLocaleString('vi-VN') : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">Không ước lượng giả lập</div>
        </div>
        <div className="nexus-surface rounded-xl p-4">
          <div className="text-xs text-slate-400">Chi phí sản xuất ước tính</div>
          <div className="mt-1 font-display text-2xl font-bold text-emerald-300 tabular-nums">
            ${totalCost.toFixed(3)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Ưu tiên dịch vụ miễn phí = $0.000</div>
        </div>
      </div>

      {/* Tóm tắt tự học hiệu suất */}
      {learning && (
        <div className="nexus-surface rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-white">
              Bộ máy Tự học Hiệu suất (Từ dữ liệu YouTube thật)
            </h2>
            <span className="font-mono text-[11px] text-amber-300">{learning.dataHonestyNote}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="rounded-xl bg-black/30 border border-white/10 p-3.5 space-y-1">
              <div className="font-semibold text-cyan-300">So sánh Video Dài và Shorts</div>
              <div className="font-mono text-slate-200 tabular-nums">
                Lượt xem TB Video Dài: {learning.longAvgViews ?? '—'} · Giữ chân: {learning.longAvgRetentionPct ? `${learning.longAvgRetentionPct}%` : '—'}
              </div>
              <div className="font-mono text-slate-200 tabular-nums">
                Lượt xem TB Shorts: {learning.shortAvgViews ?? '—'} · Giữ chân: {learning.shortAvgRetentionPct ? `${learning.shortAvgRetentionPct}%` : '—'}
              </div>
              <div className="text-slate-400">Nhóm nổi bật: {learning.topPerformingCategory || 'Chưa đủ dữ liệu'}</div>
            </div>
            <div className="rounded-xl bg-black/30 border border-white/10 p-3.5 space-y-1">
              <div className="font-semibold text-emerald-300">Đề xuất chủ đề tiếp theo</div>
              {learning.recommendedTopics.length === 0 ? (
                <div className="text-slate-400">Hãy quét Douyin Radar để tạo danh sách đề xuất.</div>
              ) : (
                <ul className="space-y-1 text-slate-200">
                  {learning.recommendedTopics.map((t, i) => (
                    <li key={i} className="truncate">· {t}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-xl bg-black/30 border border-white/10 p-3.5 space-y-1">
              <div className="font-semibold text-indigo-300">Phân tích điểm rơi &amp; Mở đầu thu hút</div>
              {learning.dropOffInsights.map((d, i) => (
                <p key={i} className="text-slate-300">· {d}</p>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Controlled Content Experiments */}
      <div className="grid gap-6 lg:grid-cols-12">
        <form onSubmit={handleCreateExp} className="lg:col-span-5 nexus-surface rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-white">
            Tạo Thử nghiệm Có kiểm soát (Tối đa 2 biến)
          </h2>
          <input
            required
            value={expName}
            onChange={(e) => setExpName(e.target.value)}
            placeholder="Tên thử nghiệm (VD: Thử giọng kể chuyện + tốc độ 1.08x)"
            className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
          />
          <input
            required
            value={expHypothesis}
            onChange={(e) => setExpHypothesis(e.target.value)}
            placeholder="Giả thuyết tăng tỷ lệ giữ chân 30 giây đầu..."
            className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              value={expVar1}
              onChange={(e) => setExpVar1(e.target.value)}
              placeholder="Biến 1"
              className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
            />
            <input
              value={expVar2}
              onChange={(e) => setExpVar2(e.target.value)}
              placeholder="Biến 2 (tùy chọn)"
              className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={expVoice}
              onChange={(e) => setExpVoice(e.target.value as typeof expVoice)}
              className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
            >
              <option value="youthful">Giọng trẻ trung</option>
              <option value="storytelling">Giọng kể chuyện</option>
              <option value="cinematic">Giọng điện ảnh</option>
              <option value="comedic">Giọng hài hước</option>
            </select>
            <input
              type="number"
              step={0.02}
              min={0.85}
              max={1.35}
              value={expSpeed}
              onChange={(e) => setExpSpeed(Number(e.target.value))}
              className="px-3 py-2 font-mono text-xs rounded-lg bg-black/40 border border-white/15 text-white"
            />
          </div>
          <button
            type="submit"
            disabled={creatingExp}
            className="w-full py-2 text-xs font-semibold rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white"
          >
            {creatingExp ? 'Đang khởi tạo...' : 'Khởi chạy thử nghiệm A/B'}
          </button>
        </form>

        <div className="lg:col-span-7 nexus-surface rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-white">
            Danh sách Thử nghiệm &amp; Khôi phục An toàn ({experiments.length})
          </h2>
          {experiments.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              Chưa có thử nghiệm nào đang chạy. Tạo thử nghiệm bên trái để so sánh có kiểm soát với cấu hình gốc.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto">
              {experiments.map((exp) => (
                <div key={exp.id} className="p-3 rounded-xl bg-black/30 border border-white/10 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{exp.name}</span>
                    <span className="font-mono text-[11px] text-cyan-300">{exp.status.toUpperCase()}</span>
                  </div>
                  <p className="text-slate-400">{exp.hypothesis} · Biến: [{exp.changedVariables.join(', ')}]</p>
                  <p className="font-mono text-[11px] text-slate-300">{exp.resultSummary}</p>
                  {exp.status === 'active' && (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleResolveExp(exp.id, 'promote_winner')}
                        className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-950/30"
                      >
                        Áp dụng phương án thắng
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveExp(exp.id, 'rollback')}
                        className="px-2.5 py-1 rounded border border-amber-500/40 text-amber-300 hover:bg-amber-950/30"
                      >
                        Khôi phục cấu hình gốc
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {filteredReports.length === 0 ? (
        <div className="nexus-surface rounded-xl p-8 text-center text-sm text-slate-400">
          Chưa có báo cáo xuất bản nào trong khoảng thời gian này. Sau khi video được tải lên YouTube, báo cáo 21 chỉ số sẽ tự động khởi tạo tại đây.
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="nexus-surface overflow-hidden rounded-xl lg:col-span-2">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-900/70 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Video &amp; Định dạng</th>
                    <th className="px-4 py-3 font-semibold">Trạng thái số liệu</th>
                    <th className="px-4 py-3 font-semibold text-right">Lượt xem</th>
                    <th className="px-4 py-3 font-semibold text-right">Giữ chân</th>
                    <th className="px-4 py-3 font-semibold text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredReports.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => setSelectedReportId(r.id)}
                      className={`cursor-pointer transition hover:bg-slate-900/50 ${
                        selectedReport?.id === r.id ? 'bg-cyan-950/20' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{r.title}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {r.format === 'long' ? 'VIDEO DÀI 16:9' : 'SHORTS 9:16'} · {r.durationSec}s · {r.voiceProfile}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-mono text-[11px] ${
                            r.dataStatus === 'live_youtube' ? 'text-emerald-400' : 'text-amber-300'
                          }`}
                        >
                          {r.dataStatus === 'live_youtube'
                            ? 'Dữ liệu YouTube thật'
                            : 'Chưa có dữ liệu từ YouTube'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-white tabular-nums">
                        {r.views !== null ? r.views.toLocaleString('vi-VN') : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-cyan-300 tabular-nums">
                        {r.retentionPct !== null ? `${r.retentionPct}%` : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSyncReport(r.id);
                          }}
                          disabled={syncingId === r.id}
                          className="inline-flex items-center gap-1 rounded border border-cyan-500/40 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-950/40 disabled:opacity-50"
                        >
                          {syncingId === r.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          Đồng bộ YT
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="nexus-surface rounded-xl p-5">
            {selectedReport ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <div className="font-mono text-[11px] text-cyan-300">BÁO CÁO 21 CHỈ SỐ</div>
                    <h3 className="mt-1 text-sm font-bold text-white">{selectedReport.title}</h3>
                  </div>
                  {selectedReport.youtubeUrl && (
                    <a
                      href={selectedReport.youtubeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-cyan-400 hover:text-cyan-300"
                    >
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <dt className="text-slate-500">Nguồn Douyin</dt>
                    <dd className="truncate text-slate-200">{selectedReport.douyinSource}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Mã YouTube</dt>
                    <dd className="font-mono text-slate-200">{selectedReport.youtubeVideoId}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Sản xuất</dt>
                    <dd className="font-mono text-slate-200">
                      {new Date(selectedReport.producedAt).toLocaleDateString('vi-VN')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Xuất bản</dt>
                    <dd className="font-mono text-slate-200">
                      {new Date(selectedReport.publishedAt).toLocaleDateString('vi-VN')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Lượt xem / Thích</dt>
                    <dd className="font-mono text-white tabular-nums">
                      {selectedReport.views !== null ? selectedReport.views.toLocaleString('vi-VN') : '—'} /{' '}
                      {selectedReport.likes !== null ? selectedReport.likes.toLocaleString('vi-VN') : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Bình luận / Chia sẻ</dt>
                    <dd className="font-mono text-white tabular-nums">
                      {selectedReport.comments !== null ? selectedReport.comments.toLocaleString('vi-VN') : '—'} /{' '}
                      {selectedReport.shares !== null ? selectedReport.shares.toLocaleString('vi-VN') : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Tỷ lệ nhấp / Thời gian xem TB</dt>
                    <dd className="font-mono text-cyan-300 tabular-nums">
                      {selectedReport.ctrPct !== null ? `${selectedReport.ctrPct}%` : '—'} ·{' '}
                      {selectedReport.avgViewDurationSec !== null
                        ? `${selectedReport.avgViewDurationSec}s`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Đăng ký mới / Chi phí</dt>
                    <dd className="font-mono text-emerald-300 tabular-nums">
                      +{selectedReport.subscribersGained ?? '—'} · ${selectedReport.estimatedCostUsd.toFixed(3)}
                    </dd>
                  </div>
                </dl>

                <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-white">
                    <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />
                    Đánh giá hiệu suất
                  </div>
                  <p className="mt-1 text-slate-300">{selectedReport.performanceVerdict}</p>
                </div>

                <div className="rounded-lg border border-indigo-500/30 bg-indigo-950/20 p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-indigo-300">
                    <TrendingUp className="h-3.5 w-3.5" />
                    Đề xuất AI Tự học
                  </div>
                  <p className="mt-1 text-slate-200">{selectedReport.nextContentRecommendation}</p>
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-400">Chọn một báo cáo để xem chi tiết 21 chỉ số.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
