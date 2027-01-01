import { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  Film,
  Heart,
  Link2,
  Loader2,
  MapPin,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  Upload,
  Video,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { HackerTerminal } from '../components/HackerTerminal';
import { Nexus3DCommandCenter } from '../components/Nexus3DCommandCenter';
import { VideoPreviewPlayer } from '../components/VideoPreviewPlayer';
import { ensureMediaTicket, nexusApi } from '../lib/api';
import type {
  DouyinTrendItem,
  NavPageId,
  SystemSnapshotResponse,
} from '../types/nexus';

interface SharedPageProps {
  snapshot: SystemSnapshotResponse;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onSelectTrendForStudio: (trend: DouyinTrendItem) => void;
  onSelectProject: (projectId: string) => void;
}

function formatDurationMmSs(sec?: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function ExecutiveCommandCenterPage({
  snapshot,
  onRefresh,
  onNavigate,
  onNotify,
  onSelectProject,
}: SharedPageProps) {
  const [healing, setHealing] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoSummary, setAutoSummary] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resettingVideos, setResettingVideos] = useState(false);

  const liveExec = snapshot.liveExecution;
  const recommendation = snapshot.autopilotRecommendation;
  const isAutopilotRunning = autoRunning || liveExec?.status === 'running';

  const handleOneClickAutopilot = async () => {
    setAutoRunning(true);
    setAutoSummary('Đang khởi chạy dây chuyền tự động từ 3 nguồn kết nối... Quan sát trực tiếp luồng xử lý bên dưới & trong mô hình 3D.');
    try {
      const res = await nexusApi.runOneClickAutonomous({
        async: true,
      });
      if (res.project?.id) {
        onSelectProject(res.project.id);
      }
      await onRefresh();
      const msg =
        res.summaryMessage ||
        'Đã kích hoạt 1-Click Autopilot: Tự động tìm 1 video Douyin MỚI (>= 2 phút, chưa từng làm) → Tách nền/thoại → Dịch chuẩn → Giọng Việt → Render MP4.';
      setAutoSummary(msg);
      onNotify(msg, 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tự động chạy toàn bộ thất bại';
      setAutoSummary(msg);
      onNotify(msg, 'error');
    } finally {
      setAutoRunning(false);
    }
  };

  const handleResetAllVideos = async () => {
    setResettingVideos(true);
    try {
      const res = await nexusApi.resetAllVideos(true);
      await onRefresh();
      setConfirmingReset(false);
      onNotify(
        `Đã reset sạch ${res.clearedProjects} dự án, ${res.clearedTrends} video Douyin và ${res.deletedFiles} tệp media cũ. Cài đặt & API được giữ nguyên.`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể reset dữ liệu video.', 'error');
    } finally {
      setResettingVideos(false);
    }
  };

  const handleSelfHeal = async () => {
    setHealing(true);
    try {
      await nexusApi.runSelfHeal();
      await onRefresh();
      onNotify('Đã hoàn tất kiểm tra sức khỏe tự phục hồi hệ thống.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Self-heal failed', 'error');
    } finally {
      setHealing(false);
    }
  };

  const handleAudit17 = async () => {
    setAuditing(true);
    try {
      const rep = await nexusApi.runSystemAudit();
      await onRefresh();
      onNotify(
        `Audit 17 hệ thống: ${rep.summary.pass} PASS · ${rep.summary.fail} FAIL · ${rep.summary.blocked} BLOCKED · ${rep.summary.notTested} NOT TESTED`,
        rep.summary.fail > 0 ? 'error' : 'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'System audit failed', 'error');
    } finally {
      setAuditing(false);
    }
  };

  const handleOptimizeCycle = async () => {
    setOptimizing(true);
    try {
      const cycle = await nexusApi.runSelfOptimization();
      await onRefresh();
      onNotify(`Chu kỳ tự tối ưu [${cycle.testResult}]: ${cycle.correctiveAction}`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Optimization cycle failed', 'error');
    } finally {
      setOptimizing(false);
    }
  };

  const approvedTrends = snapshot.trends.filter((t) => t.filterStatus === 'approved').length;
  const qaPassedProjects = snapshot.projects.filter((p) => p.qaResult?.passed).length;
  const publishedSlots = snapshot.schedules.filter(
    (s) => s.status === 'published' || s.status === 'scheduled',
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Trung tâm Điều hành Cấp cao
          </h1>
          <p className="text-sm text-slate-400">
            Trung tâm điều hành không gian 3D &amp; điều phối toàn bộ phòng ban AI tự hành chỉ với 1 nút bấm.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleOneClickAutopilot}
            disabled={isAutopilotRunning}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-gradient-to-r from-cyan-400 to-emerald-400 hover:from-cyan-300 hover:to-emerald-300 text-slate-950 flex items-center gap-2 whitespace-nowrap shrink-0 shadow-lg shadow-cyan-500/20 disabled:opacity-60 transition-all"
          >
            {isAutopilotRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
            <span>
              {isAutopilotRunning
                ? `Đang xử lý (${liveExec?.progressPct ?? 0}%)...`
                : 'Chạy Tự Động Toàn Bộ (1 Chạm)'}
            </span>
          </button>
          <button
            type="button"
            onClick={handleSelfHeal}
            disabled={healing}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {healing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5 text-cyan-400" />}
            <span>Tự phục hồi lỗi</span>
          </button>
          <button
            type="button"
            onClick={handleAudit17}
            disabled={auditing}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-indigo-400/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {auditing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5 text-indigo-300" />}
            <span>Kiểm định 17 Hệ thống</span>
          </button>
          <button
            type="button"
            onClick={handleOptimizeCycle}
            disabled={optimizing}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-emerald-400/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {optimizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5 text-emerald-300" />}
            <span>Tự tối ưu</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmingReset((v) => !v)}
            disabled={resettingVideos || isAutopilotRunning}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <span>Reset toàn bộ video</span>
          </button>
        </div>
      </div>

      {confirmingReset && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-rose-100">
            Xóa toàn bộ dự án, video Douyin đã tải, file dựng cũ trong <span className="font-mono">output/</span> và <span className="font-mono">BQI_P11/</span>. Cấu hình, API và OAuth vẫn giữ nguyên.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmingReset(false)}
              disabled={resettingVideos}
              className="px-3 py-1.5 rounded-lg border border-slate-600 text-slate-200 hover:bg-white/10 whitespace-nowrap"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={() => void handleResetAllVideos()}
              disabled={resettingVideos}
              className="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              {resettingVideos && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Xác nhận reset sạch</span>
            </button>
          </div>
        </div>
      )}

      {/* Provenance & Strict Rule Strip */}
      <div className="border-y border-white/10 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
        <span className="font-medium text-cyan-300">Nguồn Douyin thật</span>
        <span className="font-mono text-[11px] text-slate-300">aweme.snssdk.com Android Feed API</span>
        <span>·</span>
        <span>Chuẩn tối thiểu <strong className="text-white tabular-nums">&gt;= 2 phút (120s)</strong></span>
        <span>·</span>
        <span>Kiểm định hình ảnh &amp; lời thoại bằng Gemini</span>
        <span>·</span>
        <span>Chế độ <strong className="text-white">liên tục 1-1 không nghỉ</strong></span>
        <span>·</span>
        <span>Sau <strong className="text-white tabular-nums">20:00</strong> tự chọn <strong className="text-emerald-300">Top 2 tốt nhất</strong> đăng YouTube</span>
      </div>

      {/* 3-Source Connection Strip -> 1-Touch Autopilot */}
      {recommendation && (
        <div className="nexus-surface rounded-2xl p-4 border border-cyan-500/25 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300">
              <Zap className="w-4 h-4" />
              <span>Kết nối trực tiếp 3 nguồn dữ liệu vào nút Chạy Tự Động (1 Chạm)</span>
            </div>
            <span className="text-[11px] font-mono text-emerald-300">
              {recommendation.source !== 'none'
                ? `Đề xuất ưu tiên: ${recommendation.sourceLabel} · ${recommendation.compositeScore} điểm`
                : 'Đang chờ video Douyin thật'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
            <button
              type="button"
              data-agent-target="compliance"
              onClick={() => onNavigate('content-intelligence')}
              className="text-left p-3 rounded-xl bg-black/30 border border-white/10 hover:border-cyan-400/40 transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">1. Phân tích Nội dung AI</span>
                <span className={recommendation.connectedSources.aiAnalysis.active ? 'text-emerald-400 text-[10px] font-mono' : 'text-slate-500 text-[10px] font-mono'}>
                  {recommendation.connectedSources.aiAnalysis.active ? 'ĐÃ KẾT NỐI' : 'CHỜ DỮ LIỆU'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1 line-clamp-1">
                {recommendation.connectedSources.aiAnalysis.summary}
              </p>
            </button>
            <button
              type="button"
              data-agent-target="research"
              onClick={() => onNavigate('video-discovery')}
              className="text-left p-3 rounded-xl bg-black/30 border border-white/10 hover:border-cyan-400/40 transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">2. Khám phá &amp; Nạp Video</span>
                <span className={recommendation.connectedSources.videoDiscovery.active ? 'text-emerald-400 text-[10px] font-mono' : 'text-slate-500 text-[10px] font-mono'}>
                  {recommendation.connectedSources.videoDiscovery.active ? 'SẴN SÀNG MP4' : 'CHƯA CÓ MP4'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1 line-clamp-1">
                {recommendation.connectedSources.videoDiscovery.summary}
              </p>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('douyin-radar')}
              className="text-left p-3 rounded-xl bg-black/30 border border-white/10 hover:border-cyan-400/40 transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">3. Radar Xu hướng Douyin</span>
                <span className={recommendation.connectedSources.douyinRadar.active ? 'text-emerald-400 text-[10px] font-mono' : 'text-slate-500 text-[10px] font-mono'}>
                  {recommendation.connectedSources.douyinRadar.active ? 'ĐANG ĐỒNG BỘ' : 'CHỜ QUÉT'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1 line-clamp-1">
                {recommendation.connectedSources.douyinRadar.summary}
              </p>
            </button>
          </div>
          {recommendation.source !== 'none' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-cyan-950/25 border border-cyan-500/25 px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <p className="text-white font-medium truncate">
                  Ứng viên số 1: {recommendation.title}
                </p>
                <p className="text-[11px] text-cyan-200/90 mt-0.5">
                  Lý do chọn: {recommendation.reasons.join(' · ')}
                </p>
              </div>
              <button
                type="button"
                disabled={isAutopilotRunning}
                onClick={handleOneClickAutopilot}
                className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-xs whitespace-nowrap disabled:opacity-50"
              >
                Sản xuất ngay video này
              </button>
            </div>
          )}
        </div>
      )}

      {/* 1-Click Full Autopilot & Live Execution Detail Bar */}
      <div
        className={`nexus-surface rounded-xl p-4 border space-y-3 ${
          liveExec?.status === 'error'
            ? 'border-rose-500/45 bg-rose-950/25'
            : 'border-cyan-500/30'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Sparkles
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                liveExec?.status === 'error' ? 'text-rose-400' : 'text-cyan-400'
              }`}
            />
            <div className="space-y-1">
              <p className="text-xs font-semibold text-white">
                Chế độ Toàn Tự Động 1 Chạm (Chấp nhận 100% video · Không hiện phụ đề · Theo dõi 3D trực tiếp)
              </p>
              {liveExec && liveExec.status !== 'idle' ? (
                <div className="space-y-0.5 text-xs">
                  <p
                    className={`font-mono flex items-center gap-1.5 ${
                      liveExec.status === 'error' ? 'text-rose-300' : 'text-cyan-300'
                    }`}
                  >
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span>Vị trí đang xử lý: {liveExec.currentLocation} ({liveExec.progressPct}%)</span>
                  </p>
                  <p className="text-slate-200">
                    <span className="font-semibold text-white">
                      {liveExec.status === 'error' ? 'Lý do dừng:' : 'Đang làm gì:'}
                    </span>{' '}
                    {liveExec.errorMessage || liveExec.currentAction}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-300">
                  {autoSummary || 'Nhấn "Chạy Tự Động Toàn Bộ (1 Chạm)" hoặc ra lệnh bằng giọng nói để xem quá trình chạy qua từng trạm trong không gian 3D.'}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {liveExec?.status === 'error' && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('video-discovery')}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 whitespace-nowrap"
                >
                  Dán URL / Tải MP4 thật
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('douyin-radar')}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/15 whitespace-nowrap"
                >
                  Mở Douyin Radar
                </button>
              </>
            )}
            {snapshot.projects[0] && (
              <button
                type="button"
                onClick={() => {
                  onSelectProject(snapshot.projects[0].id);
                  onNavigate('video-production');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/15 whitespace-nowrap"
              >
                Xem sản phẩm mới nhất
              </button>
            )}
          </div>
        </div>

        {liveExec && liveExec.status !== 'idle' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-white/10">
            {liveExec.steps.map((step) => (
              <div
                key={step.department}
                className={`rounded-lg border p-2 text-[11px] ${
                  step.status === 'running'
                    ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-100'
                    : step.status === 'completed'
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                      : step.status === 'failed'
                        ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                        : 'border-white/10 bg-black/30 text-slate-400'
                }`}
              >
                <div className="font-mono font-semibold truncate">
                  {step.index + 1}. {step.locationName.split(' (')[0]}
                </div>
                <div className="mt-0.5 truncate text-[10px] opacity-85">{step.detail}</div>
              </div>
            ))}
          </div>
        )}

        {(() => {
          const latestFinished = snapshot.projects.find(
            (p) =>
              (p.outputLongUrl || p.longVideoUrl) &&
              (p.status === 'ready_to_publish' || p.status === 'published' || p.id === liveExec?.projectId),
          );
          if (!latestFinished) return null;
          const previewSrc = latestFinished.outputLongUrl || latestFinished.longVideoUrl || '';
          return (
            <div className="mt-3 pt-3 border-t border-emerald-500/25 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-7">
                <VideoPreviewPlayer
                  src={previewSrc}
                  downloadUrl={latestFinished.outputLongDownloadUrl}
                  poster={latestFinished.longThumbUrl}
                  fileName={`long_${latestFinished.id}.mp4`}
                  cacheKey={latestFinished.updatedAt}
                  className="w-full aspect-video rounded-xl bg-black border border-emerald-500/30"
                />
              </div>
              <div className="lg:col-span-5 space-y-2 text-xs">
                <div className="font-display font-semibold text-emerald-300">
                  Video thành phẩm sẵn sàng xem &amp; tải xuống
                </div>
                <p className="text-white font-medium line-clamp-2">
                  {latestFinished.vnTitle || latestFinished.title}
                </p>
                <p className="text-slate-400 font-mono text-[11px]">
                  Thời lượng: {latestFinished.longDurationSec}s · Chuẩn MP4 H.264/AAC · Lưu tại output/
                </p>
                {latestFinished.audioSeparation && (
                  <p className="text-[11px] text-emerald-200/85 bg-emerald-500/10 border border-emerald-500/25 rounded-lg p-2">
                    {latestFinished.audioSeparation.notes}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onSelectProject(latestFinished.id);
                    onNavigate('video-production');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 text-xs font-medium"
                >
                  Mở Xưởng Hậu Kỳ (16:9 &amp; 9:16)
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* 3D Command Center Viewport */}
      <Nexus3DCommandCenter
        departments={snapshot.departments}
        projects={snapshot.projects}
        liveExecution={snapshot.liveExecution}
        onNavigate={onNavigate}
      />

      {/* 4-Column Executive KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="nexus-surface rounded-xl p-4 space-y-1">
          <p className="text-xs text-slate-400">Video đã thu thập &amp; chấp nhận</p>
          <p className="font-mono text-2xl font-semibold text-white tabular-nums">
            {approvedTrends} <span className="text-xs font-normal text-slate-500">/ {snapshot.trends.length}</span>
          </p>
          <p className="text-[11px] text-cyan-400">Douyin 7 ngày · Chấp nhận 100%</p>
        </div>
        <div className="nexus-surface rounded-xl p-4 space-y-1">
          <p className="text-xs text-slate-400">Chế độ tự hành hệ thống</p>
          <p className="font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            TỰ HÀNH
          </p>
          <p className="text-[11px] text-emerald-300">Tự động duyệt · Hoàn tất toàn bộ</p>
        </div>
        <div className="nexus-surface rounded-xl p-4 space-y-1">
          <p className="text-xs text-slate-400">Dự án đạt kiểm định QA</p>
          <p className="font-mono text-2xl font-semibold text-white tabular-nums">
            {qaPassedProjects} <span className="text-xs font-normal text-slate-500">/ {snapshot.projects.length}</span>
          </p>
          <p className="text-[11px] text-violet-400">16:9 + 9:16 sạch audio gốc · không phụ đề</p>
        </div>
        <div className="nexus-surface rounded-xl p-4 space-y-1">
          <p className="text-xs text-slate-400">Video đã lên lịch / đăng YouTube</p>
          <p className="font-mono text-2xl font-semibold text-white tabular-nums">
            {publishedSlots}
          </p>
          <p className="text-[11px] text-sky-400">Hạn mức: {snapshot.quota.youtubeUsedUnits} / {snapshot.quota.youtubeDailyLimit}</p>
        </div>
      </div>

      {/* Phân nhóm Nội dung Đã hoàn thành & Theo dõi Series */}
      {((snapshot.contentGroups && snapshot.contentGroups.length > 0) ||
        (snapshot.seriesWatchlist && snapshot.seriesWatchlist.length > 0)) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {snapshot.contentGroups && snapshot.contentGroups.length > 0 && (
            <div className="nexus-surface rounded-xl p-4 space-y-2.5 border border-cyan-500/20">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-cyan-300">
                  Phân nhóm Nội dung Đã hoàn thành ({snapshot.contentGroups.length} nhóm)
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('asset-library')}
                  className="text-[11px] text-cyan-400 hover:text-cyan-300"
                >
                  Mở Kho lưu trữ &rarr;
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {snapshot.contentGroups.map((g) => (
                  <div
                    key={g.slug}
                    className="rounded-lg border border-white/10 bg-black/35 px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-white">{g.group}</span>
                    <span className="ml-2 font-mono text-[11px] text-emerald-400">
                      {g.projectCount} dự án · {g.fileCount} tệp
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {snapshot.seriesWatchlist && snapshot.seriesWatchlist.length > 0 && (
            <div className="nexus-surface rounded-xl p-4 space-y-2.5 border border-violet-500/25">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-violet-300">
                  Series Nhiều Tập Đang Ghi Nhớ ({snapshot.seriesWatchlist.length})
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('douyin-radar')}
                  className="text-[11px] text-violet-300 hover:text-violet-200"
                >
                  Quét tập mới &rarr;
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {snapshot.seriesWatchlist.slice(0, 6).map((w) => (
                  <div
                    key={w.seriesKey}
                    className="rounded-lg border border-white/10 bg-black/35 px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-white">{w.seriesTitle}</span>
                    <span className="ml-2 font-mono text-[11px] text-cyan-300">
                      Đã lấy Tập {w.lastEpisodeNumber} &rarr; Chờ Tập {w.nextEpisodeNumber}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Department Spatial Status Grid & Active Projects */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 nexus-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-white">
              Trạng thái 9 Phòng ban AI
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('ai-workforce')}
              className="text-xs text-cyan-400 hover:text-cyan-300"
            >
              Chi tiết nhân sự AI
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {snapshot.departments.map((dept) => (
              <button
                key={dept.id}
                type="button"
                onClick={() => onNavigate(dept.targetPage)}
                className="text-left p-3.5 rounded-xl bg-black/30 border border-white/10 hover:border-cyan-500/40 transition-colors space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-white truncate">{dept.name}</span>
                  <span
                    className={`text-[11px] font-medium whitespace-nowrap ${
                      dept.status === 'active'
                        ? 'text-cyan-400'
                        : dept.status === 'error'
                        ? 'text-rose-400'
                        : dept.status === 'warning'
                        ? 'text-amber-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {dept.status.toUpperCase()}
                  </span>
                </div>
                <p className="text-xs text-slate-400 truncate">{dept.agentTitle}</p>
                <p className="text-[11px] text-slate-300 truncate">{dept.currentTask}</p>
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 nexus-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-white">
              Dự án sản xuất gần đây
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('video-production')}
              className="text-xs text-cyan-400 hover:text-cyan-300"
            >
              Mở Studio dựng
            </button>
          </div>

          {snapshot.projects.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <Film className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-xs text-slate-400">
                Chưa có dự án nào. Chỉ cần bấm 1 nút Tự động Hoàn toàn hoặc tạo dự án từ bất kỳ video nào.
              </p>
              <button
                type="button"
                onClick={handleOneClickAutopilot}
                disabled={isAutopilotRunning}
                className="px-3.5 py-1.5 text-xs font-semibold bg-cyan-500 text-slate-950 rounded-lg disabled:opacity-60"
              >
                {isAutopilotRunning ? 'Đang chạy...' : 'Chạy Tự Động 1-Click'}
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
              {snapshot.projects.slice(0, 8).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    onSelectProject(p.id);
                    onNavigate('video-production');
                  }}
                  className="w-full text-left p-3 rounded-xl bg-black/30 border border-white/10 hover:border-cyan-500/40 transition-colors space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white truncate">{p.vnTitle || p.title}</span>
                    <span className="text-[11px] font-mono text-cyan-300 shrink-0">{p.status}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                    {p.contentGroup && <span className="text-emerald-300">Nhóm: {p.contentGroup}</span>}
                    {p.episodeNumber && <span className="text-violet-300">· Tập {p.episodeNumber}</span>}
                    <span>· Giọng đọc: {p.voiceProfile}</span>
                    <span>
                      · Audio:{' '}
                      {p.audioSeparation
                        ? 'Đã tách thoại/giữ nền'
                        : p.originalAudioPurged
                          ? 'Đã xử lý'
                          : 'Chưa xử lý'}
                    </span>
                    <span>· Kiểm định: {p.qaResult?.passed ? 'Đạt chuẩn' : 'Chờ kiểm tra'}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* CEO Daily Executive Report (V1.1 Section XI) */}
      <div className="nexus-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Báo cáo Điều hành Hàng ngày (Ban Giám Đốc)
            </h2>
            <p className="text-xs text-slate-400">
              Ngày {snapshot.dailyExecutiveReport.reportDate} · Ngân sách: 0 VND (Ưu tiên dịch vụ miễn phí) · Trạng thái tài nguyên:{' '}
              <span className="font-mono text-cyan-300">
                {snapshot.resourceManager.overallStatus.toUpperCase()}
              </span>
            </p>
          </div>
          <div className="font-mono text-xs text-slate-400 tabular-nums">
            Xử lý TB: {snapshot.dailyExecutiveReport.avgProcessingTimeMs}ms · Tự phục hồi:{' '}
            <span className="text-emerald-400">{snapshot.dailyExecutiveReport.autoHealedCount}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Đã nghiên cứu</div>
            <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
              {snapshot.dailyExecutiveReport.totalResearchedVideos}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Bị loại</div>
            <div className="mt-1 font-mono text-lg font-bold text-rose-300 tabular-nums">
              {snapshot.dailyExecutiveReport.rejectedVideos}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Đủ điều kiện</div>
            <div className="mt-1 font-mono text-lg font-bold text-cyan-300 tabular-nums">
              {snapshot.dailyExecutiveReport.eligibleVideos}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Đã sản xuất</div>
            <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
              {snapshot.dailyExecutiveReport.producedProjects}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Đạt kiểm định</div>
            <div className="mt-1 font-mono text-lg font-bold text-emerald-400 tabular-nums">
              {snapshot.dailyExecutiveReport.qaPassedProjects}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Đã xuất bản</div>
            <div className="mt-1 font-mono text-lg font-bold text-indigo-300 tabular-nums">
              {snapshot.dailyExecutiveReport.publishedVideos}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3">
            <div className="text-slate-400">Tác vụ lỗi</div>
            <div className="mt-1 font-mono text-lg font-bold text-amber-300 tabular-nums">
              {snapshot.dailyExecutiveReport.failedOrDeadLetterJobs}
            </div>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2 text-xs">
          <div className="rounded-lg bg-black/30 border border-white/10 p-3 space-y-1">
            <div className="font-semibold text-cyan-300">Hiệu suất Video Dài (16:9) &amp; Shorts (9:16)</div>
            <div className="font-mono text-slate-300 tabular-nums">
              Video Dài ({snapshot.dailyExecutiveReport.longPerformanceSummary.count}):{' '}
              {snapshot.dailyExecutiveReport.longPerformanceSummary.totalViews !== null
                ? `${snapshot.dailyExecutiveReport.longPerformanceSummary.totalViews.toLocaleString('vi-VN')} lượt xem`
                : 'Chờ đồng bộ YouTube'}
            </div>
            <div className="font-mono text-slate-300 tabular-nums">
              Video Ngắn Shorts ({snapshot.dailyExecutiveReport.shortPerformanceSummary.count}):{' '}
              {snapshot.dailyExecutiveReport.shortPerformanceSummary.totalViews !== null
                ? `${snapshot.dailyExecutiveReport.shortPerformanceSummary.totalViews.toLocaleString('vi-VN')} lượt xem`
                : 'Chờ đồng bộ YouTube'}
            </div>
          </div>
          <div className="rounded-lg bg-black/30 border border-white/10 p-3 space-y-1">
            <div className="font-semibold text-amber-300">Điểm nghẽn &amp; Vấn đề cần xử lý</div>
            {snapshot.dailyExecutiveReport.bottleneckDepartment && (
              <div className="font-mono text-[11px] text-rose-300">
                Điểm nghẽn: {snapshot.dailyExecutiveReport.bottleneckDepartment}
              </div>
            )}
            {snapshot.dailyExecutiveReport.pendingIssues.length === 0 ? (
              <div className="text-emerald-400">Hệ thống ổn định — không có cảnh báo tồn đọng.</div>
            ) : (
              <ul className="space-y-1 text-slate-300">
                {snapshot.dailyExecutiveReport.pendingIssues.slice(0, 3).map((issue, idx) => (
                  <li key={idx}>· {issue}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {/* Live Hacker Terminal */}
      <HackerTerminal
        logs={snapshot.logs}
        liveExecution={snapshot.liveExecution}
        jobs={snapshot.jobs}
      />
    </div>
  );
}

export function AIWorkforcePage({ snapshot, onRefresh, onNotify }: SharedPageProps) {
  const [runningHealth, setRunningHealth] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);

  const handleHealthCheck = async () => {
    setRunningHealth(true);
    try {
      await nexusApi.runSelfHeal();
      await onRefresh();
      onNotify('Đã cập nhật trạng thái Self-Healing cho toàn bộ Agent & hàng đợi.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi kiểm tra hệ thống', 'error');
    } finally {
      setRunningHealth(false);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId);
    try {
      await nexusApi.retryJob(jobId);
      await onRefresh();
      onNotify('Đã đưa công việc trở lại hàng đợi từ checkpoint gần nhất.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Khôi phục job thất bại', 'error');
    } finally {
      setRetryingJobId(null);
    }
  };

  const dlqCount = snapshot.jobs.filter((j) => j.status === 'dead_letter' || j.isDeadLetter).length;
  const pausedCount = snapshot.jobs.filter((j) => j.status === 'paused_quota').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Nhân sự AI &amp; Hàng đợi Bền vững</h1>
          <p className="text-sm text-slate-400">
            Cấu trúc 9 phòng ban AI chuyên trách · Điểm khôi phục từng bước · Hàng đợi lỗi ({dlqCount}) · Tạm dừng hạn mức ({pausedCount}).
          </p>
        </div>
        <button
          type="button"
          onClick={handleHealthCheck}
          disabled={runningHealth}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-2 whitespace-nowrap"
        >
          {runningHealth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
          <span>Chạy Tự phục hồi &amp; Khôi phục Hàng đợi</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {snapshot.departments.map((dept) => (
          <div key={dept.id} className="nexus-surface rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base font-semibold text-white">{dept.name}</h3>
              <span
                className={`text-xs font-mono ${
                  dept.status === 'active'
                    ? 'text-cyan-400'
                    : dept.status === 'error'
                    ? 'text-rose-400'
                    : dept.status === 'warning'
                    ? 'text-amber-300'
                    : 'text-slate-400'
                }`}
              >
                {dept.status.toUpperCase()}
              </span>
            </div>
            <p className="text-xs text-violet-300">{dept.agentTitle}</p>
            <p className="text-xs text-slate-300">{dept.currentTask}</p>
            {dept.responsibilities && (
              <div className="text-[11px] text-slate-400 space-y-1 pt-1 border-t border-white/5">
                <p><span className="text-slate-300">Trách nhiệm:</span> {dept.responsibilities}</p>
                <p><span className="text-slate-300">Đầu vào:</span> {dept.inputs}</p>
                <p><span className="text-slate-300">Đầu ra:</span> {dept.outputs}</p>
                <p><span className="text-cyan-300">Bàn giao:</span> {dept.handoffCondition}</p>
              </div>
            )}
            <div className="pt-2 border-t border-white/10 grid grid-cols-2 gap-1 text-[11px] font-mono text-slate-400 tabular-nums">
              <span>Đang chạy: {dept.activeJobs}</span>
              <span>Hoàn thành: {dept.completedJobs}</span>
              <span>Lỗi/Chờ: {dept.failedJobs ?? 0} ({dept.errorRatePct ?? 0}%)</span>
              <span>TB: {dept.avgDurationMs ?? 0}ms</span>
            </div>
          </div>
        ))}
      </div>

      <div className="nexus-surface rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-white">Hàng đợi Tác vụ Bền vững &amp; Khôi phục</h2>
          <span className="text-xs font-mono text-slate-400 tabular-nums">{snapshot.jobs.length} tác vụ</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-black/30 text-slate-400 border-b border-white/10">
              <tr>
                <th className="py-3 px-4 font-medium">Tác vụ / Công đoạn</th>
                <th className="py-3 px-4 font-medium">Bộ phận &amp; Tiến độ</th>
                <th className="py-3 px-4 font-medium">Trạng thái / Phân loại lỗi</th>
                <th className="py-3 px-4 font-medium text-right">Thử lại</th>
                <th className="py-3 px-4 font-medium">Kết quả / Điểm lưu</th>
                <th className="py-3 px-4 font-medium text-right">Khôi phục</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {snapshot.jobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    Hàng đợi trống. Khởi chạy một dự án để theo dõi các bước thực thi từng Agent.
                  </td>
                </tr>
              ) : (
                snapshot.jobs.slice(0, 40).map((job) => {
                  const canRetry =
                    job.status === 'dead_letter' ||
                    job.status === 'failed' ||
                    job.status === 'needs_intervention' ||
                    job.status === 'paused_quota';
                  return (
                    <tr key={job.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-mono text-cyan-300">{job.stage}</div>
                        <div className="font-mono text-[10px] text-slate-500">{job.id}</div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="text-slate-200">{job.agentName}</div>
                        <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                          {job.progress ?? 0}% {job.resourceUsage ? `· ${job.resourceUsage.durationMs}ms` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-mono ${
                            job.status === 'completed'
                              ? 'text-emerald-400'
                              : job.status === 'dead_letter' || job.status === 'failed' || job.status === 'needs_intervention'
                              ? 'text-rose-400'
                              : job.status === 'paused_quota'
                              ? 'text-amber-300'
                              : 'text-cyan-400'
                          }`}
                        >
                          {job.status}
                        </span>
                        {job.errorCategory && (
                          <div className="font-mono text-[10px] text-slate-400">{job.errorCategory}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {job.retryCount}/{job.maxRetries}
                      </td>
                      <td className="py-2.5 px-4 text-slate-300 max-w-md truncate">
                        {job.errorDescription || job.outputSummary || job.inputSummary}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {canRetry ? (
                          <button
                            type="button"
                            onClick={() => void handleRetryJob(job.id)}
                            disabled={retryingJobId === job.id}
                            className="rounded border border-cyan-500/40 px-2.5 py-1 font-mono text-[11px] text-cyan-300 hover:bg-cyan-950/40 disabled:opacity-50"
                          >
                            {retryingJobId === job.id ? '...' : 'Thử lại'}
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function DouyinTrendRadarPage({
  snapshot,
  onRefresh,
  onNavigate,
  onNotify,
  onSelectTrendForStudio,
}: SharedPageProps) {
  const [scanning, setScanning] = useState(false);
  const [searchTopic, setSearchTopic] = useState('');
  const [searchCount, setSearchCount] = useState(5);
  const [searching, setSearching] = useState(false);
  const [uploadingTrendId, setUploadingTrendId] = useState<string | null>(null);
  const [retryingUrlId, setRetryingUrlId] = useState<string | null>(null);
  const [topLimit, setTopLimit] = useState<10 | 20 | 50>(10);
  const [filterMode, setFilterMode] = useState<'all' | 'approved' | 'rising'>('all');
  const [previewTrend, setPreviewTrend] = useState<DouyinTrendItem | null>(null);
  const [runningTrendId, setRunningTrendId] = useState<string | null>(null);
  const [selectedBatchTopics, setSelectedBatchTopics] = useState<string[]>([
    'tâm linh',
    'hài hước',
    'tình cảm',
    'hoạt hình',
  ]);
  const [runningBatch, setRunningBatch] = useState(false);
  const [auditingViral, setAuditingViral] = useState(false);
  const [publishingWinner, setPublishingWinner] = useState(false);

  const toggleBatchTopic = (topic: string) => {
    setSelectedBatchTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic],
    );
  };

  const handleRunLongBatchAndAudit = async () => {
    setRunningBatch(true);
    try {
      const [res] = await Promise.all([
        nexusApi.fetchLongBatchAndAudit({
          topics: selectedBatchTopics.length > 0 ? selectedBatchTopics : ['phim trung quốc hiện đại', 'phim ngắn', 'tình cảm', 'hài hước'],
          targetCount: 1,
          minDurationSec: 120,
          maxAgeDays: 7,
          autoDownloadTopCount: 1,
        }),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      onNotify(res.notice, res.batchTrends.length > 0 ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Chiến dịch quét video dài thất bại', 'error');
    } finally {
      setRunningBatch(false);
    }
  };

  const handleRunViralAuditOnly = async () => {
    setAuditingViral(true);
    try {
      const audit = await nexusApi.runViralWinnerAudit({
        minDurationSec: 120,
        maxAgeDays: 7,
        topicsRequested: selectedBatchTopics,
      });
      await onRefresh();
      onNotify(
        audit.winner
          ? `Quán quân kiểm định: "${audit.winner.title.slice(0, 60)}" (${audit.winner.viralCompositeScore} điểm).`
          : 'Chưa có đủ dữ liệu video thật để kiểm định thịnh hành.',
        audit.winner ? 'success' : 'info',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kiểm định thịnh hành thất bại', 'error');
    } finally {
      setAuditingViral(false);
    }
  };

  const handlePublishWinner = async (trendId?: string) => {
    setPublishingWinner(true);
    try {
      await nexusApi.publishViralWinner({ trendId, async: true });
      await onRefresh();
      onNotify('Đã khởi chạy dựng & chuẩn bị đăng YouTube cho video thắng cuộc.', 'info');
      onNavigate('command-center');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể khởi chạy video thắng cuộc', 'error');
    } finally {
      setPublishingWinner(false);
    }
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      const [res] = await Promise.all([nexusApi.scanDouyinTrends(true), ensureMediaTicket()]);
      await onRefresh();
      onNotify(res.notice, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Quét xu hướng thất bại', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleSearchTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchTopic.trim()) return;
    setSearching(true);
    try {
      const [res] = await Promise.all([
        nexusApi.searchDouyinTrends(searchTopic.trim(), searchCount),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      onNotify(res.notice, res.downloadedCount > 0 ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tìm kiếm Douyin thất bại', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleAttachMp4ToTrend = async (trend: DouyinTrendItem, file: File) => {
    setUploadingTrendId(trend.id);
    try {
      const [res] = await Promise.all([
        nexusApi.uploadMediaAsset(file, {
          trendId: trend.id,
          douyinUrl: trend.sourceUrl,
          title: trend.title,
          creator: trend.creator,
          category: trend.category,
        }),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      onNotify(
        `Đã nạp & kiểm định FFprobe file MP4 thật vào ${res.bqiRelativePath || 'BQI_P11/01_DOUYIN_SOURCES/'}.`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tải MP4 lên thất bại', 'error');
    } finally {
      setUploadingTrendId(null);
    }
  };

  const handleRetryDownloadFromUrl = async (trend: DouyinTrendItem) => {
    const targetUrl = (trend.sourceUrl || trend.videoDownloadUrl || '').trim();
    if (!targetUrl) return;
    setRetryingUrlId(trend.id);
    try {
      const [res] = await Promise.all([
        nexusApi.importDouyinUrl({
          url: targetUrl,
          directStreamUrl: trend.videoDownloadUrl,
          existingTrendId: trend.id,
          title: trend.title,
          creator: trend.creator,
          category: trend.category,
          chineseTranscriptHint: trend.chineseTranscriptHint,
        }),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      onNotify(res.notice, res.downloadedVideo ? 'success' : 'error');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Thử tải lại từ URL thất bại', 'error');
    } finally {
      setRetryingUrlId(null);
    }
  };

  const handleOpenPreview = async (item: DouyinTrendItem) => {
    await ensureMediaTicket();
    setPreviewTrend(item);
  };

  const handleRunTrendAutopilot = async (item: DouyinTrendItem) => {
    if (!item.localVideoUrl) {
      onNotify(
        'Mục này chưa có file MP4 Douyin thật. Hãy tìm link MP4 hợp lệ hoặc bấm "Tải MP4 lên" ngay trên dòng này.',
        'error',
      );
      return;
    }
    setRunningTrendId(item.id);
    try {
      await nexusApi.runOneClickAutonomous({
        trendId: item.id,
        sourceAssetUrl: item.localVideoUrl,
        async: true,
      });
      await onRefresh();
      onNotify(`Đã kích hoạt 1 Chạm cho "${item.title}" — chuyển sang Không gian 3D Điều hành để theo dõi trực tiếp.`, 'info');
      onNavigate('command-center');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi chạy tự động', 'error');
    } finally {
      setRunningTrendId(null);
    }
  };

  const filtered = snapshot.trends
    .filter((t) => {
      if (filterMode === 'approved') return t.filterStatus === 'approved';
      if (filterMode === 'rising') return t.growthRatePct >= 80;
      return true;
    })
    .slice(0, topLimit);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Radar Xu hướng Douyin (7 Ngày)</h1>
          <p className="text-sm text-slate-400">
            Tìm kiếm &amp; tải video Douyin thật vào BQI_P11/01_DOUYIN_SOURCES/, tự động ghi nhớ tập tiếp theo nếu là phim nhiều tập.
          </p>
        </div>

        <button
          type="button"
          onClick={handleScan}
          disabled={scanning}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
        >
          {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          <span>Quét Radar &amp; Chấm điểm</span>
        </button>
      </div>

      {/* Real Douyin Topic Search Bar */}
      <form onSubmit={handleSearchTopic} className="nexus-surface rounded-xl p-4 border border-cyan-500/30 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300">
          <Search className="w-4 h-4" />
          <span>Tìm kiếm video Douyin thực tế theo chủ đề</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <input
            required
            value={searchTopic}
            onChange={(e) => setSearchTopic(e.target.value)}
            placeholder="VD: phim ngắn tổng tài, hài tình huống, mèo thông minh..."
            className="md:col-span-7 px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
          />
          <select
            value={searchCount}
            onChange={(e) => setSearchCount(Number(e.target.value))}
            className="md:col-span-2 px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
          >
            <option value={3}>3 video</option>
            <option value={5}>5 video</option>
            <option value={8}>8 video</option>
          </select>
          <button
            type="submit"
            disabled={searching}
            className="md:col-span-3 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            <span>{searching ? 'Đang tìm & tải MP4...' : 'Tìm trên Douyin'}</span>
          </button>
        </div>
      </form>

      {/* Long Video Multi-Topic Batch Campaign (>3 min, 7 days, >=6 videos) */}
      <div className="nexus-surface rounded-2xl p-4 border border-violet-500/35 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Trophy className="w-4 h-4 text-amber-300" />
              <span>Tìm 1 Video Douyin Đạt Chuẩn (&gt;=2 phút · xử lý tuần tự)</span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Quét từng video thật từ Douyin Android Feed API, kiểm định FFprobe + hình ảnh/âm thanh bằng Gemini, hoàn tất video này mới chuyển sang video kế tiếp.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={auditingViral}
              onClick={() => void handleRunViralAuditOnly()}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-400/35 text-amber-200 hover:bg-amber-500/15 flex items-center gap-1.5 disabled:opacity-50"
            >
              {auditingViral ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              <span>Kiểm định Thịnh hành</span>
            </button>
            <button
              type="button"
              disabled={runningBatch}
              onClick={() => void handleRunLongBatchAndAudit()}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-violet-500 hover:bg-violet-400 text-white flex items-center gap-1.5 disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{runningBatch ? 'Đang quét & kiểm định...' : 'Tìm 1 video thật (>=2 phút)'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['tâm linh', 'hài hước', 'tình cảm', 'hoạt hình'] as const).map((topic) => {
            const active = selectedBatchTopics.includes(topic);
            return (
              <button
                key={topic}
                type="button"
                onClick={() => toggleBatchTopic(topic)}
                className={`px-3 py-1 text-xs rounded-lg border transition-colors ${
                  active
                    ? 'bg-violet-500/25 border-violet-400/60 text-violet-100 font-medium'
                    : 'bg-black/30 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                {topic.charAt(0).toUpperCase() + topic.slice(1)}
              </button>
            );
          })}
        </div>

        {snapshot.lastViralAudit?.groupedCounts && snapshot.lastViralAudit.groupedCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-300">
            <span className="text-slate-400">Phân nhóm:</span>
            {snapshot.lastViralAudit.groupedCounts.map((g) => (
              <span key={g.slug} className="px-2 py-0.5 rounded bg-black/40 border border-white/10">
                {g.label}: <strong className="text-cyan-300">{g.count}</strong>
              </span>
            ))}
          </div>
        )}

        {snapshot.lastViralAudit?.winner && (
          <div className="rounded-xl bg-amber-950/25 border border-amber-400/40 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                <Trophy className="w-3.5 h-3.5" />
                <span>
                  Quán quân Kiểm định Thịnh hành · {snapshot.lastViralAudit.winner.viralCompositeScore} điểm · Nhóm: {snapshot.lastViralAudit.winner.contentGroup}
                </span>
              </div>
              <p className="text-sm font-medium text-white truncate">
                {snapshot.lastViralAudit.winner.title}
              </p>
              <p className="text-xs text-amber-100/80">
                {formatDurationMmSs(snapshot.lastViralAudit.winner.durationSec)} ·{' '}
                {snapshot.lastViralAudit.winner.views.toLocaleString('vi-VN')} lượt xem ·{' '}
                {snapshot.lastViralAudit.winner.likes.toLocaleString('vi-VN')} lượt thích —{' '}
                {snapshot.lastViralAudit.winner.aiReasoning}
              </p>
            </div>
            <button
              type="button"
              disabled={publishingWinner}
              onClick={() => void handlePublishWinner(snapshot.lastViralAudit?.winner?.trendId)}
              className="px-4 py-2 text-xs font-bold rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              {publishingWinner ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              <span>Dựng &amp; Đăng YouTube (Video Thắng Cuộc)</span>
            </button>
          </div>
        )}
        {snapshot.lastViralAudit?.warning && (
          <p className="text-[11px] text-amber-300/90">{snapshot.lastViralAudit.warning}</p>
        )}
      </div>

      {/* Adapter Transparency Notice */}
      <div className="nexus-surface rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-xs font-semibold text-amber-300">
            Trạng thái nguồn dữ liệu: {snapshot.douyinAdapter.configured ? 'Kết nối API Đối tác Douyin' : 'Tìm kiếm Douyin Trực tiếp / Dán Link / Nạp MP4'}
          </p>
          <p className="text-xs text-slate-400">{snapshot.douyinAdapter.note}</p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('video-discovery')}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-white whitespace-nowrap"
        >
          Nạp link Douyin hoặc tải MP4
        </button>
      </div>

      {/* Series Nhiều Tập Đang Theo Dõi */}
      {snapshot.seriesWatchlist && snapshot.seriesWatchlist.length > 0 && (
        <div className="nexus-surface rounded-xl p-4 border border-violet-500/30 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-violet-300">
                Series Nhiều Tập Đang Theo Dõi (Tự nhớ tập tiếp theo: {snapshot.seriesWatchlist.length})
              </h2>
              <p className="text-[11px] text-slate-400">
                Khi phát hiện video theo tập/phần, hệ thống tự ghi nhớ và ưu tiên lấy tập kế tiếp trong các lần quét Douyin sau.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {snapshot.seriesWatchlist.map((w) => (
              <div
                key={w.seriesKey}
                className="rounded-lg bg-black/35 border border-white/10 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white truncate">{w.seriesTitle}</span>
                  <span className="font-mono text-[10px] text-cyan-300 shrink-0">{w.category}</span>
                </div>
                <div className="font-mono text-[11px] text-slate-300">
                  Tập gần nhất: <span className="text-emerald-400">Tập {w.lastEpisodeNumber}</span> · Sẵn sàng lấy tiếp:{' '}
                  <span className="text-amber-300">Tập {w.nextEpisodeNumber}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Inline Playable Douyin Video Player */}
      {previewTrend && (
        <div className="nexus-surface rounded-2xl p-5 border border-cyan-500/40 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] text-cyan-400">
                TRÌNH PHÁT VIDEO DOUYIN NGUỒN · {previewTrend.douyinId} · {previewTrend.sourceOrigin}
              </p>
              <h2 className="font-display text-base font-semibold text-white mt-0.5">{previewTrend.title}</h2>
              <p className="text-xs text-slate-400">
                Kênh: {previewTrend.creator} · {previewTrend.category} · {previewTrend.durationSec}s
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreviewTrend(null)}
              className="rounded-lg p-1.5 text-slate-400 hover:text-white"
              aria-label="Đóng trình phát video"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
            <div className="md:col-span-5">
              {previewTrend.localVideoUrl ? (
                <div className="max-w-[260px] mx-auto">
                  <VideoPreviewPlayer
                    src={previewTrend.localVideoUrl}
                    downloadUrl={previewTrend.localVideoUrl}
                    fileName={previewTrend.sourceFileName || `${previewTrend.id}.mp4`}
                    autoPlay
                    cacheKey={previewTrend.updatedAt || previewTrend.id}
                    className="w-full aspect-[9/16] rounded-xl bg-black border border-white/15"
                  />
                </div>
              ) : (
                <div className="w-full max-w-[260px] mx-auto aspect-[9/16] rounded-xl bg-black/50 border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-400 p-4 text-center">
                  Chưa có tệp MP4 Douyin thật. Hãy tìm kiếm theo chủ đề, thử tải từ URL hoặc tải tệp .mp4 lên.
                </div>
              )}
            </div>
            <div className="md:col-span-7 space-y-3 text-xs">
              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10 space-y-1">
                <p className="font-mono text-[11px] text-amber-300">Lời thoại / Nội dung gốc tiếng Trung:</p>
                <p className="text-slate-200 leading-relaxed">
                  {previewTrend.chineseTranscriptHint || 'Chưa có transcript chi tiết.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleRunTrendAutopilot(previewTrend)}
                  disabled={runningTrendId === previewTrend.id}
                  className="px-4 py-2 text-xs font-bold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {runningTrendId === previewTrend.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                  <span>1-Click Hoàn tất &amp; Xem 3D</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectTrendForStudio(previewTrend);
                    onNavigate('editorial-studio');
                  }}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/15"
                >
                  <span>Chuyển sang Phòng Biên tập</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-black/40 rounded-lg border border-white/10">
          {([
            { id: 'all', label: 'Tất cả (Chấp nhận 100%)' },
            { id: 'approved', label: 'Sẵn sàng sản xuất' },
            { id: 'rising', label: 'Tăng nhanh' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filterMode === tab.id ? 'bg-cyan-500 text-slate-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 p-1 bg-black/40 rounded-lg border border-white/10">
          {([10, 20, 50] as const).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setTopLimit(n)}
              className={`px-3 py-1.5 text-xs font-mono rounded-md transition-colors ${
                topLimit === n ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Top {n}
            </button>
          ))}
        </div>
      </div>

      {/* Trend Table */}
      <div className="nexus-surface rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-black/30 text-slate-400 border-b border-white/10">
              <tr>
                <th className="py-3 px-4 font-medium">Video &amp; Nguồn Douyin</th>
                <th className="py-3 px-4 font-medium text-right">Thời lượng</th>
                <th className="py-3 px-4 font-medium text-right">Lượt xem / Thích</th>
                <th className="py-3 px-4 font-medium text-right">Tăng trưởng</th>
                <th className="py-3 px-4 font-medium text-right">Hợp giới trẻ VN</th>
                <th className="py-3 px-4 font-medium text-right">Điểm tiềm năng</th>
                <th className="py-3 px-4 font-medium">Trạng thái duyệt</th>
                <th className="py-3 px-4 font-medium text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Chưa có dữ liệu xu hướng. Nhấn "Quét Video Douyin &amp; Chấm điểm" hoặc nạp nguồn ở Video Discovery.
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 max-w-xs">
                      <p className="font-medium text-white truncate">{item.title}</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {item.creator} · {item.category} ·{' '}
                        {item.dataCompleteness === 'sample_dataset'
                          ? 'Dữ liệu mẫu đánh giá'
                          : item.sourceOrigin}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        {item.contentGroup && (
                          <span className="font-mono text-[10px] text-emerald-300">
                            [{item.contentGroup}]
                          </span>
                        )}
                        {item.episodeNumber && (
                          <span className="font-mono text-[10px] text-violet-300">
                            Tập {item.episodeNumber}
                          </span>
                        )}
                        {item.priorityLabel && (
                          <span className="font-mono text-[10px] text-cyan-300">{item.priorityLabel}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      <span className={item.durationSec >= 120 ? 'text-emerald-300 font-semibold' : 'text-slate-300'}>
                        <Clock className="w-3 h-3 inline mr-1 opacity-70" />
                        {formatDurationMmSs(item.durationSec)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      <div>{item.views.toLocaleString('vi-VN')}</div>
                      <div className="text-[10px] text-rose-300">
                        <Heart className="w-2.5 h-2.5 inline mr-0.5" />
                        {item.likes.toLocaleString('vi-VN')}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-cyan-400">
                      +{item.growthRatePct}%
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                      {item.vnYouthScore}/100
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-white">
                      {item.potentialScore}
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      {item.sourceAcquisitionStatus === 'downloaded' ? (
                        <p className="font-medium text-emerald-400">MP4 Thật (Đã tải từ nguồn)</p>
                      ) : item.sourceAcquisitionStatus === 'uploaded_local' ? (
                        <p className="font-medium text-cyan-400">MP4 Thật (Đã nạp &amp; FFprobe OK)</p>
                      ) : item.sourceAcquisitionStatus === 'blocked_access' ? (
                        <p className="font-medium text-amber-300">Bị WAF/CAPTCHA Douyin chặn</p>
                      ) : (
                        <p className="font-medium text-slate-300">Chưa có file MP4 thật</p>
                      )}
                      <p className="text-[11px] text-slate-400 truncate" title={item.acquisitionError || item.filterReason}>
                        {item.acquisitionError || item.storageRelativePath || item.filterReason}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {item.localVideoUrl ? (
                          <button
                            type="button"
                            onClick={() => void handleOpenPreview(item)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 hover:bg-indigo-500/30 inline-flex items-center gap-1"
                          >
                            <Video className="w-3.5 h-3.5" />
                            <span>Xem video</span>
                          </button>
                        ) : (
                          <>
                            {(item.sourceUrl || item.videoDownloadUrl) && item.dataCompleteness !== 'sample_dataset' && (
                              <button
                                type="button"
                                disabled={retryingUrlId === item.id}
                                onClick={() => void handleRetryDownloadFromUrl(item)}
                                className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-cyan-500/15 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/25 inline-flex items-center gap-1 disabled:opacity-50"
                                title="Thử tải lại tệp MP4 trực tiếp từ URL nguồn"
                              >
                                {retryingUrlId === item.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Link2 className="w-3.5 h-3.5" />
                                )}
                                <span>Tải lại URL</span>
                              </button>
                            )}
                            <label className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-amber-500/15 text-amber-200 border border-amber-400/40 hover:bg-amber-500/25 inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="file"
                                accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) void handleAttachMp4ToTrend(item, f);
                                  e.target.value = '';
                                }}
                              />
                              {uploadingTrendId === item.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                              <span>Tải MP4 thật</span>
                            </label>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={runningTrendId === item.id || !item.localVideoUrl}
                          onClick={() => void handleRunTrendAutopilot(item)}
                          title={
                            item.localVideoUrl
                              ? 'Khởi chạy 1-Click từ video Douyin thật này'
                              : 'Cần tải MP4 thật hoặc nhập URL MP4 hợp lệ trước'
                          }
                          className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          {runningTrendId === item.id && <Loader2 className="w-3 h-3 animate-spin" />}
                          <span>1-Click Hoàn tất</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectTrendForStudio(item);
                            onNavigate('editorial-studio');
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/25"
                        >
                          Chuyển biên tập
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function VideoDiscoveryPage({ snapshot, onRefresh, onNavigate, onNotify }: SharedPageProps) {
  const [title, setTitle] = useState('');
  const [creator, setCreator] = useState('');
  const [category, setCategory] = useState('Phim ngắn tình cảm');
  const [sourceUrl, setSourceUrl] = useState('');
  const [transcriptZh, setTranscriptZh] = useState('');
  const [durationSec, setDurationSec] = useState(30);
  const [views, setViews] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [importUrl, setImportUrl] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [runningTrendId, setRunningTrendId] = useState<string | null>(null);

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await nexusApi.ingestManualTrend({
        title,
        creator,
        category,
        views,
        likes: 0,
        comments: 0,
        shares: 0,
        sourceUrl,
        chineseTranscriptHint: transcriptZh,
        durationSec,
      });
      await onRefresh();
      setTitle('');
      setCreator('');
      setSourceUrl('');
      setTranscriptZh('');
      onNotify('Đã nạp nguồn video vào kho Video Discovery.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi nạp nguồn', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const [res] = await Promise.all([
        nexusApi.uploadMediaAsset(file),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      onNotify(`Đã nạp & kiểm định FFprobe tệp MP4 nguồn "${res.asset.name}".`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tải lên thất bại', 'error');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setImportingUrl(true);
    try {
      const [res] = await Promise.all([
        nexusApi.importDouyinUrl({
          url: importUrl.trim(),
          title: importTitle.trim() || undefined,
        }),
        ensureMediaTicket(),
      ]);
      await onRefresh();
      setImportUrl('');
      setImportTitle('');
      onNotify(res.notice, res.downloadedVideo ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Nạp video từ URL thất bại', 'error');
    } finally {
      setImportingUrl(false);
    }
  };

  const playableTrends = snapshot.trends.filter((t) => Boolean(t.localVideoUrl));

  const rec = snapshot.autopilotRecommendation;
  const handleRunRecommended = async () => {
    setRunningTrendId(rec?.trendId || '__auto__');
    try {
      await nexusApi.runOneClickAutonomous({ async: true });
      await onRefresh();
      onNotify(
        'Đã kích hoạt dây chuyền tự động tìm & sản xuất 1 video Douyin MỚI (>= 2 phút, không trùng video cũ).',
        'info',
      );
      onNavigate('command-center');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Chạy 1-Chạm thất bại', 'error');
    } finally {
      setRunningTrendId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Khám phá &amp; Kho Video Douyin</h1>
          <p className="text-sm text-slate-400">
            Dán trực tiếp link Douyin / link MP4, tải tệp video nguồn lên máy chủ FFmpeg, và xem trực tiếp tất cả video Douyin trong hệ thống.
          </p>
        </div>
        <button
          type="button"
          disabled={runningTrendId !== null}
          onClick={() => void handleRunRecommended()}
          className="px-4 py-2 text-xs font-bold rounded-lg bg-gradient-to-r from-cyan-400 to-emerald-400 hover:from-cyan-300 hover:to-emerald-300 text-slate-950 flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
        >
          {runningTrendId !== null ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          <span>Chạy Tự Động 1-Chạm (Nguồn đề xuất)</span>
        </button>
      </div>

      {/* Direct Douyin URL / MP4 Importer */}
      <form onSubmit={handleImportUrl} className="nexus-surface rounded-2xl p-5 border border-cyan-500/30 space-y-3">
        <div className="flex items-center gap-2 text-cyan-300">
          <Link2 className="w-4 h-4" />
          <h2 className="font-display text-base font-semibold text-white">
            Nạp Video Trực tiếp từ Link Douyin hoặc URL MP4
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <input
            required
            type="url"
            value={importUrl}
            onChange={(e) => setImportUrl(e.target.value)}
            placeholder="https://v.douyin.com/... hoặc https://.../video.mp4"
            className="md:col-span-6 px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
          />
          <input
            value={importTitle}
            onChange={(e) => setImportTitle(e.target.value)}
            placeholder="Tiêu đề tùy chọn (nếu link không có metadata)"
            className="md:col-span-4 px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
          />
          <button
            type="submit"
            disabled={importingUrl}
            className="md:col-span-2 px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {importingUrl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
            <span>{importingUrl ? 'Đang tải...' : 'Tải Video URL'}</span>
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form onSubmit={handleIngest} className="lg:col-span-7 nexus-surface rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-white">Nạp metadata nguồn video</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2 space-y-1.5">
              <label className="text-xs text-slate-300">Tiêu đề video nguồn *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="VD: Tập 12 - Cú twist quán mì đêm khuya"
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300">Kênh / Nhà sản xuất gốc</label>
              <input
                value={creator}
                onChange={(e) => setCreator(e.target.value)}
                placeholder="VD: XingChen Studio"
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300">Thể loại ưu tiên</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
              >
                <option value="Phim ngắn tình cảm">Phim ngắn tình cảm</option>
                <option value="Phim hài">Phim hài</option>
                <option value="Phim hành động">Phim hành động</option>
                <option value="Hoạt hình">Hoạt hình</option>
                <option value="Kể chuyện & Twist">Kể chuyện & Twist</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300">URL nguồn gốc</label>
              <input
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300">Thời lượng (giây)</label>
                <input
                  type="number"
                  min={8}
                  value={durationSec}
                  onChange={(e) => setDurationSec(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-black/40 border border-white/15 text-white"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300">Lượt xem ghi nhận</label>
                <input
                  type="number"
                  min={0}
                  value={views}
                  onChange={(e) => setViews(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-black/40 border border-white/15 text-white"
                />
              </div>
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <label className="text-xs text-slate-300">Lời thoại / Tóm tắt tiếng Trung (tùy chọn)</label>
              <textarea
                rows={3}
                value={transcriptZh}
                onChange={(e) => setTranscriptZh(e.target.value)}
                placeholder="Dán lời thoại tiếng Trung hoặc để AI nhận dạng trực tiếp từ tệp video tải lên..."
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-2"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>Lưu vào Kho Discovery</span>
          </button>
        </form>

        <div className="lg:col-span-5 nexus-surface rounded-2xl p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Tải lên tệp Video MP4 gốc (Tối đa 250MB)</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Video tải lên sẽ được hệ thống FFmpeg tự động xóa 100% luồng âm thanh tiếng Trung gốc, nhận dạng thoại bằng Gemini 3.5 Transcribe và dựng song song hai bản 16:9 / 9:16.
            </p>
            <label className="block border border-dashed border-cyan-500/40 rounded-xl p-6 text-center cursor-pointer hover:bg-cyan-500/5 transition-colors">
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                onChange={handleFileUpload}
                className="hidden"
              />
              {uploading ? (
                <Loader2 className="w-6 h-6 text-cyan-400 animate-spin mx-auto mb-2" />
              ) : (
                <Upload className="w-6 h-6 text-cyan-400 mx-auto mb-2" />
              )}
              <span className="text-xs font-medium text-white block">
                {uploading ? 'Đang tải tệp lên máy chủ...' : 'Chọn tệp video nguồn có bản quyền'}
              </span>
            </label>
          </div>

          <div className="space-y-2 pt-4 border-t border-white/10">
            <p className="text-xs font-medium text-slate-300">Tệp nguồn đã tải lên ({snapshot.assets.filter((a) => a.type === 'source_video').length})</p>
            <div className="max-h-40 overflow-y-auto space-y-1.5">
              {snapshot.assets
                .filter((a) => a.type === 'source_video')
                .map((a) => (
                  <div key={a.id} className="text-xs p-2 rounded-lg bg-black/30 border border-white/10 flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">{a.name}</span>
                    <span className="font-mono text-[11px] text-slate-400 shrink-0">{a.durationSec ?? 0}s</span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      </div>

      {/* Playable Douyin Video Gallery */}
      <div className="nexus-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Kho Video Douyin Có Thể Xem Trực Tiếp ({playableTrends.length})
            </h2>
            <p className="text-xs text-slate-400">
              Phát trực tiếp video Douyin từ máy chủ &amp; bấm 1-Click để đưa ngay vào dây chuyền sản xuất 3D.
            </p>
          </div>
        </div>

        {playableTrends.length === 0 ? (
          <p className="text-xs text-slate-400 py-6 text-center">
            Chưa có video Douyin thật nào trong kho. Hãy tìm kiếm trên Douyin Trend Radar, dán link Douyin/MP4 hoặc tải tệp .mp4 lên ở trên.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {playableTrends.slice(0, 8).map((item) => (
              <div key={item.id} className="rounded-xl bg-black/40 border border-white/10 p-3 flex flex-col gap-2.5">
                {item.localVideoUrl && (
                  <VideoPreviewPlayer
                    src={item.localVideoUrl}
                    downloadUrl={item.localVideoUrl}
                    fileName={item.sourceFileName || `${item.id}.mp4`}
                    cacheKey={item.updatedAt || item.id}
                    className="w-full aspect-[9/16] rounded-lg bg-black border border-white/10"
                  />
                )}
                <div className="space-y-1 flex-1">
                  <p className="text-xs font-semibold text-white line-clamp-2">{item.title}</p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {item.creator} · {item.durationSec}s
                  </p>
                  <p className="font-mono text-[10px] text-cyan-300 truncate">{item.sourceOrigin}</p>
                </div>
                <button
                  type="button"
                  disabled={runningTrendId === item.id}
                  onClick={async () => {
                    setRunningTrendId(item.id);
                    try {
                      await nexusApi.runOneClickAutonomous({
                        trendId: item.id,
                        sourceAssetUrl: item.localVideoUrl,
                        async: true,
                      });
                      await onRefresh();
                      onNotify(`Đã kích hoạt 1-Click cho "${item.title}"!`, 'info');
                      onNavigate('command-center');
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Lỗi khởi chạy 1-Click', 'error');
                    } finally {
                      setRunningTrendId(null);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs font-semibold rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {runningTrendId === item.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>1-Click Sản xuất ngay</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ContentIntelligencePage({ snapshot, onRefresh, onNavigate, onNotify }: SharedPageProps) {
  const [adjustingId, setAdjustingId] = useState<string | null>(null);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const approved = snapshot.trends.filter((t) => t.filterStatus === 'approved');
  const rejected = snapshot.trends.filter((t) => t.filterStatus === 'rejected');
  const categoryHistory = snapshot.trendCategoryHistory || [];
  const winner = snapshot.lastViralAudit?.winner;
  const rec = snapshot.autopilotRecommendation;

  const handleCeoAdjust = async (trendId: string, delta: number) => {
    setAdjustingId(trendId);
    try {
      await nexusApi.adjustTrendCeoPriority(
        trendId,
        delta,
        delta > 0 ? 'AI CEO boosted priority based on market demand' : 'AI CEO lowered priority due to saturation',
      );
      await onRefresh();
      onNotify(`Đã điều chỉnh điểm ưu tiên (${delta > 0 ? `+${delta}` : delta}).`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Adjustment failed', 'error');
    } finally {
      setAdjustingId(null);
    }
  };

  const handleLaunchFromIntelligence = async (item: DouyinTrendItem) => {
    setLaunchingId(item.id);
    try {
      await nexusApi.runOneClickAutonomous({
        trendId: item.id,
        sourceAssetUrl: item.localVideoUrl || undefined,
        async: true,
      });
      await onRefresh();
      onNotify(`Đã đẩy "${item.title.slice(0, 60)}" vào dây chuyền tự động 1-Chạm.`, 'info');
      onNavigate('command-center');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Khởi chạy thất bại', 'error');
    } finally {
      setLaunchingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">
          Phân tích Nội dung &amp; Chấm điểm 9 Yếu tố
        </h1>
        <p className="text-sm text-slate-400">
          Chấm điểm đa chiều 9 yếu tố (0–100), phân tầng ưu tiên tự động (90–100 / 80–89 / 70–79 / &lt;70), theo dõi lịch sử thể loại và loại bỏ trùng lặp.
        </p>
      </div>

      {(winner || (rec && rec.source !== 'none')) && (
        <div className="nexus-surface rounded-2xl p-4 border border-amber-400/35 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
              <Trophy className="w-4 h-4" />
              <span>{winner ? 'Quán quân Kiểm định Thịnh hành AI' : `Đề xuất 1-Chạm (${rec?.sourceLabel})`}</span>
            </div>
            <p className="text-sm font-medium text-white truncate">
              {winner?.title || rec?.title}
            </p>
            <p className="text-xs text-slate-300">
              {winner?.aiReasoning || rec?.reasons.join(' · ')}
            </p>
          </div>
          <button
            type="button"
            disabled={launchingId !== null}
            onClick={() => {
              const target = snapshot.trends.find((t) => t.id === (winner?.trendId || rec?.trendId));
              if (target) void handleLaunchFromIntelligence(target);
            }}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>1 Chạm sản xuất ngay</span>
          </button>
        </div>
      )}

      {categoryHistory.length > 0 && (
        <div className="nexus-surface rounded-2xl p-4 space-y-2">
          <h2 className="font-display text-sm font-semibold text-cyan-300">
            Nhóm thể loại đang thu hút khán giả theo lịch sử quét
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {categoryHistory.slice(0, 6).map((cat, idx) => (
              <div key={`${cat.date}_${cat.category}_${idx}`} className="p-3 rounded-lg bg-black/30 border border-white/10">
                <div className="font-semibold text-white truncate">{cat.category}</div>
                <div className="font-mono text-[11px] text-cyan-300 tabular-nums mt-0.5">
                  Điểm TB: {cat.avgScore} · {cat.count} video ({cat.date})
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="nexus-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 className="w-4 h-4" />
            <h2 className="font-display text-base font-semibold text-white">
              Nội dung đạt chuẩn &amp; Bảng điểm 9 yếu tố ({approved.length})
            </h2>
          </div>
          <div className="space-y-3">
            {approved.length === 0 ? (
              <p className="text-xs text-slate-500">Chưa có video đạt chuẩn được chấm điểm.</p>
            ) : (
              approved.map((item) => (
                <div key={item.id} className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white">{item.title}</span>
                    <span className="font-mono text-xs text-cyan-400 shrink-0 tabular-nums">
                      {item.potentialScore}/100
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-emerald-300">{item.priorityLabel || 'Ưu tiên trung bình'}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(item.localVideoUrl || (item.dataCompleteness !== 'sample_dataset' && (item.videoDownloadUrl || item.sourceUrl))) && (
                        <button
                          type="button"
                          disabled={launchingId === item.id}
                          onClick={() => void handleLaunchFromIntelligence(item)}
                          className="px-2 py-0.5 rounded border border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          {item.localVideoUrl ? '1 Chạm sản xuất' : 'Tải & 1 Chạm'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={adjustingId === item.id}
                        onClick={() => void handleCeoAdjust(item.id, 5)}
                        className="px-2 py-0.5 rounded border border-cyan-500/40 text-cyan-300 hover:bg-cyan-950/40 disabled:opacity-50"
                      >
                        Ưu tiên +5
                      </button>
                      <button
                        type="button"
                        disabled={adjustingId === item.id}
                        onClick={() => void handleCeoAdjust(item.id, -5)}
                        className="px-2 py-0.5 rounded border border-amber-500/40 text-amber-300 hover:bg-amber-950/40 disabled:opacity-50"
                      >
                        Ưu tiên -5
                      </button>
                    </div>
                  </div>
                  {item.scoreBreakdown && (
                    <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono text-slate-300 bg-black/40 p-2 rounded-lg tabular-nums">
                      <span>Xu hướng: {item.scoreBreakdown.trendStrength}</span>
                      <span>Tốc độ tăng: {item.scoreBreakdown.growthVelocity}</span>
                      <span>Giới trẻ VN: {item.scoreBreakdown.audienceInterest}</span>
                      <span>Cốt truyện: {item.scoreBreakdown.storytellingPotential}</span>
                      <span>Bản địa hóa: {item.scoreBreakdown.localizationPotential}</span>
                      <span>Giữ chân: {item.scoreBreakdown.retentionPotential}</span>
                      <span>Cạnh tranh: {item.scoreBreakdown.competitionLevel}</span>
                      <span>Độ phức tạp: {item.scoreBreakdown.productionComplexity}</span>
                      <span>Chất lượng: {item.scoreBreakdown.contentQuality}</span>
                    </div>
                  )}
                  <p className="text-xs text-slate-400">{item.filterReason}</p>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="nexus-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-rose-400">
            <XCircle className="w-4 h-4" />
            <h2 className="font-display text-base font-semibold text-white">
              Nội dung bị loại / Trùng lặp ({rejected.length})
            </h2>
          </div>
          <div className="space-y-3">
            {rejected.length === 0 ? (
              <p className="text-xs text-slate-500">Chưa phát hiện nội dung vi phạm, quảng cáo hoặc trùng lặp.</p>
            ) : (
              rejected.map((item) => (
                <div key={item.id} className="p-3.5 rounded-xl bg-black/30 border border-rose-500/20 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-200">{item.title}</span>
                    <span className="font-mono text-xs text-rose-400">
                      {item.duplicateOfTrendId ? 'TRÙNG LẶP' : 'ĐÃ LOẠI'}
                    </span>
                  </div>
                  <p className="text-xs text-rose-300/90">{item.filterReason}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

