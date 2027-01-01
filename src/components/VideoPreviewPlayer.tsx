import { type ChangeEvent, type SyntheticEvent, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ensureMediaTicket, withMediaTicket } from '../lib/api';

interface VideoPreviewPlayerProps {
  src: string;
  poster?: string;
  downloadUrl?: string;
  fileName?: string;
  className?: string;
  autoPlay?: boolean;
  cacheKey?: string;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function deriveDownloadUrl(src: string, explicit?: string): string {
  if (explicit) return explicit;
  if (!src) return '';
  const clean = src.split('?')[0];
  const outputMatch = clean.match(/^\/api\/media\/output\/([^/]+)$/);
  if (outputMatch) return `/api/download/output/${outputMatch[1]}`;
  const rendersMatch = clean.match(/^\/api\/media\/renders\/([^/]+)$/);
  if (rendersMatch) return `/api/download/renders/${rendersMatch[1]}`;
  const bqiMatch = clean.match(/^\/api\/media\/bqi\/(.+)$/);
  if (bqiMatch) return `/api/download/bqi/${bqiMatch[1]}`;
  return src;
}

export function VideoPreviewPlayer({
  src,
  poster,
  downloadUrl,
  fileName,
  className = 'w-full aspect-video rounded-xl bg-black border border-white/10',
  autoPlay = false,
  cacheKey,
}: VideoPreviewPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [ticketState, setTicketState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [ticketVersion, setTicketVersion] = useState(0);
  const [retried, setRetried] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  useEffect(() => {
    let active = true;
    setPlayError(null);
    setRetried(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setTicketState('loading');
    void ensureMediaTicket().then((tok) => {
      if (!active) return;
      if (tok) {
        setTicketVersion((v) => v + 1);
        setTicketState('ready');
      } else {
        setTicketState('error');
        setPlayError('Chưa lấy được mã phát video (vui lòng đăng nhập lại hoặc tải lại trang).');
      }
    });
    return () => {
      active = false;
    };
  }, [src, cacheKey]);

  const resolvedSrc = withMediaTicket(src);
  const resolvedPoster = withMediaTicket(poster);
  const rawDownload = deriveDownloadUrl(src, downloadUrl);
  const resolvedDownload = withMediaTicket(rawDownload);
  const bustedSrc =
    resolvedSrc && cacheKey
      ? `${resolvedSrc}${resolvedSrc.includes('?') ? '&' : '?'}v=${encodeURIComponent(cacheKey)}`
      : resolvedSrc;

  const handleTogglePlay = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (v.paused || v.ended) {
        await v.play();
      } else {
        v.pause();
      }
    } catch {
      setPlayError('Trình duyệt chặn phát tự động. Hãy bấm nút Play trên khung video.');
    }
  };

  const handleSeek = (e: ChangeEvent<HTMLInputElement>) => {
    const v = videoRef.current;
    const next = Number(e.target.value);
    if (!v || !Number.isFinite(next)) return;
    v.currentTime = next;
    setCurrentTime(next);
  };

  const handleVolumeChange = (e: ChangeEvent<HTMLInputElement>) => {
    const v = videoRef.current;
    const next = Number(e.target.value);
    if (!Number.isFinite(next)) return;
    setVolume(next);
    setIsMuted(next === 0);
    if (v) {
      v.volume = next;
      v.muted = next === 0;
    }
  };

  const handleToggleMute = () => {
    const v = videoRef.current;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (v) {
      v.muted = nextMuted;
      if (!nextMuted && v.volume === 0) {
        v.volume = 0.8;
        setVolume(0.8);
      }
    }
  };

  const handleFullscreen = async () => {
    const el = containerRef.current || videoRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (videoRef.current && 'webkitEnterFullscreen' in videoRef.current) {
        (videoRef.current as HTMLVideoElement & { webkitEnterFullscreen: () => void }).webkitEnterFullscreen();
      }
    } catch {
      // ignore fullscreen permission error inside restricted iframe
    }
  };

