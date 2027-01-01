import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, MousePointer2, Play, Square, X } from 'lucide-react';
import type { DepartmentId, SystemSnapshotResponse } from '../types/nexus';

interface CursorAgentConfig {
  id: DepartmentId;
  label: string;
  shortRole: string;
  color: string;
  defaultAction: string;
  idleOffset: { xPct: number; yPct: number };
}

const CURSOR_AGENTS: CursorAgentConfig[] = [
  {
    id: 'research',
    label: 'Radar Douyin',
    shortRole: 'Quét Feed Android',
    color: '#22d3ee',
    defaultAction: 'Đang lấy video thật >= 2 phút từ Douyin Android Feed API...',
    idleOffset: { xPct: 12, yPct: 30 },
  },
  {
    id: 'compliance',
    label: 'Kiểm Định',
    shortRole: 'FFprobe & Gemini',
    color: '#f59e0b',
    defaultAction: 'Kiểm tra thời lượng >= 120s, hình ảnh/âm thanh & xóa audio gốc...',
    idleOffset: { xPct: 24, yPct: 40 },
  },
  {
    id: 'editorial',
    label: 'Biên Tập & Dịch',
    shortRole: 'Kịch bản & Lời thoại',
    color: '#a78bfa',
    defaultAction: 'Bóc tách lời thoại gốc & biên dịch tiếng Việt tự nhiên...',
    idleOffset: { xPct: 38, yPct: 36 },
  },
  {
    id: 'translation_voice',
    label: 'Giọng Đọc & Mix',
    shortRole: 'TTS & Tách nền',
    color: '#f472b6',
    defaultAction: 'Tách nhạc nền giữ SFX, tạo thuyết minh tiếng Việt & căn nhịp...',
    idleOffset: { xPct: 52, yPct: 46 },
  },
  {
    id: 'production',
    label: 'Dựng Video',
    shortRole: 'FFmpeg 16:9 / 9:16',
    color: '#34d399',
    defaultAction: 'Xuất đồng bộ bản Dài 1080p & Shorts 1080x1920 + Thumbnail...',
    idleOffset: { xPct: 68, yPct: 38 },
  },
  {
    id: 'qa',
    label: 'Kiểm Tra QA',
    shortRole: 'Kiểm định 5 tầng',
    color: '#60a5fa',
    defaultAction: 'Đo độ lớn âm thanh dB, khung hình đen, đồng bộ & sẵn sàng xuất bản...',
    idleOffset: { xPct: 82, yPct: 48 },
  },
];

interface CursorPoint {
  x: number;
  y: number;
  anchored: boolean;
}

interface LiveAgentCursorsProps {
  snapshot: SystemSnapshotResponse | null;
  enabled: boolean;
  onToggle: () => void;
}

