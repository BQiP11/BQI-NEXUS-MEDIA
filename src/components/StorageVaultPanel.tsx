import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  FolderOutput,
  HardDrive,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { ensureMediaTicket, nexusApi, withMediaTicket } from '../lib/api';
import { VideoPreviewPlayer } from './VideoPreviewPlayer';
import type { BqiStorageTreeResponse, BqiStoredFile } from '../types/nexus';

interface StorageVaultPanelProps {
  refreshKey?: string | number;
  filterProjectId?: string;
  compact?: boolean;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}

export function StorageVaultPanel({
  refreshKey,
  filterProjectId,
  compact = false,
  onNotify,
}: StorageVaultPanelProps) {
  const [tree, setTree] = useState<BqiStorageTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<BqiStoredFile['folder'] | 'ALL_FINAL'>('ALL_FINAL');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [previewFile, setPreviewFile] = useState<BqiStoredFile | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [savingToPcId, setSavingToPcId] = useState<string | null>(null);
  const [openNotice, setOpenNotice] = useState<string | null>(null);

  const loadTree = useCallback(async () => {
    setLoading(true);
    try {
      const [data] = await Promise.all([nexusApi.getStorageTree(), ensureMediaTicket()]);
      setTree(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đọc cấu trúc thư mục BQI_P11.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadTree();
  }, [loadTree, refreshKey]);

  useEffect(() => {
    if (!previewFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewFile(null);
        setPreviewText(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewFile]);

  const handleOpenServerFolder = async (folderPath?: string) => {
    try {
      const res = await nexusApi.openServerStorageFolder(folderPath);
      setOpenNotice(res.reason);
      onNotify(res.reason, res.supported ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể mở thư mục.', 'error');
    }
  };

  const handleSaveToPcDirectory = async (file: BqiStoredFile) => {
    const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
    if (!picker) {
      onNotify(
        'Trình duyệt này chưa hỗ trợ File System Access API. Hãy bấm "Tải về máy tính" để tải trực tiếp tệp MP4.',
        'info',
      );
      return;
    }
    setSavingToPcId(file.id);
    try {
      await ensureMediaTicket();
      const rootHandle = await picker({ mode: 'readwrite' });
      const bqiHandle = await rootHandle.getDirectoryHandle('BQI_P11', { create: true });
      const folderParts = file.folder.split('/');
      let targetDir = bqiHandle;
      for (const part of folderParts) {
        targetDir = await targetDir.getDirectoryHandle(part, { create: true });
      }
      const dlUrl = withMediaTicket(file.downloadUrl) || file.downloadUrl;
      const resp = await fetch(dlUrl);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} khi tải file từ máy chủ.`);
      }
      const blob = await resp.blob();
      const fileHandle = await targetDir.getFileHandle(file.fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      onNotify(`Đã lưu trực tiếp "${file.relativePath}" vào thư mục trên máy tính của bạn!`, 'success');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      onNotify(err instanceof Error ? err.message : 'Lưu trực tiếp vào thư mục máy tính thất bại.', 'error');
    } finally {
      setSavingToPcId(null);
    }
  };

  const handleOpenPreview = async (file: BqiStoredFile) => {
    await ensureMediaTicket();
    setPreviewFile(file);
    setPreviewText(null);
    if (/\.(json|jsonl|srt|txt)$/i.test(file.fileName) && file.previewUrl) {
      try {
        const res = await fetch(withMediaTicket(file.previewUrl) || file.previewUrl);
        if (res.ok) {
          const text = await res.text();
          setPreviewText(text.slice(0, 6000));
        }
      } catch {
        setPreviewText('Không đọc được nội dung văn bản xem trước.');
      }
    }
  };

  if (!tree && loading) {
    return (
      <div className="nexus-surface rounded-2xl p-6 flex items-center gap-3 text-xs font-mono text-slate-400">
        <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
        Đang kiểm kê cấu trúc thư mục BQI_P11/...
      </div>
    );
  }

  if (!tree) return null;

  const matchesProject = (f: BqiStoredFile) => (!filterProjectId ? true : !f.projectId || f.projectId === filterProjectId);
  const matchesGroup = (f: BqiStoredFile) => (selectedGroup === 'ALL' ? true : f.contentGroup === selectedGroup);

  const availableGroups = Array.from(
    new Set(tree.files.map((f) => f.contentGroup).filter((g): g is string => Boolean(g))),
  );

  const finalOutputs = tree.files.filter(
    (f) =>
      (f.folder === '06_FINAL_VIDEOS/Long_Videos' || f.folder === '06_FINAL_VIDEOS/Shorts') &&
      f.fileName.toLowerCase().endsWith('.mp4') &&
      matchesProject(f) &&
      matchesGroup(f),
  );

  const visibleFiles =
    selectedFolder === 'ALL_FINAL'
      ? finalOutputs
      : tree.files.filter((f) => f.folder === selectedFolder && matchesProject(f) && matchesGroup(f));

  return (
    <div className="nexus-surface rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-white">
              Kho Lưu Trữ Có Cấu Trúc BQI_P11/
            </h2>
            <span className="font-mono text-[11px] text-cyan-300">
              {tree.environmentMode === 'localhost' ? 'MÁY CỤC BỘ' : 'MÁY CHỦ ĐÁM MÂY'}
            </span>
          </div>
          <p className="font-mono text-[11px] text-slate-400 break-all">{tree.rootPath}</p>
          <p className="text-xs text-slate-300">{tree.environmentNotice}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenServerFolder()}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 inline-flex items-center gap-1.5"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
            Mở thư mục
          </button>
          <button
            type="button"
            onClick={() => void loadTree()}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-400/50 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Cập nhật kho file
          </button>
        </div>
      </div>

      {openNotice && (
        <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/25 px-3.5 py-2 text-xs text-cyan-100">
          {openNotice}
        </div>
      )}

      {/* Finished Output Delivery Notification Cards */}
      {finalOutputs.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="w-4 h-4" />
            <span>
              Thông báo File Thành Phẩm Sẵn Sàng Tải Về ({finalOutputs.length} video MP4)
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {finalOutputs.slice(0, compact ? 4 : 8).map((file) => (
              <div
                key={file.id}
                className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] text-emerald-300">
                      {file.folder.includes('Shorts') ? 'VIDEO NGẮN SHORTS (9:16)' : 'VIDEO DÀI (16:9)'} · {file.format}
                      {file.contentGroup ? ` · ${file.contentGroup}` : ''}
                    </div>
                    <div className="text-sm font-semibold text-white truncate">{file.fileName}</div>
                  </div>
                  <span className="font-mono text-xs text-slate-300 shrink-0 tabular-nums">
                    {(file.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                  </span>
                </div>

                <div className="font-mono text-[11px] text-slate-400 break-all">
                  Đường dẫn: {file.relativePath}
                </div>
                {file.originalDouyinUrl && (
                  <div className="text-[11px] text-slate-400 truncate flex items-center gap-1">
                    <ExternalLink className="w-3 h-3 shrink-0" />
                    <span className="truncate">Douyin gốc: {file.originalDouyinUrl}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenPreview(file)}
                    className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25 inline-flex items-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Xem trước
                  </button>
                  <a
                    href={withMediaTicket(file.downloadUrl)}
                    download={file.fileName}
                    className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 inline-flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Tải về máy tính
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleSaveToPcDirectory(file)}
                    disabled={savingToPcId === file.id}
                    className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    {savingToPcId === file.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderOutput className="w-3.5 h-3.5" />
                    )}
                    Lưu vào thư mục trên máy
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Folder Tree & Content Group Browser */}
      {!compact && (
        <div className="space-y-3 pt-2 border-t border-white/10">
          {availableGroups.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[11px] text-slate-400 mr-1">Nhóm nội dung:</span>
              <button
                type="button"
                onClick={() => setSelectedGroup('ALL')}
                className={`px-2 py-1 rounded-md text-[11px] font-mono ${
                  selectedGroup === 'ALL'
                    ? 'bg-violet-500 text-white font-semibold'
                    : 'bg-black/40 border border-white/10 text-slate-300 hover:text-white'
                }`}
              >
                Tất cả nhóm
              </button>
              {availableGroups.map((grp) => (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setSelectedGroup(grp)}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono ${
                    selectedGroup === grp
                      ? 'bg-violet-500 text-white font-semibold'
                      : 'bg-black/40 border border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  {grp}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedFolder('ALL_FINAL')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-mono transition ${
                selectedFolder === 'ALL_FINAL'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'bg-black/40 border border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              Thành phẩm MP4 ({finalOutputs.length})
            </button>
            {tree.folders.map((f) => (
              <button
                key={f.folder}
                type="button"
                onClick={() => setSelectedFolder(f.folder)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-mono transition ${
                  selectedFolder === f.folder
                    ? 'bg-cyan-500 text-slate-950 font-semibold'
                    : 'bg-black/40 border border-white/10 text-slate-300 hover:text-white'
                }`}
              >
                {f.label} ({f.fileCount})
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/30">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-slate-400">
                <tr>
                  <th className="py-2.5 px-3">Tên tệp</th>
                  <th className="py-2.5 px-3">Đường dẫn BQI_P11</th>
                  <th className="py-2.5 px-3 text-right">Kích thước</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visibleFiles.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      Thư mục này chưa có tệp nào.
                    </td>
                  </tr>
                ) : (
                  visibleFiles.map((file) => (
                    <tr key={file.id} className="hover:bg-white/[0.02]">
                      <td className="py-2 px-3 font-medium text-white">{file.fileName}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-cyan-300">{file.relativePath}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                        {file.sizeBytes >= 1024 * 1024
                          ? `${(file.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
                          : `${Math.max(1, Math.round(file.sizeBytes / 1024))} KB`}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-400">{file.status}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {file.previewUrl && (
                            <button
                              type="button"
                              onClick={() => void handleOpenPreview(file)}
                              className="px-2 py-1 rounded border border-cyan-500/40 text-cyan-300 hover:bg-cyan-950/40"
                            >
                              Xem
                            </button>
                          )}
                          <a
                            href={withMediaTicket(file.downloadUrl)}
                            download={file.fileName}
                            className="px-2 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30"
                          >
                            Tải về
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Centered Modal Preview Overlay (immediately visible on click) */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => {
            setPreviewFile(null);
            setPreviewText(null);
          }}
        >
          <div
            className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-cyan-500/40 bg-[#040914] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
              <div className="min-w-0">
                <p className="font-mono text-[11px] text-cyan-400 break-all">{previewFile.relativePath}</p>
                <p className="text-base font-semibold text-white truncate">{previewFile.fileName}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPreviewFile(null);
                  setPreviewText(null);
                }}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white shrink-0"
                aria-label="Đóng xem trước"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {/\.(mp4|mov|webm)$/i.test(previewFile.fileName) && previewFile.previewUrl && (
              <VideoPreviewPlayer
                src={previewFile.previewUrl}
                downloadUrl={previewFile.downloadUrl}
                fileName={previewFile.fileName}
                autoPlay
                cacheKey={`${previewFile.sizeBytes}_${previewFile.updatedAt || ''}`}
                className="max-h-[65vh] w-full rounded-xl bg-black border border-white/10"
              />
            )}
            {/\.(wav|mp3)$/i.test(previewFile.fileName) && previewFile.previewUrl && (
              <audio key={previewFile.id} controls autoPlay src={withMediaTicket(previewFile.previewUrl)} className="w-full" />
            )}
            {/\.(png|jpg|jpeg)$/i.test(previewFile.fileName) && previewFile.previewUrl && (
              <img
                src={withMediaTicket(previewFile.previewUrl)}
                alt={previewFile.fileName}
                className="max-h-[65vh] mx-auto rounded-lg border border-white/10"
              />
            )}
            {previewText !== null && (
              <pre className="max-h-[60vh] overflow-auto rounded-lg bg-black/60 p-3 font-mono text-[11px] text-slate-200 whitespace-pre-wrap">
                {previewText}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
