import { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  DollarSign,
  FolderOpen,
  Loader2,
  Plug,
  RefreshCw,
  Save,
  ShieldCheck,
  Youtube,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { HackerTerminal } from '../components/HackerTerminal';
import { StorageVaultPanel } from '../components/StorageVaultPanel';
import { VideoPreviewPlayer } from '../components/VideoPreviewPlayer';
import { nexusApi, withMediaTicket } from '../lib/api';
import {
  auth,
  db,
  getYouTubeAccessToken,
  refreshYouTubeOAuthToken,
  subscribeYouTubeToken,
} from '../lib/firebase';
import {
  VOICE_PROFILES,
  type AssetItem,
  type NavPageId,
  type SystemSnapshotResponse,
  type VoiceProfileId,
} from '../types/nexus';

interface OperationsProps {
  snapshot: SystemSnapshotResponse;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export function AssetLibraryPage({ snapshot, onNotify }: OperationsProps) {
  const [filterType, setFilterType] = useState<'all' | AssetItem['type']>('all');
  const [filterGroup, setFilterGroup] = useState<string>('all');
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    snapshot.assets[0]?.id || null,
  );

  const availableGroups = Array.from(
    new Set(
      [
        ...(snapshot.contentGroups || []).map((g) => g.group),
        ...snapshot.assets.map((a) => a.contentGroup).filter((v): v is string => Boolean(v)),
      ],
    ),
  );

  const filtered = snapshot.assets.filter((a) => {
    if (filterType !== 'all' && a.type !== filterType) return false;
    if (filterGroup !== 'all' && a.contentGroup !== filterGroup) return false;
    return true;
  });
  const selectedAsset =
    filtered.find((a) => a.id === selectedAssetId) ||
    snapshot.assets.find((a) => a.id === selectedAssetId) ||
    filtered[0] ||
    snapshot.assets[0] ||
    null;

  return (
    <div className="space-y-6">
      <StorageVaultPanel
        refreshKey={`${snapshot.projects.length}_${snapshot.trends.length}_${snapshot.assets.length}`}
        onNotify={onNotify}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Kho Tài nguyên &amp; Phân nhóm Nội dung</h1>
          <p className="text-sm text-slate-400">
            Kho lưu trữ tập trung video nguồn, bản dựng Video Dài 16:9, Shorts 9:16, giọng thuyết minh và ảnh bìa theo từng nhóm nội dung.
          </p>
        </div>

        <div className="flex flex-wrap gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
          {(
            [
              ['all', 'Tất cả'],
              ['long_render', 'Video Dài 16:9'],
              ['short_render', 'Shorts 9:16'],
              ['audio_vi', 'Giọng đọc WAV'],
              ['source_video', 'Video nguồn'],
              ['thumbnail', 'Ảnh bìa'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilterType(id)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                filterType === id ? 'bg-cyan-500 text-slate-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {availableGroups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-3 text-xs">
          <span className="font-semibold text-cyan-300">Phân loại theo nhóm:</span>
          <button
            type="button"
            onClick={() => setFilterGroup('all')}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              filterGroup === 'all' ? 'bg-cyan-500 text-slate-950' : 'bg-black/40 text-slate-300 hover:text-white'
            }`}
          >
            Tất cả nhóm
          </button>
          {availableGroups.map((groupName) => (
            <button
              key={groupName}
              type="button"
              onClick={() => setFilterGroup(groupName)}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                filterGroup === groupName ? 'bg-emerald-400 text-slate-950' : 'bg-black/40 text-slate-300 hover:text-white'
              }`}
            >
              {groupName}
            </button>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="nexus-surface rounded-xl p-4 lg:col-span-2">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-sm text-slate-400">
              <FolderOpen className="mb-2 h-8 w-8 text-slate-600" />
              Chưa có tài nguyên nào thuộc nhóm này.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {filtered.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => setSelectedAssetId(asset.id)}
                  className={`flex w-full items-center justify-between gap-3 px-3 py-3 text-left transition hover:bg-slate-900/60 ${
                    selectedAsset?.id === asset.id ? 'bg-cyan-950/25' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-white">{asset.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                      {asset.type.toUpperCase()} · {(asset.sizeBytes / 1024).toFixed(1)} KB
                      {asset.durationSec ? ` · ${asset.durationSec.toFixed(1)}s` : ''}
                      {asset.contentGroup ? ` · Nhóm: ${asset.contentGroup}` : ''}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-cyan-300">Xem</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <h2 className="text-sm font-semibold text-white">Trình xem trước Tài nguyên</h2>
          {selectedAsset ? (
            <div className="mt-4 space-y-3">
              <div className="truncate font-mono text-xs text-cyan-300">{selectedAsset.name}</div>
              {(selectedAsset.type === 'long_render' ||
                selectedAsset.type === 'short_render' ||
                selectedAsset.type === 'source_video') && (
                <VideoPreviewPlayer
                  src={selectedAsset.url}
                  fileName={selectedAsset.name}
                  cacheKey={selectedAsset.createdAt}
                  className="max-h-72 w-full rounded-lg border border-slate-800 bg-black"
                />
              )}
              {selectedAsset.type === 'audio_vi' && (
                <audio key={selectedAsset.url} src={withMediaTicket(selectedAsset.url)} controls className="w-full" />
              )}
              {selectedAsset.type === 'thumbnail' && (
                <img
                  src={withMediaTicket(selectedAsset.url)}
                  alt={selectedAsset.name}
                  className="w-full rounded-lg border border-slate-800 object-cover"
                />
              )}
              <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                Kích thước: {(selectedAsset.sizeBytes / (1024 * 1024)).toFixed(2)} MB · Tạo lúc{' '}
                {new Date(selectedAsset.createdAt).toLocaleString('vi-VN')}
              </div>
            </div>
          ) : (
            <p className="mt-4 text-xs text-slate-400">Chọn một asset bên trái để phát hoặc kiểm tra.</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function SystemLogsPage({ snapshot, onRefresh, onNotify }: OperationsProps) {
  const [healing, setHealing] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [optimizing, setOptimizing] = useState(false);

  const handleSelfHeal = async () => {
    setHealing(true);
    try {
      await nexusApi.runSelfHeal();
      await onRefresh();
      onNotify('Đã chạy chẩn đoán Self-Healing toàn bộ hệ thống.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Self-healing failed.', 'error');
    } finally {
      setHealing(false);
    }
  };

  const handleAudit = async () => {
    setAuditing(true);
    try {
      const report = await nexusApi.runSystemAudit();
      await onRefresh();
      onNotify(
        `Audit 17 khu vực: ${report.summary.pass} PASS · ${report.summary.fail} FAIL · ${report.summary.blocked} BLOCKED · ${report.summary.notTested} NOT TESTED`,
        report.summary.fail > 0 ? 'error' : 'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Audit failed.', 'error');
    } finally {
      setAuditing(false);
    }
  };

  const handleOptimize = async () => {
    setOptimizing(true);
    try {
      const cycle = await nexusApi.runSelfOptimization();
      await onRefresh();
      onNotify(`Self-Optimization [${cycle.testResult}]: ${cycle.correctiveAction}`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Optimization failed.', 'error');
    } finally {
      setOptimizing(false);
    }
  };

  const latestAudit = snapshot.latestAudit;
  const cycles = snapshot.optimizationCycles || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Nhật ký Hệ thống &amp; Kiểm định 17 Phân hệ
          </h1>
          <p className="text-sm text-slate-400">
            Nhật ký thực thi thời gian thực, kiểm định 17 phân hệ tự động &amp; vòng lặp tự tối ưu liên tục.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleSelfHeal()}
            disabled={healing}
            className="flex items-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {healing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
            Tự phục hồi (10 phân hệ)
          </button>
          <button
            type="button"
            onClick={() => void handleAudit()}
            disabled={auditing}
            className="flex items-center gap-2 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-3.5 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
          >
            {auditing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Chạy Kiểm định 17 Khu vực
          </button>
          <button
            type="button"
            onClick={() => void handleOptimize()}
            disabled={optimizing}
            className="flex items-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
          >
            {optimizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cpu className="h-3.5 w-3.5" />}
            Chạy Chu kỳ Tự tối ưu
          </button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
        {snapshot.health.map((check) => (
          <div key={check.component} className="nexus-surface rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">{check.component}</span>
              <span
                className={`font-mono text-[11px] shrink-0 ${
                  check.status === 'healthy'
                    ? 'text-emerald-400'
                    : check.status === 'degraded'
                      ? 'text-amber-300'
                      : 'text-rose-400'
                }`}
              >
                {check.status.toUpperCase()}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-400">{check.detail}</p>
            {check.errorCategory && (
              <div className="mt-1.5 font-mono text-[10px] text-amber-300">
                Class: {check.errorCategory}
              </div>
            )}
            {check.autoRemediation && (
              <div className="mt-1.5 font-mono text-[10px] text-emerald-400">
                Healed: {check.autoRemediation}
              </div>
            )}
            <div className="mt-2 font-mono text-[11px] text-slate-500 tabular-nums">
              Latency: {check.latencyMs}ms
            </div>
          </div>
        ))}
      </div>

      {latestAudit && (
        <div className="nexus-surface rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-white">
              Báo cáo Kiểm định 17 Phân hệ (Automated System Audit)
            </h2>
            <div className="font-mono text-xs tabular-nums flex gap-3">
              <span className="text-emerald-400">PASS: {latestAudit.summary.pass}</span>
              <span className="text-rose-400">FAIL: {latestAudit.summary.fail}</span>
              <span className="text-amber-300">BLOCKED: {latestAudit.summary.blocked}</span>
              <span className="text-slate-400">NOT TESTED: {latestAudit.summary.notTested}</span>
            </div>
          </div>
          <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-xl border border-white/10 bg-black/30">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-slate-400 bg-slate-900/80">
                <tr>
                  <th className="py-2.5 px-3">Phân hệ</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3">Chi tiết &amp; Nguyên nhân</th>
                  <th className="py-2.5 px-3">Đề xuất / Khắc phục</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {latestAudit.items.map((item) => (
                  <tr key={item.area}>
                    <td className="py-2 px-3 font-medium text-white whitespace-nowrap">{item.area}</td>
                    <td
                      className={`py-2 px-3 font-mono font-semibold whitespace-nowrap ${
                        item.status === 'PASS'
                          ? 'text-emerald-400'
                          : item.status === 'FAIL'
                            ? 'text-rose-400'
                            : item.status === 'BLOCKED'
                              ? 'text-amber-300'
                              : 'text-slate-400'
                      }`}
                    >
                      {item.status}
                    </td>
                    <td className="py-2 px-3 text-slate-300">
                      {item.detail}
                      {item.rootCause && <div className="text-rose-300 text-[11px]">Root: {item.rootCause}</div>}
                    </td>
                    <td className="py-2 px-3 text-slate-400 text-[11px]">
                      {item.proposedCorrection || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {cycles.length > 0 && (
        <div className="nexus-surface rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-white">
            Lịch sử Chu kỳ Tự tối ưu Liên tục ({cycles.length})
          </h2>
          <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
            {cycles.map((c) => (
              <div key={c.id} className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-1">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-cyan-300">{c.responsibleDepartment.toUpperCase()} · {c.detectedWeakness}</span>
                  <span className={c.testResult === 'PASS' ? 'text-emerald-400' : 'text-amber-300'}>{c.testResult}</span>
                </div>
                <p className="text-slate-300">{c.correctiveAction}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <HackerTerminal
        logs={snapshot.logs}
        liveExecution={snapshot.liveExecution}
        jobs={snapshot.jobs}
        maxHeightClass="max-h-[540px]"
      />
    </div>
  );
}

export function ApiIntegrationsPage({ snapshot, onRefresh, onNotify }: OperationsProps) {
  const [testingYt, setTestingYt] = useState(false);
  const [ytTokenPresent, setYtTokenPresent] = useState(Boolean(getYouTubeAccessToken()));
  const [ytDiagError, setYtDiagError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeYouTubeToken((tok) => setYtTokenPresent(Boolean(tok)));
  }, []);

  const handleTestYouTube = async () => {
    setTestingYt(true);
    setYtDiagError(null);
    try {
      if (!getYouTubeAccessToken()) {
        await refreshYouTubeOAuthToken();
      }
      const ch = await nexusApi.getYouTubeChannel();
      await nexusApi.runSelfHeal();
      await onRefresh();
      onNotify(
        ch ? `Kết nối thành công kênh "${ch.title}".` : 'OAuth thành công nhưng tài khoản Google chưa có kênh YouTube.',
        ch ? 'success' : 'info',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kiểm tra YouTube thất bại.';
      setYtDiagError(msg);
      await onRefresh();
      onNotify(msg, 'error');
    } finally {
      setTestingYt(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Kết nối API &amp; Nền tảng</h1>
        <p className="text-sm text-slate-400">
          Trạng thái kết nối thực tế tới Gemini AI, YouTube OAuth 2.0, Bộ thu thập Douyin và Động cơ xử lý FFmpeg.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-white">
              <Cpu className="h-4 w-4 text-cyan-400" />
              <span className="font-semibold">Máy chủ Gemini AI Bảo mật</span>
            </div>
            <span className="font-mono text-xs text-emerald-400">BẢO VỆ TRÊN SERVER</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Sử dụng Interactions API (<code className="text-cyan-300">gemini-4-hydrogen</code>) cho biên tập kịch bản &amp; lọc ngữ cảnh, cùng <code className="text-cyan-300">gemini-3.5-transcribe</code> &amp; <code className="text-cyan-300">gemini-3.8-flash-tts</code>. Khóa API được bảo vệ hoàn toàn trên máy chủ.
          </p>
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-white">
              <Youtube className="h-4 w-4 text-rose-400" />
              <span className="font-semibold">YouTube Data &amp; Analytics OAuth 2.0</span>
            </div>
            <span className={`font-mono text-xs ${ytTokenPresent ? 'text-emerald-400' : 'text-amber-300'}`}>
              {ytTokenPresent ? 'ĐÃ KẾT NỐI' : 'CẦN CẤP QUYỀN'}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Token được lưu thuần túy trong bộ nhớ phiên chạy và gửi qua header tới máy chủ khi tải lên hoặc đồng bộ số liệu.
          </p>
          <button
            type="button"
            onClick={() => void handleTestYouTube()}
            disabled={testingYt}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {testingYt ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
            Kết nối &amp; Kiểm tra YouTube
          </button>
          {ytDiagError && (
            <p className="mt-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-2.5 text-[11px] text-rose-200">
              {ytDiagError}
            </p>
          )}
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-white">
              <ShieldCheck className="h-4 w-4 text-indigo-400" />
              <span className="font-semibold">Bộ thu thập Thông minh Douyin</span>
            </div>
            <span className="font-mono text-xs text-cyan-300">
              {snapshot.douyinAdapter.configured ? 'API ĐỐI TÁC TRỰC TIẾP' : 'TÌM KIẾM + LINK / MP4'}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-400">{snapshot.douyinAdapter.note}</p>
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span className="font-semibold">Động cơ Xử lý FFmpeg &amp; FFprobe</span>
            </div>
            <span className="font-mono text-xs text-emerald-400">SẴN SÀNG TRÊN SERVER</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Tách bỏ 100% âm thanh gốc (<code className="text-cyan-300">-an</code>), dựng song song Video Dài 16:9 (1920×1080) &amp; Shorts 9:16 (1080×1920) sạch sẽ không phụ đề và kiểm định âm lượng bằng <code className="text-cyan-300">volumedetect</code>.
          </p>
        </div>
      </div>
    </div>
  );
}

export function SettingsPage({ snapshot, onRefresh, onNotify }: OperationsProps) {
  const [form, setForm] = useState(snapshot.settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(snapshot.settings);
  }, [snapshot.settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await nexusApi.updateSettings(form);

      // Mirror workspace preferences into Firestore /settings/{uid} obeying firestore.rules exact schema
      let firestoreSynced = true;
      const uid = auth.currentUser?.uid;
      if (uid) {
        try {
          const ref = doc(db, 'settings', uid);
          let existingCreatedAt: unknown = serverTimestamp();
          try {
            const snap = await getDoc(ref);
            if (snap.exists() && snap.data()?.createdAt) {
              existingCreatedAt = snap.data().createdAt;
            }
          } catch {
            // Document may not exist yet
          }
          await setDoc(ref, {
            ownerId: uid,
            autoPipelineEnabled: updated.autoPipelineEnabled,
            dailyLongCount: updated.dailyLongCount,
            dailyShortCount: updated.dailyShortCount,
            longPublishHour: updated.longPublishHour,
            shortPublishHour: updated.shortPublishHour,
            timezone: updated.timezone,
            monthlyBudgetUsd: updated.monthlyBudgetUsd,
            defaultVoiceProfile: updated.defaultVoiceProfile,
            douyinMode: updated.douyinMode,
            createdAt: existingCreatedAt,
            updatedAt: serverTimestamp(),
          });
        } catch {
          firestoreSynced = false;
        }
      }

      await onRefresh();
      onNotify(
        firestoreSynced
          ? 'Đã lưu cấu hình vận hành tự động & đồng bộ Firestore.'
          : 'Đã lưu cấu hình máy chủ (bỏ qua đồng bộ Firestore ngoài phiên).',
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu cài đặt thất bại.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Cài đặt Hệ thống</h1>
        <p className="text-sm text-slate-400">
          Cấu hình lịch xuất bản tự động, ngân sách tháng, khóa giọng đọc cũ và chế độ thu thập Douyin.
        </p>
      </div>

      <form onSubmit={handleSave} className="nexus-surface max-w-3xl space-y-5 rounded-xl p-6">
        <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <div>
            <div className="text-sm font-semibold text-white">
              Vận hành tự hành trên nền
            </div>
            <div className="text-xs text-slate-400">
              Tự động tìm từng video Douyin mới &gt;= 2 phút (xử lý tuần tự 1-1), tách âm thanh, dịch sát lời gốc, thuyết minh, xuất MP4 vào output/, kiểm tra QA và tự phục hồi lỗi mà không cần bấm tay.
            </div>
          </div>
          <input
            type="checkbox"
            checked={form.autoPipelineEnabled}
            onChange={(e) => setForm({ ...form, autoPipelineEnabled: e.target.checked })}
            className="h-5 w-5 accent-cyan-400"
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-4">
          <div>
            <div className="text-sm font-semibold text-white">
              Chạy liên tục không nghỉ (xong 1 video → làm video tiếp theo ngay)
            </div>
            <div className="text-xs text-slate-300">
              Khi bật, sau khi 1 video hoàn tất kiểm định QA và dịch đầy đủ lời thoại, hệ thống lập tức tìm &amp; sản xuất video kế tiếp để nạp vào kho bình chọn trong ngày (không nghỉ giữa chừng).
            </div>
          </div>
          <input
            type="checkbox"
            checked={form.continuousProductionEnabled ?? true}
            onChange={(e) => setForm({ ...form, continuousProductionEnabled: e.target.checked })}
            className="h-5 w-5 accent-emerald-400"
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-4">
          <div>
            <div className="text-sm font-semibold text-white">
              Giữ nguyên giọng nói cũ (storytelling) cho Thuyết minh &amp; Trợ lý AI
            </div>
            <div className="text-xs text-slate-300">
              Khi bật, hệ thống ưu tiên dùng lại giọng kể chuyện cũ mặc định cho toàn bộ thuyết minh video và phản hồi giọng nói của Trợ lý AI.
            </div>
          </div>
          <input
            type="checkbox"
            checked={form.lockOriginalVoice ?? true}
            onChange={(e) => setForm({ ...form, lockOriginalVoice: e.target.checked })}
            className="h-5 w-5 accent-cyan-400"
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <div>
            <div className="text-sm font-semibold text-white">
              Yêu cầu xác nhận trước khi đăng lên YouTube (Khuyến nghị)
            </div>
            <div className="text-xs text-slate-400">
              Sau khi hoàn tất dựng video &amp; kiểm định 5 tầng, hệ thống lưu file vào BQI_P11/06_FINAL_VIDEOS/ (và theo từng nhóm nội dung) rồi chờ bạn xác nhận trước khi tải lên YouTube.
            </div>
          </div>
          <input
            type="checkbox"
            checked={form.requirePublishApproval ?? true}
            onChange={(e) => setForm({ ...form, requirePublishApproval: e.target.checked })}
            className="h-5 w-5 accent-cyan-400"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Số Video Dài (16:9) / ngày
            </label>
            <input
              type="number"
              min={0}
              max={10}
              value={form.dailyLongCount}
              onChange={(e) => setForm({ ...form, dailyLongCount: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Số YouTube Shorts (9:16) / ngày
            </label>
            <input
              type="number"
              min={0}
              max={20}
              value={form.dailyShortCount}
              onChange={(e) => setForm({ ...form, dailyShortCount: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Số video tốt nhất đăng YouTube / ngày (Top N)
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={form.dailyTopPublishCount ?? 2}
              onChange={(e) => setForm({ ...form, dailyTopPublishCount: Math.max(1, Number(e.target.value) || 2) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Giờ bình chọn &amp; đăng Video Dài (0-23)
            </label>
            <input
              type="number"
              min={0}
              max={23}
              value={form.longPublishHour}
              onChange={(e) => setForm({ ...form, longPublishHour: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Giờ đăng Shorts (0-23)
            </label>
            <input
              type="number"
              min={0}
              max={23}
              value={form.shortPublishHour}
              onChange={(e) => setForm({ ...form, shortPublishHour: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Múi giờ</label>
            <input
              type="text"
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Ngân sách AI hàng tháng (0 VND = Free Services First)
            </label>
            <input
              type="number"
              min={0}
              step="1"
              value={form.monthlyBudgetUsd}
              onChange={(e) => setForm({ ...form, monthlyBudgetUsd: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Thời lượng Video Dài
            </label>
            <select
              value={form.longDurationMode || 'adaptive_ai'}
              onChange={(e) =>
                setForm({
                  ...form,
                  longDurationMode: e.target.value as 'adaptive_ai' | 'manual_override',
                })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              <option value="adaptive_ai">Adaptive AI (khuyến nghị V1.1)</option>
              <option value="manual_override">Thủ công</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Lựa chọn giọng thuyết minh
            </label>
            <select
              value={form.voiceSelectionMode || 'adaptive_ai'}
              onChange={(e) =>
                setForm({
                  ...form,
                  voiceSelectionMode: e.target.value as 'adaptive_ai' | 'manual_override',
                })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              <option value="adaptive_ai">Adaptive AI theo thể loại &amp; series</option>
              <option value="manual_override">Giọng mặc định bên dưới</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Giọng thuyết minh dự phòng / mặc định
            </label>
            <select
              value={form.defaultVoiceProfile}
              onChange={(e) =>
                setForm({ ...form, defaultVoiceProfile: e.target.value as VoiceProfileId })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              {VOICE_PROFILES.map((vp) => (
                <option key={vp.id} value={vp.id}>
                  {vp.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Tốc độ giọng mặc định ({form.defaultVoiceSpeed}x)
            </label>
            <input
              type="range"
              min={0.85}
              max={1.25}
              step={0.02}
              value={form.defaultVoiceSpeed}
              onChange={(e) => setForm({ ...form, defaultVoiceSpeed: Number(e.target.value) })}
              className="mt-2 w-full accent-cyan-400"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Chế độ Douyin Intelligence</label>
          <select
            value={form.douyinMode}
            onChange={(e) =>
              setForm({
                ...form,
                douyinMode: e.target.value as 'official_partner_api' | 'manual_licensed_ingest',
              })
            }
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          >
            <option value="manual_licensed_ingest">Manual Licensed Ingest + Sample Benchmark</option>
            <option value="official_partner_api">Official Partner API (yêu cầu DOUYIN_API_ENDPOINT)</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Lưu cấu hình hệ thống
        </button>
      </form>
    </div>
  );
}

export function BillingResourcesPage({ snapshot, onRefresh, onNotify }: OperationsProps) {
  const [refreshing, setRefreshing] = useState(false);
  const rm = snapshot.resourceManager;

  const geminiPct = Math.min(100, Math.round((rm.geminiCallsToday / Math.max(1, rm.geminiDailyFreeLimit)) * 100));
  const ttsPct = Math.min(100, Math.round((rm.ttsCharsToday / Math.max(1, rm.ttsDailyFreeLimit)) * 100));
  const ytPct = Math.min(100, Math.round((rm.youtubeUsedUnits / Math.max(1, rm.youtubeDailyLimit)) * 100));
  const storagePct = Math.min(100, Math.round((rm.storageUsedBytes / Math.max(1, rm.storageSoftLimitBytes)) * 100));

  const handleRecheck = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
      onNotify('Đã cập nhật số liệu Resource Manager thực tế.', 'success');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Quản lý Tài nguyên &amp; Hạn mức (0 VND)
          </h1>
          <p className="text-sm text-slate-400">
            Chính sách Ưu tiên dịch vụ miễn phí · Ngân sách: 0 VND · Trạng thái:{' '}
            <span className="font-mono text-cyan-300">{rm.overallStatus.toUpperCase()}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleRecheck()}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-cyan-400/50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Làm mới
        </button>
      </div>

      {rm.warnings.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 text-xs text-amber-200 space-y-1">
          <div className="font-semibold text-amber-300">Cảnh báo chạm ngưỡng miễn phí:</div>
          {rm.warnings.map((w, i) => (
            <div key={i}>· {w}</div>
          ))}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <div className="nexus-surface rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Chính sách chi phí</span>
            <DollarSign className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 font-display text-2xl font-bold text-emerald-400 tabular-nums">
            0 VND
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-300 tabular-nums">
            Chi tiêu ghi nhận: ${snapshot.quota.estimatedMonthlySpendUsd.toFixed(3)} · Chặn nâng cấp trả phí
          </div>
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="text-xs text-slate-400">Lượt gọi Gemini Miễn phí</div>
          <div className="mt-2 font-display text-2xl font-bold text-cyan-300 tabular-nums">
            {rm.geminiCallsToday.toLocaleString('vi-VN')}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full bg-cyan-400" style={{ width: `${geminiPct}%` }} />
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-400 tabular-nums">
            Hạn mức ngày: {rm.geminiDailyFreeLimit.toLocaleString('vi-VN')} ({geminiPct}%) · Bộ nhớ đệm: {rm.cacheHitsToday || 0}
          </div>
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="text-xs text-slate-400">Hạn mức YouTube API</div>
          <div className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {rm.youtubeUsedUnits.toLocaleString('vi-VN')}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full bg-cyan-400" style={{ width: `${ytPct}%` }} />
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-400 tabular-nums">
            Giới hạn ngày: {rm.youtubeDailyLimit.toLocaleString('vi-VN')} đơn vị ({ytPct}%)
          </div>
        </div>

        <div className="nexus-surface rounded-xl p-5">
          <div className="text-xs text-slate-400">Giọng đọc TTS &amp; Dung lượng</div>
          <div className="mt-2 font-display text-2xl font-bold text-indigo-300 tabular-nums">
            {(rm.storageUsedBytes / (1024 * 1024)).toFixed(1)} MB
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full bg-indigo-400" style={{ width: `${storagePct}%` }} />
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-400 tabular-nums">
            TTS: {rm.ttsCharsToday.toLocaleString('vi-VN')}/{rm.ttsDailyFreeLimit.toLocaleString('vi-VN')} ({ttsPct}%) · Luồng: {rm.activeWorkers} · TB: {rm.avgProcessingTimeMs}ms
          </div>
        </div>
      </div>
    </div>
  );
}
