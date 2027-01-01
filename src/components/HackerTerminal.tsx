import { useState } from 'react';
import { ChevronDown, ChevronRight, Cpu, Terminal } from 'lucide-react';
import type {
  DepartmentId,
  LiveExecutionState,
  PipelineJobItem,
  TerminalLogEntry,
} from '../types/nexus';

interface HackerTerminalProps {
  logs: TerminalLogEntry[];
  liveExecution?: LiveExecutionState;
  jobs?: PipelineJobItem[];
  maxHeightClass?: string;
}

interface CyberModuleSpec {
  id: string;
  name: string;
  dept: DepartmentId;
  stageMatch?: PipelineJobItem['stage'][];
}

const CYBER_MODULES: CyberModuleSpec[] = [
  { id: 'douyin_scanner', name: 'QUÉT DOUYIN', dept: 'research' },
  { id: 'source_collector', name: 'THU THẬP NGUỒN', dept: 'compliance', stageMatch: ['VIDEO_INGESTION'] },
  { id: 'video_analyzer', name: 'PHÂN TÍCH VIDEO', dept: 'editorial', stageMatch: ['CONTENT_ANALYSIS'] },
  { id: 'content_translator', name: 'DỊCH LỜI THOẠI', dept: 'editorial', stageMatch: ['VIETNAMESE_SCRIPT'] },
  { id: 'voice_synthesizer', name: 'GIỌNG THUYẾT MINH', dept: 'translation_voice', stageMatch: ['VOICE_GENERATION'] },
  { id: 'video_editor', name: 'DỰNG VIDEO FFMPEG', dept: 'production', stageMatch: ['LONG_VIDEO_PRODUCTION', 'SHORT_VIDEO_PRODUCTION'] },
  { id: 'quality_control', name: 'KIỂM ĐỊNH QA', dept: 'qa', stageMatch: ['QUALITY_ASSURANCE'] },
  { id: 'youtube_publisher', name: 'XUẤT BẢN YOUTUBE', dept: 'publishing', stageMatch: ['YOUTUBE_SCHEDULING', 'PUBLISHING'] },
];