  const handleVideoError = (e: SyntheticEvent<HTMLVideoElement>) => {
    const mediaErr = e.currentTarget.error;
    const code = mediaErr?.code ?? 0;

    if (!retried && code !== 3) {
      setRetried(true);
      setPlayError(null);
      void ensureMediaTicket(true).then((tok) => {
        if (tok) {
          setTicketVersion((v) => v + 1);
          setTicketState('ready');
        } else {
          setPlayError('Không thể phát video. Phiên xác thực có thể đã hết hạn.');
        }
      });
      return;
    }

    if (code === 2) {
      setPlayError('Lỗi kết nối mạng khi tải luồng MP4. Hãy bấm "Thử phát lại" hoặc "Tải MP4 về máy".');
    } else if (code === 3) {
      setPlayError('Lỗi giải mã khung hình video (tệp có thể bị lỗi hoặc chuẩn mã hóa không tương thích trình duyệt).');
    } else if (code === 4) {
      setPlayError(
        'Trình duyệt không hỗ trợ định dạng/codec video này hoặc tệp không tồn tại trên máy chủ. Hãy bấm "Thử phát lại" hoặc "Tải MP4 về máy".',
      );
    } else {
      setPlayError('Trình duyệt không phát được luồng MP4 này. Hãy bấm "Thử phát lại" hoặc "Tải MP4 về máy".');
    }
  };

  const handleManualRetry = () => {
    setPlayError(null);
    setRetried(false);
    setTicketState('loading');
    void ensureMediaTicket(true).then((tok) => {
      if (tok) {
        setTicketVersion((v) => v + 1);
        setTicketState('ready');
      } else {
        setTicketState('error');
        setPlayError('Không lấy được quyền truy cập video. Vui lòng thử tải lại trang.');
      }
    });
  };

  return (
    <div ref={containerRef} className="space-y-2">
      {ticketState === 'loading' ? (
        <div className={`${className} flex items-center justify-center gap-2 text-xs font-mono text-slate-400`}>
          <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
          <span>Đang chuẩn bị trình phát video...</span>
        </div>
      ) : playError ? (
        <div className={`${className} flex flex-col items-center justify-center gap-3 p-4 text-center`}>
          <AlertTriangle className="w-6 h-6 text-amber-400" />
          <p className="text-xs text-slate-300 max-w-sm">{playError}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleManualRetry}
              className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Thử phát lại</span>
            </button>
            {resolvedDownload && (
              <a
                href={resolvedDownload}
                download={fileName || true}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải MP4 về máy</span>
              </a>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <video
            ref={videoRef}
            key={`${bustedSrc || src}_${ticketVersion}`}
            playsInline
            preload="metadata"
            autoPlay={autoPlay}
            poster={resolvedPoster}
            src={bustedSrc}
            onClick={() => void handleTogglePlay()}
            onDoubleClick={() => void handleFullscreen()}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) ? d : 0);
              setVolume(e.currentTarget.volume);
              setIsMuted(e.currentTarget.muted);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onVolumeChange={(e) => {
              setVolume(e.currentTarget.volume);
              setIsMuted(e.currentTarget.muted);
            }}
            onError={handleVideoError}
            className={`${className} cursor-pointer`}
          />

          {/* Explicit interactive transport bar: Play/Pause, Seek, Volume, Fullscreen */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-slate-950/90 border border-white/10 text-[11px] text-slate-200">
            <button
              type="button"
              onClick={handleTogglePlay}
              className="px-2 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 inline-flex items-center gap-1 shrink-0"
              title={isPlaying ? 'Tạm dừng' : 'Phát video'}
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isPlaying ? 'Tạm dừng' : 'Phát'}</span>
            </button>

            <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
              {formatClock(currentTime)} / {formatClock(duration)}
            </span>

            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.1}
              value={Math.min(currentTime, duration > 0 ? duration : 1)}
              onChange={handleSeek}
              aria-label="Tua video"
              className="flex-1 min-w-[80px] accent-cyan-400 cursor-pointer h-1.5"
            />

            <button
              type="button"
              onClick={handleToggleMute}
              className="p-1 rounded hover:bg-white/10 text-slate-300 shrink-0"
              title={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-3.5 h-3.5 text-rose-300" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              onChange={handleVolumeChange}
              aria-label="Âm lượng"
              className="w-16 accent-emerald-400 cursor-pointer h-1.5 shrink-0"
            />

            <button
              type="button"
              onClick={handleFullscreen}
              className="p-1 rounded hover:bg-white/10 text-slate-300 shrink-0"
              title="Toàn màn hình"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {ticketState === 'ready' && resolvedSrc && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <button
            type="button"
            onClick={handleManualRetry}
            className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300 transition-colors"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Tải lại trình phát</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={bustedSrc}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 inline-flex items-center gap-1"
            >
              <ExternalLink className="w-3 h-3" />
              <span>Mở tab mới</span>
            </a>
            {resolvedDownload && (
              <a
                href={resolvedDownload}
                download={fileName || true}
                className="px-2.5 py-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20 inline-flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                <span>Tải MP4</span>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