function formatClock(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function LiveAgentCursors({ snapshot, enabled, onToggle }: LiveAgentCursorsProps) {
  const [positions, setPositions] = useState<Record<string, CursorPoint>>({});
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [clickingId, setClickingId] = useState<string | null>(null);
  const [dockExpanded, setDockExpanded] = useState(true);
  const prevActiveRef = useRef<string | null>(null);
  const stripRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const liveExec = snapshot?.liveExecution;
  const isLiveRunning = liveExec?.status === 'running';
  const isReplaying = replayIndex !== null && !isLiveRunning;

  const activeDepartmentId: DepartmentId | null = useMemo(() => {
    if (isLiveRunning && liveExec?.currentDepartment) {
      return liveExec.currentDepartment;
    }
    if (isReplaying && replayIndex !== null && CURSOR_AGENTS[replayIndex]) {
      return CURSOR_AGENTS[replayIndex].id;
    }
    return null;
  }, [isLiveRunning, liveExec?.currentDepartment, isReplaying, replayIndex]);

  // Replay timer (clearly marked preview when no live run is active)
  useEffect(() => {
    if (!enabled || !isReplaying || replayIndex === null) return;
    const timer = window.setTimeout(() => {
      if (replayIndex >= CURSOR_AGENTS.length - 1) {
        setReplayIndex(null);
      } else {
        setReplayIndex(replayIndex + 1);
      }
    }, 1850);
    return () => window.clearTimeout(timer);
  }, [enabled, isReplaying, replayIndex]);

  // Trigger brief click pulse whenever the active agent changes
  useEffect(() => {
    if (!enabled || !activeDepartmentId) {
      prevActiveRef.current = null;
      return;
    }
    if (prevActiveRef.current !== activeDepartmentId) {
      prevActiveRef.current = activeDepartmentId;
      setClickingId(activeDepartmentId);
      const t = window.setTimeout(() => setClickingId(null), 650);
      return () => window.clearTimeout(t);
    }
  }, [enabled, activeDepartmentId]);

  const computePositions = useCallback(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const next: Record<string, CursorPoint> = {};

    CURSOR_AGENTS.forEach((agent, idx) => {
      const targetEl = document.querySelector<HTMLElement>(
        `[data-agent-target="${agent.id}"]`,
      );
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect();
        const visible =
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 8 &&
          rect.top < vh - 8 &&
          rect.right > 8 &&
          rect.left < vw - 8;
        if (visible) {
          // Slight deterministic offset so multiple cursors never overlap identically
          const jitterX = (idx % 2 === 0 ? 0.62 : 0.72) * rect.width;
          const jitterY = Math.min(rect.height - 6, Math.max(12, rect.height * 0.5));
          next[agent.id] = {
            x: Math.max(14, Math.min(vw - 180, rect.left + jitterX)),
            y: Math.max(14, Math.min(vh - 64, rect.top + jitterY)),
            anchored: true,
          };
          return;
        }
      }

      const fallbackEl = stripRefs.current[agent.id];
      if (fallbackEl) {
        const fRect = fallbackEl.getBoundingClientRect();
        if (fRect.width > 0 && fRect.height > 0) {
          next[agent.id] = {
            x: Math.max(14, Math.min(vw - 180, fRect.left + fRect.width * 0.5)),
            y: Math.max(14, Math.min(vh - 64, fRect.top - 10)),
            anchored: false,
          };
          return;
        }
      }

      next[agent.id] = {
        x: Math.max(18, Math.min(vw - 180, (agent.idleOffset.xPct / 100) * vw)),
        y: Math.max(76, Math.min(vh - 110, (agent.idleOffset.yPct / 100) * vh)),
        anchored: false,
      };
    });

    setPositions(next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    computePositions();
    const timer = window.setInterval(computePositions, 800);
    window.addEventListener('resize', computePositions);
    window.addEventListener('scroll', computePositions, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', computePositions);
      window.removeEventListener('scroll', computePositions, true);
    };
  }, [enabled, computePositions, activeDepartmentId, dockExpanded, liveExec?.currentStepIndex]);

  if (!enabled) return null;

  const showFloatingCursors = isLiveRunning || isReplaying;

  const getStepInfo = (agent: CursorAgentConfig, idx: number) => {
    const liveStep = liveExec?.steps?.find((s) => s.department === agent.id);
    if (isLiveRunning || liveExec?.status === 'completed' || liveExec?.status === 'error') {
      if (liveStep) {
        return {
          status: liveStep.status,
          detail: liveStep.detail,
          time: formatClock(liveStep.completedAt || liveStep.startedAt),
        };
      }
    }
    if (isReplaying && replayIndex !== null) {
      return {
        status: idx < replayIndex ? 'completed' : idx === replayIndex ? 'running' : 'pending',
        detail: idx <= replayIndex ? agent.defaultAction : 'Chờ đến lượt',
        time: null,
      };
    }
    return {
      status: 'pending' as const,
      detail: 'Chờ lệnh sản xuất',
      time: null,
    };
  };

  return (
    <>
      {/* Compositor-only multi-cursor layer (never blocks clicks) */}
      {showFloatingCursors && (
        <div
          className="pointer-events-none fixed inset-0 z-40 overflow-hidden"
          aria-hidden="true"
        >
          {CURSOR_AGENTS.map((agent, idx) => {
            const pt = positions[agent.id];
            if (!pt) return null;
            const info = getStepInfo(agent, idx);
            const isActive = agent.id === activeDepartmentId;
            const isDone = info.status === 'completed';
            const isClicking = clickingId === agent.id;

            // Keep idle cursors quiet so the screen stays calm and readable
            if (!isActive && !isDone && isReplaying) return null;

            return (
              <div
                key={agent.id}
                className="fixed left-0 top-0 will-change-transform"
                style={{
                  transform: `translate3d(${Math.round(pt.x)}px, ${Math.round(pt.y)}px, 0)`,
                  transition: 'transform 680ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease',
                  opacity: isActive ? 1 : isDone ? 0.78 : 0.42,
                }}
              >
                {/* Click ripple ring using compositor transform/opacity only */}
                {isClicking && (
                  <span
                    className="absolute -left-2 -top-2 h-6 w-6 rounded-full border-2"
                    style={{
                      borderColor: agent.color,
                      transform: 'scale(1.85)',
                      opacity: 0.45,
                      transition: 'transform 520ms ease-out, opacity 520ms ease-out',
                    }}
                  />
                )}

                <MousePointer2
                  className="h-5 w-5 drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]"
                  style={{
                    color: agent.color,
                    fill: isActive ? agent.color : 'rgba(5,8,17,0.85)',
                  }}
                />

                <div
                  className="mt-0.5 ml-3 flex max-w-[230px] flex-col rounded-md border px-2 py-1 text-[11px] leading-tight shadow-lg"
                  style={{
                    backgroundColor: 'rgba(7, 11, 23, 0.94)',
                    borderColor: isActive ? agent.color : 'rgba(148,163,184,0.28)',
                  }}
                >
                  <div className="flex items-center gap-1.5 whitespace-nowrap font-semibold text-white">
                    <span
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: agent.color }}
                    />
                    <span>{agent.label}</span>
                    {isDone && <Check className="h-3 w-3 shrink-0 text-emerald-400" />}
                    {info.time && (
                      <span className="ml-auto font-mono text-[10px] font-normal text-slate-400 tabular-nums">
                        {info.time}
                      </span>
                    )}
                  </div>
                  {isActive && (
                    <span className="mt-0.5 line-clamp-2 text-[10px] text-slate-300">
                      {info.detail}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Docked live cursor strip (bottom-left, stays out of the way of right-side Voice Dock) */}
      <div className="fixed bottom-4 left-4 z-40 max-w-[calc(100vw-6rem)]">
        <div className="rounded-xl border border-slate-700/80 bg-[#070b17]/95 shadow-2xl">
          <div className="flex items-center gap-2 px-3 py-2 text-xs">
            <MousePointer2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
            <button
              type="button"
              onClick={() => setDockExpanded((v) => !v)}
              className="font-medium text-white hover:text-cyan-300 whitespace-nowrap"
            >
              Con trỏ AI ({isLiveRunning ? 'Đang chạy thật' : isReplaying ? 'Xem thử lộ trình' : 'Chờ lệnh'})
            </button>
            <div className="ml-1 flex items-center gap-1.5">
              {!isLiveRunning && (
                <button
                  type="button"
                  onClick={() => setReplayIndex(isReplaying ? null : 0)}
                  className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                  title="Xem thử lộ trình di chuyển của 6 con trỏ AI"
                >
                  {isReplaying ? <Square className="h-2.5 w-2.5" /> : <Play className="h-2.5 w-2.5" />}
                  <span>{isReplaying ? 'Dừng' : 'Xem thử'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setReplayIndex(null);
                  onToggle();
                }}
                className="rounded-md p-0.5 text-slate-400 hover:text-white"
                aria-label="Tắt lớp con trỏ AI"
                title="Tắt con trỏ AI"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {dockExpanded && (
            <div className="border-t border-slate-800 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
                {CURSOR_AGENTS.map((agent, idx) => {
                  const info = getStepInfo(agent, idx);
                  const isActive = agent.id === activeDepartmentId;
                  const isDone = info.status === 'completed';
                  return (
                    <div
                      key={agent.id}
                      ref={(el) => {
                        stripRefs.current[agent.id] = el;
                      }}
                      className={`flex items-center gap-1.5 whitespace-nowrap transition-opacity ${
                        isActive ? 'text-white font-semibold' : isDone ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      <span
                        className="inline-block h-2 w-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: isDone ? '#34d399' : isActive ? agent.color : 'rgba(100,116,139,0.5)',
                        }}
                      />
                      <span>{agent.label}</span>
                      {info.time && (
                        <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                          {info.time}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                {isReplaying
                  ? 'Đang phát minh họa đường đi các bước. Khi chạy thật, con trỏ sẽ bám trực tiếp trạng thái từ server.'
                  : 'Con trỏ tự di chuyển theo tiến trình thực tế khi chạy 1 video (>= 2 phút, lấy từ Douyin Android Feed).'}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