export function HackerTerminal({
  logs,
  liveExecution,
  jobs = [],
  maxHeightClass = 'max-h-[340px]',
}: HackerTerminalProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState<'all' | TerminalLogEntry['level']>('all');

  const filtered = levelFilter === 'all' ? logs : logs.filter((l) => l.level === levelFilter);

  const resolveModuleState = (mod: CyberModuleSpec): {
    status: 'RUNNING' | 'COMPLETED' | 'ERROR' | 'IDLE';
    detail: string;
  } => {
    const step = liveExecution?.steps.find((s) => s.department === mod.dept);
    if (liveExecution?.status === 'running' && step) {
      if (step.status === 'running') return { status: 'RUNNING', detail: step.detail };
      if (step.status === 'completed') return { status: 'COMPLETED', detail: step.detail };
      if (step.status === 'failed') return { status: 'ERROR', detail: step.detail };
    }

    const matchingJobs = mod.stageMatch
      ? jobs.filter((j) => mod.stageMatch!.includes(j.stage))
      : jobs.filter((j) => j.department === mod.dept);

    const active = matchingJobs.find((j) => j.status === 'running');
    if (active) return { status: 'RUNNING', detail: active.inputSummary };

    const errored = matchingJobs.find(
      (j) => j.status === 'failed' || j.status === 'dead_letter' || j.status === 'needs_intervention',
    );
    if (errored) {
      return { status: 'ERROR', detail: errored.errorDescription || errored.errorCode || 'Tác vụ lỗi' };
    }

    const completed = matchingJobs.find((j) => j.status === 'completed');
    if (completed) {
      return { status: 'COMPLETED', detail: completed.outputSummary || 'Đã hoàn tất' };
    }

    return { status: 'IDLE', detail: 'Đang chờ' };
  };

  const levelColor = (level: TerminalLogEntry['level']) => {
    switch (level) {
      case 'success':
        return 'text-emerald-400';
      case 'warn':
        return 'text-amber-400';
      case 'error':
        return 'text-rose-400';
      case 'ai':
        return 'text-violet-400';
      default:
        return 'text-cyan-400';
    }
  };

  return (
    <div className="nexus-surface rounded-2xl overflow-hidden flex flex-col">
      {/* Cyber Intelligence Header */}
      <div className="px-4 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 bg-[#050b16]">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-4 h-4 text-cyan-400" />
          <h3 className="font-display text-sm font-semibold text-white">
            Ma trận Tác vụ AI &amp; Nhật ký Thời gian Thực BQI.P11
          </h3>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            · {filtered.length} sự kiện thực
          </span>
        </div>

        <div className="flex items-center gap-1 p-0.5 bg-black/40 rounded-lg border border-white/10">
          {(['all', 'info', 'ai', 'success', 'warn', 'error'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setLevelFilter(lvl)}
              className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                levelFilter === lvl
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {lvl === 'all'
                ? 'Tất cả'
                : lvl === 'info'
                  ? 'Thông tin'
                  : lvl === 'ai'
                    ? 'AI'
                    : lvl === 'success'
                      ? 'Thành công'
                      : lvl === 'warn'
                        ? 'Cảnh báo'
                        : 'Lỗi'}
            </button>
          ))}
        </div>
      </div>

      {/* 8 Real-Time Cyber Modules Grid */}
      <div className="border-b border-white/10 bg-[#040812] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
          <span className="inline-flex items-center gap-1.5 text-cyan-300">
            <Cpu className="w-3.5 h-3.5" />
            8 PHÂN HỆ XỬ LÝ THỜI GIAN THỰC (DỮ LIỆU THẬT 100%)
          </span>
          {liveExecution && (
            <span className="text-slate-300 tabular-nums">
              TRẠNG THÁI:{' '}
              <span className="text-cyan-300">
                {liveExecution.status === 'running'
                  ? 'ĐANG CHẠY'
                  : liveExecution.status === 'completed'
                    ? 'HOÀN TẤT'
                    : liveExecution.status === 'error'
                      ? 'CÓ LỖI'
                      : 'CHỜ LỆNH'}
              </span>{' '}
              · {liveExecution.progressPct}%
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          {CYBER_MODULES.map((mod) => {
            const st = resolveModuleState(mod);
            const borderCls =
              st.status === 'RUNNING'
                ? 'border-cyan-400/70 bg-cyan-950/35 text-cyan-100'
                : st.status === 'COMPLETED'
                  ? 'border-emerald-500/40 bg-emerald-950/20 text-emerald-100'
                  : st.status === 'ERROR'
                    ? 'border-rose-500/60 bg-rose-950/30 text-rose-100'
                    : 'border-white/10 bg-black/40 text-slate-400';
            const badgeCls =
              st.status === 'RUNNING'
                ? 'text-cyan-300'
                : st.status === 'COMPLETED'
                  ? 'text-emerald-400'
                  : st.status === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-slate-500';
            const statusLabel =
              st.status === 'RUNNING'
                ? 'ĐANG XỬ LÝ'
                : st.status === 'COMPLETED'
                  ? 'HOÀN TẤT'
                  : st.status === 'ERROR'
                    ? 'LỖI'
                    : 'CHỜ LỆNH';
            return (
              <div key={mod.id} className={`rounded-lg border p-2 font-mono ${borderCls}`}>
                <div className="text-[10px] font-semibold truncate text-white">{mod.name}</div>
                <div className={`text-[10px] mt-0.5 ${badgeCls}`}>{statusLabel}</div>
                <div className="text-[10px] mt-0.5 truncate opacity-80" title={st.detail}>
                  {st.detail}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Execution Log Feed */}
      <div className={`${maxHeightClass} overflow-y-auto p-3 space-y-1 font-mono text-xs bg-[#04070f]`}>
        {filtered.length === 0 ? (
          <p className="text-slate-500 py-6 text-center">
            Chưa có log hệ thống khớp bộ lọc hiện tại.
          </p>
        ) : (
          filtered.map((entry) => {
            const isOpen = expandedId === entry.id;
            const timeStr = new Date(entry.timestamp).toLocaleTimeString('vi-VN', {
              hour12: false,
            });
            return (
              <div key={entry.id} className="rounded-lg hover:bg-white/[0.03] transition-colors">
                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? null : entry.id)}
                  className="w-full text-left px-2.5 py-1.5 flex items-start gap-2.5"
                >
                  <span className="text-slate-500 shrink-0 mt-0.5">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span className="text-slate-500 shrink-0">[{timeStr}]</span>
                  <span className={`font-semibold shrink-0 ${levelColor(entry.level)}`}>
                    {entry.code}
                  </span>
                  <span className="text-slate-300 flex-1 break-words">{entry.message}</span>
                </button>
                {isOpen && (
                  <div className="px-9 pb-2.5 pt-1 text-[11px] text-slate-400 space-y-1 border-t border-white/5">
                    <div>
                      Bộ phận xử lý: <span className="text-slate-200">{entry.agent}</span> ·
                      Thời gian: <span className="text-slate-200">{entry.timestamp}</span>
                    </div>
                    {entry.details && <div className="text-slate-300">{entry.details}</div>}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
