import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Languages,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  ShieldCheck,
  Volume2,
  Wand2,
} from 'lucide-react';
import { StorageVaultPanel } from '../components/StorageVaultPanel';
import { VideoPreviewPlayer } from '../components/VideoPreviewPlayer';
import { ensureMediaTicket, nexusApi, withMediaTicket } from '../lib/api';
import {
  VOICE_PROFILES,
  type DouyinTrendItem,
  type NavPageId,
  type ProductionProjectItem,
  type SystemSnapshotResponse,
  type VoiceProfileId,
} from '../types/nexus';

interface StudioProps {
  snapshot: SystemSnapshotResponse;
  selectedTrend: DouyinTrendItem | null;
  selectedProjectId: string | null;
  onSelectProject: (id: string) => void;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export function EditorialStudioPage({
  snapshot,
  selectedTrend,
  selectedProjectId,
  onSelectProject,
  onRefresh,
  onNavigate,
  onNotify,
}: StudioProps) {
  const sourceAssets = snapshot.assets.filter((a) => a.type === 'source_video');

  const [title, setTitle] = useState(selectedTrend?.title || '');
  const [sourceAssetUrl, setSourceAssetUrl] = useState(sourceAssets[0]?.url || '');
  const [transcriptZh, setTranscriptZh] = useState(selectedTrend?.chineseTranscriptHint || '');
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfileId>(
    snapshot.settings.defaultVoiceProfile || 'storytelling',
  );
  const [voiceSpeed, setVoiceSpeed] = useState(snapshot.settings.defaultVoiceSpeed || 1.04);
  const [longDurationMode, setLongDurationMode] = useState<'adaptive_ai' | 'manual_override'>(
    snapshot.settings.longDurationMode || 'adaptive_ai',
  );
  const [voiceSelectionMode, setVoiceSelectionMode] = useState<'adaptive_ai' | 'manual_override'>(
    snapshot.settings.voiceSelectionMode || 'adaptive_ai',
  );
  const [seriesKey, setSeriesKey] = useState('');
  const [longDur, setLongDur] = useState(24);
  const [shortDur, setShortDur] = useState(15);
  const [creating, setCreating] = useState(false);
  const [autoCompleting, setAutoCompleting] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const activeProject =
    snapshot.projects.find((p) => p.id === selectedProjectId) || snapshot.projects[0] || null;

  useEffect(() => {
    if (!selectedTrend) return;
    setTitle(selectedTrend.title || '');
    setTranscriptZh(selectedTrend.chineseTranscriptHint || '');
    setSourceAssetUrl(
      selectedTrend.localVideoUrl ||
        snapshot.assets.find((a) => a.type === 'source_video')?.url ||
        '',
    );
  }, [selectedTrend?.id, selectedTrend?.localVideoUrl]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const proj = await nexusApi.createProject({
        trendId: selectedTrend?.id,
        title,
        sourceTranscriptZh: transcriptZh,
        voiceProfile,
        voiceSpeed,
        longDurationMode,
        voiceSelectionMode,
        seriesKey: seriesKey.trim() || undefined,
        sourceAssetUrl: sourceAssetUrl || undefined,
        longDurationSec: longDur,
        shortDurationSec: shortDur,
      });
      await onRefresh();
      onSelectProject(proj.id);
      onNotify('Đã khởi tạo dự án biên tập & sản xuất song song 16:9 / 9:16.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tạo dự án thất bại', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleOneClickRunAll = async () => {
    setAutoCompleting(true);
    try {
      const effectiveAsset =
        sourceAssetUrl || selectedTrend?.localVideoUrl || undefined;
      const res = await nexusApi.runOneClickAutonomous({
        trendId: selectedTrend?.id,
        title: title.trim() || undefined,
        sourceTranscriptZh: transcriptZh.trim() || undefined,
        sourceAssetUrl: effectiveAsset,
        async: true,
      });
      if (res.project?.id) {
        onSelectProject(res.project.id);
      }
      await onRefresh();
      onNotify(
        res.summaryMessage || 'Đã kích hoạt 1-Click Toàn Tự Động — xem tiến trình trực tiếp ở thanh trạng thái hoặc Không gian 3D.',
        'info',
      );
      onNavigate('command-center');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tự động hoàn tất thất bại', 'error');
    } finally {
      setAutoCompleting(false);
    }
  };

  const handleGenerateScripts = async (proj: ProductionProjectItem) => {
    setRegenerating(true);
    try {
      await nexusApi.regenerateScript(proj.id, { sourceTranscriptZh: proj.sourceTranscriptZh });
      await onRefresh();
      onNotify('Gemini Editorial đã tạo Hook & hai kịch bản độc lập (Long + Shorts).', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi tạo kịch bản', 'error');
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Phòng Biên tập Kịch bản</h1>
        <p className="text-sm text-slate-400">
          Dịch sát theo lời nói thực tế của nhân vật trong video (tuyệt đối không bịa lời), xuất kịch bản &amp; giọng đọc độc lập cho Video Dài và Shorts (không hiện phụ đề trên video).
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form onSubmit={handleCreateProject} className="lg:col-span-5 nexus-surface rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-white">Khởi tạo dự án sản xuất</h2>

          <div className="space-y-3">
            <div>
              <label className="text-xs text-slate-300 block mb-1">Tiêu đề nguồn *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="VD: Khi tổng tài giả làm shipper giao trà sữa"
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
              />
            </div>

            <div>
              <label className="text-xs text-slate-300 block mb-1">Video Douyin MP4 thật (BQI_P11/01_DOUYIN_SOURCES)</label>
              <select
                value={sourceAssetUrl}
                onChange={(e) => setSourceAssetUrl(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
              >
                <option value="">Chọn tệp MP4 nguồn thật đã tải về...</option>
                {sourceAssets.map((a) => (
                  <option key={a.id} value={a.url}>
                    {a.name} ({a.durationSec ?? 0}s)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-300 block mb-1">Chế độ chọn giọng</label>
                <select
                  value={voiceSelectionMode}
                  onChange={(e) => setVoiceSelectionMode(e.target.value as 'adaptive_ai' | 'manual_override')}
                  className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
                >
                  <option value="adaptive_ai">AI tự thích ứng (theo thể loại &amp; series)</option>
                  <option value="manual_override">Chọn giọng thủ công</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-300 block mb-1">Chế độ thời lượng Video Dài</label>
                <select
                  value={longDurationMode}
                  onChange={(e) => setLongDurationMode(e.target.value as 'adaptive_ai' | 'manual_override')}
                  className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
                >
                  <option value="adaptive_ai">AI tự thích ứng (tính theo nhịp truyện)</option>
                  <option value="manual_override">Thời lượng thủ công</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-300 block mb-1">Giọng mặc định / Override</label>
                <select
                  value={voiceProfile}
                  onChange={(e) => setVoiceProfile(e.target.value as VoiceProfileId)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
                >
                  {VOICE_PROFILES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-300 block mb-1">Tốc độ đọc ({voiceSpeed}x)</label>
                <input
                  type="range"
                  min={0.85}
                  max={1.35}
                  step={0.02}
                  value={voiceSpeed}
                  onChange={(e) => setVoiceSpeed(Number(e.target.value))}
                  className="w-full mt-2 accent-cyan-400"
                />
              </div>
            </div>

            {longDurationMode === 'manual_override' ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-300 block mb-1">Thời lượng Long (giây · tối đa 1200s)</label>
                  <input
                    type="number"
                    min={15}
                    max={1200}
                    value={longDur}
                    onChange={(e) => setLongDur(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-black/40 border border-white/15 text-white"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-300 block mb-1">Thời lượng Shorts (giây)</label>
                  <input
                    type="number"
                    min={8}
                    max={58}
                    value={shortDur}
                    onChange={(e) => setShortDur(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-black/40 border border-white/15 text-white"
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-cyan-500/25 bg-cyan-950/20 px-3 py-2 text-[11px] text-cyan-200">
                Hệ thống tự động khóa đúng thời lượng của video gốc (tối đa 20 phút / 1200s), không lặp khung hình và không tự bịa thêm lời thoại.
              </div>
            )}

            <div>
              <label className="text-xs text-slate-300 block mb-1">Mã Series (giữ nhất quán giọng đọc qua nhiều tập)</label>
              <input
                value={seriesKey}
                onChange={(e) => setSeriesKey(e.target.value)}
                placeholder="VD: tong-tai-shipper (để trống nếu AI tự nhận diện)"
                className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
              />
            </div>

            <div>
              <label className="text-xs text-slate-300 block mb-1">
                Lời thoại nhân vật gốc (để trống nếu muốn AI tự nghe &amp; trích từ video thật)
              </label>
              <textarea
                rows={4}
                value={transcriptZh}
                onChange={(e) => setTranscriptZh(e.target.value)}
                placeholder="Để trống để hệ thống tự trích xuất nguyên văn lời nhân vật từ file video, hoặc dán lời thoại gốc..."
                className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleOneClickRunAll}
              disabled={autoCompleting || creating}
              className="w-full px-4 py-2.5 text-xs font-bold rounded-lg bg-gradient-to-r from-cyan-400 to-emerald-400 hover:from-cyan-300 hover:to-emerald-300 text-slate-950 disabled:opacity-45 flex items-center justify-center gap-2"
            >
              {autoCompleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              <span>{autoCompleting ? 'Đang tự động xử lý...' : '1 Chạm Hoàn tất Toàn bộ'}</span>
            </button>
            <button
              type="submit"
              disabled={creating || autoCompleting}
              className="w-full px-4 py-2.5 text-xs font-semibold rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 disabled:opacity-45 flex items-center justify-center gap-2"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
              <span>Chỉ Tạo Dự án</span>
            </button>
          </div>
        </form>

        <div className="lg:col-span-7 nexus-surface rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-white">Kịch bản Biên tập Độc lập</h2>
            {activeProject && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleGenerateScripts(activeProject)}
                  disabled={regenerating}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 flex items-center gap-1.5"
                >
                  {regenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                  <span>Viết / Làm mới kịch bản Gemini</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('video-production')}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-violet-600 hover:bg-violet-500 text-white"
                >
                  Tới Studio Dựng Video
                </button>
              </div>
            )}
          </div>

          {!activeProject ? (
            <p className="text-xs text-slate-400 py-10 text-center">
              Chọn hoặc khởi tạo một dự án để biên tập Hook và hai kịch bản Long / Shorts riêng biệt.
            </p>
          ) : (
            <div className="space-y-4">
              {activeProject.adaptivePlanReason && (
                <div className="p-3.5 rounded-xl bg-indigo-950/30 border border-indigo-400/30 text-xs space-y-1">
                  <div className="font-mono text-indigo-300">
                    KẾ HOẠCH AI · Thể loại: {activeProject.detectedGenre || 'Tự động'} · Nhóm: {activeProject.contentGroup || 'Xu hướng tổng hợp'} · Series: {activeProject.seriesKey || 'độc lập'} · Giọng đọc: {activeProject.voiceProfile} · Video Dài {activeProject.longDurationSec}s
                  </div>
                  <p className="text-slate-300">{activeProject.adaptivePlanReason}</p>
                </div>
              )}
              <div className="p-3.5 rounded-xl bg-black/30 border border-white/10">
                <p className="text-[11px] text-cyan-400 font-medium">Câu mở đầu / Trích dẫn đắt giá từ lời nhân vật</p>
                <p className="text-sm text-white mt-1">
                  {activeProject.hookText || 'Chưa tạo bản dịch — nhấn "Viết / Làm mới kịch bản Gemini" hoặc chạy toàn bộ dây chuyền.'}
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-1.5">
                  <p className="text-xs font-semibold text-sky-400">Kịch bản Video Dài (16:9)</p>
                  <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                    {activeProject.vnLongScript || 'Chưa có lời thuyết minh bản dài.'}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-1.5">
                  <p className="text-xs font-semibold text-violet-400">Kịch bản YouTube Shorts (9:16)</p>
                  <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                    {activeProject.vnShortScript || 'Chưa có lời thuyết minh bản Shorts.'}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function TranslationStudioPage({ snapshot, selectedProjectId, onSelectProject }: StudioProps) {
  const project =
    snapshot.projects.find((p) => p.id === selectedProjectId) || snapshot.projects[0] || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Phòng Dịch thuật &amp; Lời thoại</h1>
          <p className="text-sm text-slate-400">
            Đối chiếu lời thoại tiếng Trung gốc và kịch bản đọc tiếng Việt nội bộ (tuyệt đối không hiển thị phụ đề lên khung hình video).
          </p>
        </div>

        {snapshot.projects.length > 0 && (
          <select
            value={project?.id || ''}
            onChange={(e) => onSelectProject(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
          >
            {snapshot.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.vnTitle || p.title}
              </option>
            ))}
          </select>
        )}
      </div>

      {!project ? (
        <div className="nexus-surface rounded-2xl p-10 text-center text-sm text-slate-400">
          Chưa có dự án nào để đối chiếu dịch thuật.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="nexus-surface rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-amber-300">
              <Languages className="w-4 h-4" />
              <h2 className="font-display text-sm font-semibold text-white">Nguồn tiếng Trung gốc</h2>
            </div>
            <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed bg-black/30 p-3.5 rounded-xl border border-white/10 min-h-[220px]">
              {project.sourceTranscriptZh || 'Chưa có lời thoại tiếng Trung.'}
            </p>
          </div>
          <div className="nexus-surface rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold text-cyan-300">Nhịp lời thuyết minh Video Dài (16:9 - nội bộ)</h2>
            <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap bg-black/30 p-3.5 rounded-xl border border-white/10 min-h-[220px] max-h-[340px] overflow-y-auto">
              {project.longSubtitles || 'Chưa tạo dữ liệu nhịp lời bản dài.'}
            </pre>
          </div>
          <div className="nexus-surface rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold text-violet-300">Nhịp lời thuyết minh Shorts (9:16 - nội bộ)</h2>
            <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap bg-black/30 p-3.5 rounded-xl border border-white/10 min-h-[220px] max-h-[340px] overflow-y-auto">
              {project.shortSubtitles || 'Chưa tạo dữ liệu nhịp lời bản Shorts.'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function VoiceStudioPage({ snapshot, onRefresh, onNotify }: StudioProps) {
  const [selectedProfile, setSelectedProfile] = useState<VoiceProfileId>('storytelling');
  const [sampleText, setSampleText] = useState(
    'Chỉ vì giao trà sữa trễ ba phút, chàng shipper bất ngờ bị tiểu thư kiêu kỳ quát mắng. Nhưng khi cô nhìn xuống chiếc đồng hồ trên tay anh, cả sảnh tiệc lập tức im bặt.',
  );
  const [emotionNote, setEmotionNote] = useState('Nhấn nhá cao trào tự nhiên, cuốn hút');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [providerUsed, setProviderUsed] = useState<string | null>(null);
  const [synthesizing, setSynthesizing] = useState(false);

  const [zhTerm, setZhTerm] = useState('');
  const [viPronunciation, setViPronunciation] = useState('');
  const [dictNotes, setDictNotes] = useState('');
  const [savingDict, setSavingDict] = useState(false);

  const handleSynthesize = async () => {
    setSynthesizing(true);
    try {
      const [res] = await Promise.all([
        nexusApi.synthesizeVoicePreview({
          text: sampleText,
          voiceProfile: selectedProfile,
          emotionNote,
        }),
        ensureMediaTicket(),
      ]);
      setAudioUrl(res.publicUrl);
      setProviderUsed(res.providerUsed || 'gemini_flash_lite_tts');
      onNotify(`Đã tạo giọng đọc tiếng Việt qua ${res.providerUsed || 'TTS'} (${Math.round(res.byteLength / 1024)} KB WAV).`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi tổng hợp giọng nói', 'error');
    } finally {
      setSynthesizing(false);
    }
  };

  const handleAddDict = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zhTerm.trim() || !viPronunciation.trim()) return;
    setSavingDict(true);
    try {
      await nexusApi.addPronunciationEntry({ zhTerm, viPronunciation, notes: dictNotes });
      await onRefresh();
      setZhTerm('');
      setViPronunciation('');
      setDictNotes('');
      onNotify('Đã thêm mục từ điển phát âm ZH->VI.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi lưu từ điển', 'error');
    } finally {
      setSavingDict(false);
    }
  };

  const handleDeleteDict = async (id: string) => {
    try {
      await nexusApi.deletePronunciationEntry(id);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi xóa từ điển', 'error');
    }
  };

  const providers = snapshot.ttsProviders || [];
  const dictionary = snapshot.voiceDictionary || [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Phòng Giọng đọc &amp; Thuyết minh Tiếng Việt</h1>
        <p className="text-sm text-slate-400">
          Khôi phục giọng kể chuyện gốc ({snapshot.settings.defaultVoiceProfile || 'storytelling'}) cho cả thuyết minh &amp; Trợ lý AI, cùng từ điển chuẩn hóa phát âm Trung &rarr; Việt.
        </p>
      </div>

      {/* Bộ chuyển đổi giọng nói */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {providers.map((p) => (
          <div key={p.id} className="nexus-surface rounded-xl p-3.5 flex items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-semibold text-white">{p.name}</div>
              <div className="font-mono text-[10px] text-slate-400">Gói: {p.costTier}</div>
            </div>
            <span className={`font-mono text-[11px] ${p.available ? 'text-emerald-400' : 'text-amber-300'}`}>
              {p.available ? 'SẴN SÀNG' : 'DỰ PHÒNG'}
            </span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-2.5">
          {VOICE_PROFILES.map((vp) => (
            <button
              key={vp.id}
              type="button"
              onClick={() => setSelectedProfile(vp.id)}
              className={`w-full text-left p-4 rounded-xl border transition-colors ${
                selectedProfile === vp.id
                  ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                  : 'nexus-surface text-slate-300 hover:border-white/25'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-semibold">{vp.label}</span>
                <span className="font-mono text-[11px] text-cyan-300">Giọng: {vp.geminiVoice}</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">{vp.description}</p>
            </button>
          ))}
        </div>

        <div className="lg:col-span-7 space-y-6">
          <div className="nexus-surface rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2 text-cyan-400">
              <Mic className="w-4 h-4" />
              <h2 className="font-display text-base font-semibold text-white">Kiểm thử tổng hợp giọng thuyết minh tiếng Việt</h2>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-300 block mb-1">Chỉ dẫn cảm xúc &amp; nhịp điệu</label>
                <input
                  value={emotionNote}
                  onChange={(e) => setEmotionNote(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
                />
              </div>
              <div>
                <label className="text-xs text-slate-300 block mb-1">Lời thuyết minh tiếng Việt (tự áp dụng từ điển phát âm)</label>
                <textarea
                  rows={4}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-black/40 border border-white/15 text-white"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleSynthesize}
              disabled={synthesizing || !sampleText.trim()}
              className="px-4 py-2.5 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-2 disabled:opacity-50"
            >
              {synthesizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>Tổng hợp giọng tiếng Việt thực tế</span>
            </button>

            {audioUrl && (
              <div className="p-4 rounded-xl bg-black/40 border border-cyan-500/30 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-cyan-300 font-medium">
                    Audio WAV đã tạo thành công ({providerUsed}):
                  </p>
                  <a
                    href={withMediaTicket(audioUrl)}
                    download={`bqi_voice_${selectedProfile}.wav`}
                    className="text-[11px] font-mono text-emerald-300 hover:underline"
                  >
                    Tải WAV
                  </a>
                </div>
                <audio key={audioUrl} controls preload="metadata" src={withMediaTicket(audioUrl)} className="w-full" />
              </div>
            )}
          </div>

          {/* Pronunciation Dictionary */}
          <div className="nexus-surface rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-white">
              Từ điển Chuẩn hóa Phát âm Trung → Việt ({dictionary.length})
            </h2>
            <form onSubmit={handleAddDict} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                required
                value={zhTerm}
                onChange={(e) => setZhTerm(e.target.value)}
                placeholder="Thuật ngữ gốc (VD: 抖音)"
                className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
              />
              <input
                required
                value={viPronunciation}
                onChange={(e) => setViPronunciation(e.target.value)}
                placeholder="Cách đọc Việt hóa (Đẩu Âm)"
                className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
              />
              <div className="flex gap-2">
                <input
                  value={dictNotes}
                  onChange={(e) => setDictNotes(e.target.value)}
                  placeholder="Ghi chú"
                  className="w-full px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
                />
                <button
                  type="submit"
                  disabled={savingDict}
                  className="px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white shrink-0"
                >
                  Thêm
                </button>
              </div>
            </form>
            <div className="max-h-48 overflow-y-auto divide-y divide-white/5 text-xs">
              {dictionary.map((entry) => (
                <div key={entry.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-cyan-300">{entry.zhTerm}</span>
                    <span className="text-slate-500 mx-2">&rarr;</span>
                    <span className="font-semibold text-white">{entry.viPronunciation}</span>
                    {entry.notes && <span className="text-slate-400 ml-2">({entry.notes})</span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteDict(entry.id)}
                    className="text-[11px] font-mono text-rose-400 hover:text-rose-300"
                  >
                    Xóa
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function VideoProductionStudioPage({
  snapshot,
  selectedProjectId,
  onSelectProject,
  onRefresh,
  onNavigate,
  onNotify,
}: StudioProps) {
  const [runningId, setRunningId] = useState<string | null>(null);
  const [redoFeedback, setRedoFeedback] = useState('Giọng đọc tự nhiên, nhấn nhá có cảm xúc hơn như người Việt kể chuyện');
  const [redoVoiceProfile, setRedoVoiceProfile] = useState<VoiceProfileId>('storytelling');
  const [redoingVoice, setRedoingVoice] = useState(false);

  const project =
    snapshot.projects.find((p) => p.id === selectedProjectId) || snapshot.projects[0] || null;
  const hasSourceFile = Boolean(project?.sourceVideoPath);
  const liveExec = snapshot.liveExecution;
  const isAnyPipelineRunning = liveExec?.status === 'running';
  const isProjectRunning = Boolean(
    project &&
      (runningId === project.id ||
        (isAnyPipelineRunning && (!liveExec?.projectId || liveExec.projectId === project.id))),
  );
  const isRedoing = Boolean(
    project &&
      (redoingVoice ||
        (isAnyPipelineRunning &&
          liveExec?.mode === 'project_pipeline' &&
          liveExec.projectId === project.id &&
          /làm lại giọng/i.test(liveExec.currentAction || ''))),
  );
  const hasSilentWarning = Boolean(
    project &&
      (project.outputLongUrl || project.outputShortUrl || project.longVideoUrl || project.shortVideoUrl) &&
      project.outputVerifiedPlayable === false,
  );

  const handleRunPipeline = async (projId: string) => {
    setRunningId(projId);
    try {
      await nexusApi.runProjectPipeline(projId, true, true);
      await onRefresh();
      onNotify(
        'Đã khởi chạy dây chuyền sản xuất FFmpeg & QA 5 tầng — theo dõi trực tiếp vị trí và tiến trình xử lý ở thanh trạng thái hoặc Không gian 3D!',
        'info',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi dây chuyền sản xuất', 'error');
    } finally {
      setRunningId(null);
    }
  };

  const handleRedoVoice = async (projId: string) => {
    setRedoingVoice(true);
    try {
      await nexusApi.redoProjectVoice(projId, {
        feedback: redoFeedback.trim() || 'Đọc tự nhiên hơn',
        voiceProfile: redoVoiceProfile,
        async: true,
      });
      await onRefresh();
      onNotify('Đã bắt đầu làm lại giọng thuyết minh & render lại video 16:9 / 9:16.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể làm lại giọng thuyết minh', 'error');
    } finally {
      setRedoingVoice(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Studio Dựng Video Độc lập (FFmpeg)</h1>
          <p className="text-sm text-slate-400">
            Tách giọng thoại gốc để giữ nhạc nền &amp; hiệu ứng, phối giọng thuyết minh tiếng Việt, dựng song song Video Dài (16:9 · 1080p) và YouTube Shorts (9:16 · 1080×1920) không phụ đề.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {snapshot.projects.length > 0 && (
            <select
              value={project?.id || ''}
              onChange={(e) => onSelectProject(e.target.value)}
              className="px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
            >
              {snapshot.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.vnTitle || p.title} ({p.status})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => onNavigate('editorial-studio')}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-white/15 bg-white/5 text-white whitespace-nowrap"
          >
            + Dự án mới
          </button>
        </div>
      </div>

      {!project ? (
        <div className="nexus-surface rounded-2xl p-10 text-center space-y-3">
          <Clapperboard className="w-8 h-8 text-slate-600 mx-auto" />
          <p className="text-sm text-slate-400">Chưa có dự án sản xuất nào. Hãy tạo dự án tại Phòng Biên tập Kịch bản.</p>
          <button
            type="button"
            onClick={() => onNavigate('editorial-studio')}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 text-slate-950"
          >
            Mở Phòng Biên tập
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="nexus-surface rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4" data-agent-target="production">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono text-cyan-400 tabular-nums">
                <span>Mã: {project.id}</span>
                <span>· Trạng thái: {project.status}</span>
                <span>
                  · Ngày sản xuất:{' '}
                  {new Date(project.createdAt).toLocaleString('vi-VN', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                  })}
                </span>
                {project.contentGroup && (
                  <span className="text-emerald-300">· Nhóm: {project.contentGroup}</span>
                )}
                {project.episodeNumber && (
                  <span className="text-violet-300">· Tập {project.episodeNumber}</span>
                )}
              </div>
              <h2 className="font-display text-lg font-semibold text-white">
                {project.vnTitle || project.title}
              </h2>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
                <span>
                  Âm thanh:{' '}
                  <strong className="text-slate-200">
                    {project.audioSeparation
                      ? 'Đã tách thoại & giữ nền'
                      : project.originalAudioPurged
                        ? 'Đã xóa audio gốc'
                        : 'Đang chờ'}
                  </strong>
                </span>
                {project.douyinId && (
                  <>
                    <span>·</span>
                    <span className="font-mono text-slate-300">
                      Douyin ID: {project.douyinId}
                    </span>
                  </>
                )}
                {project.sourceUrl && (
                  <>
                    <span>·</span>
                    <a
                      href={project.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-cyan-400 hover:underline"
                    >
                      Mở link gốc Douyin
                    </a>
                  </>
                )}
                {project.acquisitionMethod && (
                  <>
                    <span>·</span>
                    <span>Nguồn: {project.acquisitionMethod}</span>
                  </>
                )}
              </div>
              {project.stageTimestamps && Object.keys(project.stageTimestamps).length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-1 font-mono text-[10px] text-slate-400 tabular-nums">
                  {Object.entries(project.stageTimestamps).map(([stageKey, ts]) => {
                    const labelMap: Record<string, string> = {
                      research: 'Lấy Douyin',
                      compliance: 'Kiểm định',
                      editorial: 'Biên tập',
                      translation_voice: 'Dịch & Giọng',
                      production: 'Dựng MP4',
                      qa: 'QA',
                      publishing: 'Xuất bản',
                    };
                    const timeStr = ts.completedAt || ts.startedAt;
                    const formatted = timeStr
                      ? new Date(timeStr).toLocaleTimeString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                          hour12: false,
                        })
                      : '--:--';
                    return (
                      <span key={stageKey}>
                        {labelMap[stageKey] || stageKey}: <span className="text-slate-200">{formatted}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleRunPipeline(project.id)}
                disabled={!hasSourceFile || isProjectRunning || isAnyPipelineRunning}
                title={!hasSourceFile ? 'Dự án khôi phục thiếu tệp MP4 nguồn gốc để dựng lại' : undefined}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-2 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isProjectRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>
                  {isProjectRunning
                    ? 'Đang dựng Video & Kiểm định...'
                    : !hasSourceFile
                      ? 'Thiếu video nguồn để dựng lại'
                      : 'Chạy toàn bộ dây chuyền sản xuất'}
                </span>
              </button>
              {project.qaResult?.passed && (
                <button
                  type="button"
                  onClick={() => onNavigate('youtube-publishing')}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-violet-600 hover:bg-violet-500 text-white whitespace-nowrap"
                >
                  Xuất bản YouTube
                </button>
              )}
            </div>
          </div>

          {isAnyPipelineRunning && liveExec && (
            <div className="rounded-xl border border-cyan-500/35 bg-cyan-950/25 px-4 py-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-cyan-200">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                  <span>{liveExec.currentAction}</span>
                </span>
                <span className="font-mono text-cyan-300 tabular-nums">
                  {liveExec.progressPct}% · {liveExec.currentLocation}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-900 overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-300"
                  style={{ width: `${Math.max(4, Math.min(100, liveExec.progressPct))}%` }}
                />
              </div>
            </div>
          )}

          {!hasSourceFile && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>
                Dự án này được khôi phục từ tệp MP4 cũ trong <code className="font-mono">output/</code> và hiện không còn tệp video nguồn gốc trên ổ đĩa. Bạn vẫn có thể xem/tải thành phẩm bên dưới, nhưng không thể dựng lại hay làm lại giọng cho dự án này.
              </span>
            </div>
          )}

          {hasSilentWarning && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-300" />
              <span>
                Kiểm định tự động phát hiện tệp MP4 này bị câm (âm lượng &le; -75 dB — bản cũ trước khi gắn bộ tách/phối âm thanh). Các video mới do Xưởng Dựng AI xuất ra đều tự chặn tệp câm.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* 16:9 Long Video Output */}
            <div className="lg:col-span-7 nexus-surface rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-white">
                  1. Video Dài Hoàn chỉnh (16:9 · 1920×1080 · Không phụ đề)
                </h3>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {project.longDurationSec}s
                </span>
              </div>
              {project.outputLongUrl || project.longVideoUrl ? (
                <VideoPreviewPlayer
                  src={project.outputLongUrl || project.longVideoUrl || ''}
                  downloadUrl={project.outputLongDownloadUrl}
                  poster={project.longThumbUrl}
                  fileName={`long_${project.id}.mp4`}
                  cacheKey={project.updatedAt}
                  className="w-full aspect-video rounded-xl bg-black border border-white/10"
                />
              ) : (
                <div className="w-full aspect-video rounded-xl bg-black/50 border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-500">
                  Nhấn "Chạy toàn bộ dây chuyền sản xuất" để dựng bản 16:9 MP4 thực tế.
                </div>
              )}
              {project.audioSeparation && (
                <div className="text-[11px] text-emerald-200/90 bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/25">
                  <span className="font-semibold">Tách âm thanh:</span> {project.audioSeparation.notes}
                </div>
              )}
              {project.longMetadata && (
                <div className="text-xs text-slate-300 bg-black/30 p-3 rounded-lg border border-white/10 space-y-1">
                  <p className="font-semibold text-white">{project.longMetadata.title}</p>
                  <p className="text-slate-400 line-clamp-2">{project.longMetadata.description}</p>
                </div>
              )}
            </div>

            {/* 9:16 YouTube Shorts Output */}
            <div className="lg:col-span-5 nexus-surface rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-white">
                  2. YouTube Shorts Hoàn chỉnh (9:16 · 1080×1920 · Không phụ đề)
                </h3>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {project.shortDurationSec}s
                </span>
              </div>
              {project.outputShortUrl || project.shortVideoUrl ? (
                <VideoPreviewPlayer
                  src={project.outputShortUrl || project.shortVideoUrl || ''}
                  downloadUrl={project.outputShortDownloadUrl}
                  poster={project.shortThumbUrl}
                  fileName={`short_${project.id}.mp4`}
                  cacheKey={project.updatedAt}
                  className="w-full max-w-[260px] mx-auto aspect-[9/16] rounded-xl bg-black border border-white/10"
                />
              ) : (
                <div className="w-full max-w-[260px] mx-auto aspect-[9/16] rounded-xl bg-black/50 border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-500 p-4 text-center">
                  Bản dựng Shorts 9:16 độc lập (không hiện phụ đề trên video).
                </div>
              )}
              {project.shortMetadata && (
                <div className="text-xs text-slate-300 bg-black/30 p-3 rounded-lg border border-white/10 space-y-1">
                  <p className="font-semibold text-white">{project.shortMetadata.title}</p>
                  <p className="text-slate-400 line-clamp-2">{project.shortMetadata.description}</p>
                </div>
              )}
            </div>
          </div>

          {/* Direct Output Download / Save-to-PC / Folder Notification Panel */}
          <StorageVaultPanel
            compact
            refreshKey={`${snapshot.projects.length}_${snapshot.liveExecution?.updatedAt || ''}`}
            filterProjectId={project.id}
            onNotify={onNotify}
          />

          {/* AI Voice Remake Control */}
          <div className="nexus-surface rounded-2xl p-5 border border-indigo-500/30 space-y-3">
            <div className="flex items-center gap-2 text-indigo-300">
              <RotateCcw className="w-4 h-4" />
              <h3 className="font-display text-sm font-semibold text-white">
                Làm lại giọng thuyết minh (Không cần tải lại video nguồn)
              </h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                value={redoFeedback}
                onChange={(e) => setRedoFeedback(e.target.value)}
                placeholder="Góp ý cho AI (vd: đọc tự nhiên hơn, giảm tốc độ ở đoạn cao trào...)"
                className="md:col-span-6 px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
              />
              <select
                value={redoVoiceProfile}
                onChange={(e) => setRedoVoiceProfile(e.target.value as VoiceProfileId)}
                className="md:col-span-3 px-3 py-2 text-xs rounded-lg bg-black/40 border border-white/15 text-white"
              >
                {VOICE_PROFILES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!hasSourceFile || isRedoing || isAnyPipelineRunning}
                title={!hasSourceFile ? 'Dự án khôi phục thiếu tệp MP4 nguồn gốc' : undefined}
                onClick={() => void handleRedoVoice(project.id)}
                className="md:col-span-3 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isRedoing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                <span>{isRedoing ? 'Đang làm lại giọng...' : 'Làm lại giọng & Render'}</span>
              </button>
            </div>
          </div>

          {project.scenePlan && (
            <div className="nexus-surface rounded-2xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-cyan-300">
                  Kế hoạch Dựng Cảnh Thông minh
                </h3>
                <span className="font-mono text-[11px] text-slate-400">
                  Nhịp dựng: {project.scenePlan.pacingProfile} {project.ttsProviderUsed ? `· Giọng TTS: ${project.ttsProviderUsed}` : ''}
                </span>
              </div>
              <p className="text-xs text-slate-300">{project.scenePlan.storyCompletenessNote}</p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                {project.scenePlan.scenes.map((sc) => (
                  <div key={sc.index} className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px] text-cyan-300 tabular-nums">
                      <span>Cảnh {sc.index} ({sc.startSec}s–{sc.endSec}s)</span>
                      <span className="text-violet-300">{sc.narrativeRole.toUpperCase()}</span>
                    </div>
                    <p className="text-slate-200">{sc.eventSummary}</p>
                    <p className="text-[11px] text-slate-400">
                      Video Dài: {sc.keepInLong ? 'Có' : 'Bỏ'} · Shorts: {sc.keepInShort ? 'Có' : 'Bỏ'} · {sc.transitionStyle}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function QualityAssurancePage({ snapshot, onSelectProject, onNavigate }: StudioProps) {
  const audited = snapshot.projects.filter((p) => p.qaResult);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Kiểm định Chất lượng Video (FFprobe)</h1>
        <p className="text-sm text-slate-400">
          Kiểm tra tự động tỷ lệ khung hình, độ phân giải, luồng audio, độ lớn âm lượng, tách thoại giữ nhạc nền gốc và đồng bộ hình-tiếng (không phụ đề trên video).
        </p>
      </div>

      {audited.length === 0 ? (
        <div className="nexus-surface rounded-2xl p-10 text-center text-sm text-slate-400">
          Chưa có video nào hoàn tất quy trình kiểm định chất lượng.
        </div>
      ) : (
        <div className="space-y-4">
          {audited.map((p) => (
            <div key={p.id} className="nexus-surface rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-semibold text-white">{p.vnTitle || p.title}</h3>
                  <p className="text-xs font-mono text-slate-400">
                    Kiểm định lúc: {p.qaResult?.checkedAt}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {(p.longVideoUrl || p.shortVideoUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject(p.id);
                        onNavigate('video-production');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Xem video</span>
                    </button>
                  )}
                  <span
                    className={`text-xs font-semibold flex items-center gap-1.5 ${
                      p.qaResult?.passed ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {p.qaResult?.passed ? <CheckCircle2 className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                    {p.qaResult?.passed ? 'ĐẠT TIÊU CHUẨN XUẤT BẢN' : 'PHÁT HIỆN LỖI CẦN XỬ LÝ'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
                <div className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-1">
                  <p className="text-cyan-400 font-semibold">Video Dài (16:9)</p>
                  <p className="text-slate-300">
                    Độ phân giải: {p.qaResult?.longProbe?.width}×{p.qaResult?.longProbe?.height} ({p.qaResult?.longProbe?.aspectRatio || '16:9'}) · Chuẩn: {p.qaResult?.longProbe?.codecName || 'h264'}
                  </p>
                  <p className="text-slate-300">
                    Thời lượng: {p.qaResult?.longProbe?.durationSec.toFixed(1)}s · Lệch tiếng: {p.qaResult?.longProbe?.syncDriftSec ?? 0}s · Dung lượng: {((p.qaResult?.longProbe?.fileSizeBytes || 0) / 1024).toFixed(0)} KB
                  </p>
                  <p className="text-slate-300">
                    Luồng Audio: {p.qaResult?.longProbe?.audioStreams} · Tần số: {p.qaResult?.longProbe?.sampleRate} Hz · Âm lượng: {p.qaResult?.longProbe?.meanVolumeDb} dB
                  </p>
                  <p className="text-slate-300">
                    Khung đen: {p.qaResult?.longProbe?.blackFrameSegments ?? 0} · Đồng bộ lời đọc: {p.qaResult?.longProbe?.subtitlesSynced ? 'Đạt' : 'Chưa đạt'} · Khớp hình-tiếng: {p.qaResult?.longProbe?.visualDialogueAligned ? 'Đạt' : 'Chưa đạt'}
                  </p>
                  <p className="text-emerald-400">
                    Tách thoại gốc &amp; giữ nền: {p.qaResult?.longProbe?.originalAudioPurged ? 'Đạt (đã tách carrier gốc)' : 'Chưa đạt'}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-1">
                  <p className="text-violet-400 font-semibold">YouTube Shorts (9:16)</p>
                  <p className="text-slate-300">
                    Độ phân giải: {p.qaResult?.shortProbe?.width}×{p.qaResult?.shortProbe?.height} ({p.qaResult?.shortProbe?.aspectRatio || '9:16'}) · Chuẩn: {p.qaResult?.shortProbe?.codecName || 'h264'}
                  </p>
                  <p className="text-slate-300">
                    Thời lượng: {p.qaResult?.shortProbe?.durationSec.toFixed(1)}s · Lệch tiếng: {p.qaResult?.shortProbe?.syncDriftSec ?? 0}s · Dung lượng: {((p.qaResult?.shortProbe?.fileSizeBytes || 0) / 1024).toFixed(0)} KB
                  </p>
                  <p className="text-slate-300">
                    Luồng Audio: {p.qaResult?.shortProbe?.audioStreams} · Tần số: {p.qaResult?.shortProbe?.sampleRate} Hz · Âm lượng: {p.qaResult?.shortProbe?.meanVolumeDb} dB
                  </p>
                  <p className="text-slate-300">
                    Khung đen: {p.qaResult?.shortProbe?.blackFrameSegments ?? 0} · Đồng bộ lời đọc: {p.qaResult?.shortProbe?.subtitlesSynced ? 'Đạt' : 'Chưa đạt'} · Khớp hình-tiếng: {p.qaResult?.shortProbe?.visualDialogueAligned ? 'Đạt' : 'Chưa đạt'}
                  </p>
                  <p className="text-emerald-400">
                    Tách thoại gốc &amp; giữ nền: {p.qaResult?.shortProbe?.originalAudioPurged ? 'Đạt (đã tách carrier gốc)' : 'Chưa đạt'}
                  </p>
                </div>
              </div>

              {p.qaResult?.levels && p.qaResult.levels.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/30">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/10 text-slate-400">
                      <tr>
                        <th className="py-2.5 px-3">Cấp độ kiểm định</th>
                        <th className="py-2.5 px-3">Bài kiểm tra</th>
                        <th className="py-2.5 px-3">Kết quả đo thực tế</th>
                        <th className="py-2.5 px-3 text-right">Trạng thái</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {p.qaResult.levels.map((lv) => (
                        <tr key={`${lv.level}_${lv.testName}`}>
                          <td className="py-2 px-3 font-mono text-cyan-300 whitespace-nowrap">{lv.levelName}</td>
                          <td className="py-2 px-3 text-slate-200">{lv.testName}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-300">
                            {lv.actualResult}
                            {lv.repairAction && <div className="text-amber-300">Tự sửa: {lv.repairAction}</div>}
                            {lv.retestResult && <div className="text-emerald-300">Kiểm lại: {lv.retestResult}</div>}
                          </td>
                          <td className={`py-2 px-3 text-right font-mono font-semibold ${lv.status === 'PASS' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {lv.status === 'PASS' ? 'ĐẠT' : 'LỖI'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {p.qaResult && p.qaResult.issues.length > 0 && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {p.qaResult.issues.join(' | ')}
                  {p.qaResult.routedDepartment && (
                    <span className="ml-2 font-mono text-amber-300">
                      (Chuyển bộ phận: {p.qaResult.routedDepartment})
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
