import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Download,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Send,
  ShieldCheck,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { ensureMediaTicket, nexusApi, withMediaTicket } from '../lib/api';
import type {
  AssistantSupervisorState,
  NavPageId,
  VoiceAssistantMessage,
} from '../types/nexus';

interface VoiceAssistantDockProps {
  activeProjectId: string | null;
  supervisor?: AssistantSupervisorState;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
  onNotify: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

interface SpeechRecognitionResultAlternative {
  transcript: string;
}

interface SpeechRecognitionResultItem extends ArrayLike<SpeechRecognitionResultAlternative> {
  isFinal?: boolean;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous?: boolean;
  maxAlternatives: number;
  onresult: ((event: { resultIndex?: number; results: ArrayLike<SpeechRecognitionResultItem> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionInstance;
  webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
};

const QUICK_COMMANDS = [
  'Tự khắc phục lỗi hệ thống',
  'Tìm 5 video Douyin phim ngắn',
  'Biên tập video Douyin mới nhất',
  'Tiến độ hiện tại thế nào?',
  'Làm lại giọng tự nhiên hơn',
  'Video thành phẩm lưu ở đâu?',
];

export function VoiceAssistantDock({
  activeProjectId,
  supervisor,
  onRefresh,
  onNavigate,
  onNotify,
}: VoiceAssistantDockProps) {
  const [open, setOpen] = useState(true);
  const [alwaysListening, setAlwaysListening] = useState(true);
  const [inputMode, setInputMode] = useState<'voice' | 'text'>('voice');
  const [speakReply, setSpeakReply] = useState(true);
  const [textInput, setTextInput] = useState('');
  const [sending, setSending] = useState(false);
  const [selfHealing, setSelfHealing] = useState(false);
  const [listening, setListening] = useState(false);
  const [micStatus, setMicStatus] = useState<string | null>(
    'Đang bật chế độ nghe lệnh trực tiếp — hãy nói yêu cầu của bạn bất cứ lúc nào.',
  );
  const [unreadBgCount, setUnreadBgCount] = useState(0);
  const [messages, setMessages] = useState<VoiceAssistantMessage[]>([
    {
      id: 'welcome_copilot',
      role: 'assistant',
      text: 'Xin chào! Tôi là Trợ lý Điều phối Giọng nói BQI.P11 luôn hoạt động 24/7. Bạn không cần nhấn mở hay nút Gửi — chỉ cần nói thẳng yêu cầu bằng tiếng Việt, tôi sẽ nghe và thực thi ngay lập tức.',
      createdAt: new Date().toISOString(),
    },
  ]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const seenSupEventIdsRef = useRef<Set<string>>(new Set());

  const alwaysListeningRef = useRef(alwaysListening);
  alwaysListeningRef.current = alwaysListening;

  const inputModeRef = useRef(inputMode);
  inputModeRef.current = inputMode;

  const sendingRef = useRef(sending);
  sendingRef.current = sending;

  const audioPlayingRef = useRef(false);
  const lastAudioUrlRef = useRef<string | null>(null);
  const audioRetriedRef = useRef(false);
  const restartTimerRef = useRef<number | null>(null);
  const submitCommandRef = useRef<(rawText: string) => Promise<void>>(async () => {});

  useEffect(() => {
    if (open) {
      setUnreadBgCount(0);
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }
  }, [messages, open]);

  // Continuously ingest background supervisor events
  useEffect(() => {
    if (!supervisor?.events?.length) return;
    const fresh: VoiceAssistantMessage[] = [];
    for (const ev of [...supervisor.events].reverse()) {
      if (ev.id.startsWith('sup_boot_') || seenSupEventIdsRef.current.has(ev.id)) continue;
      seenSupEventIdsRef.current.add(ev.id);
      if (ev.type === 'auto_heal' || ev.type === 'douyin_sync' || ev.type === 'youtube_diag') {
        fresh.push({
          id: `bg_${ev.id}`,
          role: 'assistant',
          text: `[Giám sát Nền · ${ev.type === 'auto_heal' ? 'Tự sửa lỗi' : ev.type === 'douyin_sync' ? 'Đồng bộ Douyin' : 'YouTube API'}] ${ev.message}${ev.actionTaken ? ` (${ev.actionTaken})` : ''}`,
          createdAt: ev.timestamp,
        });
      }
    }
    if (fresh.length > 0) {
      setMessages((prev) => [...prev, ...fresh].slice(-40));
      if (!open) {
        setUnreadBgCount((c) => c + fresh.length);
      }
    }
  }, [supervisor?.events, open]);

  const stopRecognitionLoop = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }
    setListening(false);
  }, []);

  const startContinuousRecognition = useCallback(() => {
    if (!alwaysListeningRef.current || inputModeRef.current !== 'voice') return;
    if (audioPlayingRef.current || sendingRef.current) return;
    if (recognitionRef.current) return;

    const w = window as SpeechWindow;
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setMicStatus('Trình duyệt chưa hỗ trợ Web Speech liên tục — bấm nút Micro hoặc gõ văn bản.');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'vi-VN';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;
      setListening(true);
      setMicStatus('Đang nghe liên tục (vi-VN) — hãy nói thẳng lệnh bất kỳ...');

      let lastTranscript = '';
      let dispatched = false;

      rec.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i];
          const text = item?.[0]?.transcript || '';
          if (item.isFinal) {
            finalText += ` ${text}`;
          } else {
            interim += ` ${text}`;
          }
        }
        const combined = (finalText || interim).trim();
        if (combined) {
          lastTranscript = combined;
          setMicStatus(`Đang nghe: "${combined}"`);
        }
        if (finalText.trim() && !dispatched) {
          dispatched = true;
          try {
            rec.stop();
          } catch {
            // ignore
          }
          void submitCommandRef.current(finalText.trim());
        }
      };

      rec.onerror = (ev) => {
        recognitionRef.current = null;
        setListening(false);
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setMicStatus(
            'Trình duyệt đang chờ chạm 1 lần vào trang hoặc cấp quyền Micro để bật nghe tự động.',
          );
          return;
        }
        if (ev.error === 'no-speech' || ev.error === 'aborted' || ev.error === 'audio-capture') {
          // Benign timeout; onend will schedule clean restart
          return;
        }
      };

      rec.onend = () => {
        recognitionRef.current = null;
        setListening(false);
        if (!dispatched && lastTranscript.trim().length >= 3 && !sendingRef.current) {
          dispatched = true;
          void submitCommandRef.current(lastTranscript.trim());
        }
        if (
          alwaysListeningRef.current &&
          inputModeRef.current === 'voice' &&
          !audioPlayingRef.current
        ) {
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            startContinuousRecognition();
          }, 350);
        }
      };

      rec.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setMicStatus('Chạm bất kỳ đâu trên màn hình để kích hoạt nghe lệnh liên tục.');
    }
  }, []);

  // Auto-start continuous listening immediately on mount + re-arm on first user gesture if blocked by browser autoplay policy
  useEffect(() => {
    if (alwaysListening && inputMode === 'voice') {
      startContinuousRecognition();
    } else {
      stopRecognitionLoop();
    }

    const onFirstGesture = () => {
      if (alwaysListeningRef.current && inputModeRef.current === 'voice' && !recognitionRef.current) {
        startContinuousRecognition();
      }
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, [alwaysListening, inputMode, startContinuousRecognition, stopRecognitionLoop]);

  useEffect(() => {
    return () => {
      stopRecognitionLoop();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors on unmount
        }
        mediaRecorderRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, [stopRecognitionLoop]);

  const stopAudioPlayback = () => {
    audioPlayingRef.current = false;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  };

  const handleTriggerSelfHeal = async () => {
    if (selfHealing || sending) return;
    setSelfHealing(true);
    try {
      const res = await nexusApi.runAssistantSelfHeal();
      const repairText =
        res.repairs.length > 0
          ? `Đã tự khắc phục ${res.repairs.length} vấn đề: ${res.repairs.join(' ')}`
          : 'Hệ thống đang ổn định, không có tác vụ treo hay lịch quá hạn.';
      const ytText = res.youtubeDiag.ok
        ? `YouTube API sẵn sàng (${res.youtubeDiag.channelTitle}).`
        : `YouTube API (${res.youtubeDiag.code}): ${res.youtubeDiag.nextAction}`;
      setMessages((prev) => [
        ...prev,
        {
          id: `heal_${Date.now()}`,
          role: 'assistant',
          text: `${repairText} ${ytText}`,
          createdAt: new Date().toISOString(),
        },
      ]);
      await onRefresh();
      onNotify(res.repairs.length > 0 ? repairText : 'Đã hoàn tất kiểm tra & tự sửa lỗi.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tự khắc phục lỗi thất bại.';
      onNotify(msg, 'error');
    } finally {
      setSelfHealing(false);
    }
  };

  const submitCommand = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || sendingRef.current) return;

    stopAudioPlayback();
    sendingRef.current = true;
    const userMsg: VoiceAssistantMessage = {
      id: `user_${Date.now()}`,
      role: 'user',
      text: clean,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setTextInput('');
    setSending(true);
    setMicStatus('Đang thực thi lệnh của bạn...');

    try {
      await ensureMediaTicket();
      const res = await nexusApi.sendAssistantCommand({
        message: clean,
        history: nextHistory.slice(-6).map((m) => ({ role: m.role, text: m.text })),
        activeProjectId: activeProjectId || undefined,
        speakReply,
      });

      const assistantMsg: VoiceAssistantMessage = {
        id: `asst_${Date.now()}`,
        role: 'assistant',
        text: res.replyText,
        createdAt: new Date().toISOString(),
        audioUrl: res.audioUrl,
        actionResult: res.actionResult,
      };
      setMessages((prev) => [...prev, assistantMsg]);

      if (res.audioUrl && speakReply && audioRef.current) {
        audioPlayingRef.current = true;
        lastAudioUrlRef.current = res.audioUrl;
        audioRetriedRef.current = false;
        stopRecognitionLoop();
        audioRef.current.src = withMediaTicket(res.audioUrl) || res.audioUrl;
        void audioRef.current.play().catch(() => {
          audioPlayingRef.current = false;
          setMicStatus('Trình duyệt chặn tự phát — nhấn "Nghe lại phản hồi" để nghe giọng nói.');
          if (alwaysListeningRef.current && inputModeRef.current === 'voice') {
            startContinuousRecognition();
          }
        });
      }

      await onRefresh();
      if (res.actionResult.navigateTo) {
        onNavigate(res.actionResult.navigateTo);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Lỗi xử lý lệnh Trợ lý AI.';
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: errMsg,
          createdAt: new Date().toISOString(),
        },
      ]);
      onNotify(errMsg, 'error');
    } finally {
      sendingRef.current = false;
      setSending(false);
      if (!audioPlayingRef.current && alwaysListeningRef.current && inputModeRef.current === 'voice') {
        startContinuousRecognition();
      }
    }
  };
  submitCommandRef.current = submitCommand;

  const startMediaRecorderFallback = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicStatus('Trình duyệt không hỗ trợ ghi âm micro. Hãy chuyển sang nhập văn bản.');
      setInputMode('text');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mediaRecorderRef.current = recorder;
      setListening(true);
      setMicStatus('Đang ghi âm qua bộ nhận dạng Gemini... Nhấn Micro lần nữa để gửi.');

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) {
          streamRef.current = null;
        }
        setListening(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 400) {
          setMicStatus('Đoạn ghi âm quá ngắn, vui lòng thử lại.');
          return;
        }
        setMicStatus('Đang nhận dạng giọng nói...');
        try {
          const { transcript } = await nexusApi.transcribeAssistantAudio(blob);
          setMicStatus(null);
          if (transcript.trim()) {
            await submitCommand(transcript);
          } else {
            setMicStatus('Không nhận dạng được lời nói, vui lòng nói rõ hơn hoặc gõ văn bản.');
          }
        } catch (err) {
          setMicStatus(err instanceof Error ? err.message : 'Lỗi chuyển giọng nói thành văn bản.');
        }
      };
      recorder.start();
    } catch (err) {
      setListening(false);
      setMicStatus(
        err instanceof Error
          ? `Không truy cập được micro (${err.message}). Chuyển sang chế độ gõ chữ hoặc cấp quyền Micro.`
          : 'Không truy cập được micro.',
      );
      setInputMode('text');
    }
  };

  const handleToggleMic = () => {
    if (listening || alwaysListening) {
      setAlwaysListening(false);
      stopRecognitionLoop();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
        mediaRecorderRef.current = null;
      }
      setMicStatus('Đã tạm dừng nghe liên tục. Nhấn để bật nghe lại.');
      return;
    }

    stopAudioPlayback();
    setAlwaysListening(true);
    const w = window as SpeechWindow;
    if (w.SpeechRecognition || w.webkitSpeechRecognition) {
      startContinuousRecognition();
    } else {
      void startMediaRecorderFallback();
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-40">
      <audio
        ref={audioRef}
        className="hidden"
        onEnded={() => {
          audioPlayingRef.current = false;
          if (alwaysListeningRef.current && inputModeRef.current === 'voice') {
            startContinuousRecognition();
          }
        }}
        onError={() => {
          const urlToRetry = lastAudioUrlRef.current;
          if (urlToRetry && !audioRetriedRef.current && audioRef.current) {
            audioRetriedRef.current = true;
            void ensureMediaTicket(true)
              .then(() => {
                if (!audioRef.current) return;
                audioRef.current.src = withMediaTicket(urlToRetry) || urlToRetry;
                return audioRef.current.play();
              })
              .catch(() => {
                audioPlayingRef.current = false;
                setMicStatus('Không phát được âm thanh phản hồi — hãy nhấn "Nghe lại phản hồi".');
                if (alwaysListeningRef.current && inputModeRef.current === 'voice') {
                  startContinuousRecognition();
                }
              });
            return;
          }
          audioPlayingRef.current = false;
          if (alwaysListeningRef.current && inputModeRef.current === 'voice') {
            startContinuousRecognition();
          }
        }}
      />

      {!open ? (
        <button
          type="button"
          onClick={() => {
            setUnreadBgCount(0);
            setOpen(true);
          }}
          className="flex items-center gap-2.5 rounded-full border border-cyan-400/50 bg-[#071122] px-4 py-2.5 text-xs font-semibold text-cyan-200 shadow-2xl shadow-cyan-950/60 hover:border-cyan-300 hover:bg-[#0a1830] transition"
        >
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
          </span>
          <Mic className="h-4 w-4 text-cyan-400" />
          <span>Trợ lý Nền 24/7 {listening ? '· Đang nghe' : ''}</span>
          {(supervisor?.autoHealedTotal || 0) > 0 && (
            <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 tabular-nums">
              {supervisor?.autoHealedTotal} đã sửa
            </span>
          )}
          {unreadBgCount > 0 && (
            <span className="rounded-full bg-cyan-500 px-1.5 py-0.5 font-mono text-[10px] text-slate-950 tabular-nums">
              {unreadBgCount}
            </span>
          )}
        </button>
      ) : (
        <div className="flex h-[560px] w-[405px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-cyan-500/40 bg-[#060b16] shadow-2xl">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#0a1224] px-4 py-3">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="h-4 w-4 shrink-0 text-cyan-400" />
              <div className="min-w-0">
                <div className="flex items-center gap-2 truncate font-display text-xs font-bold text-white">
                  <span>Trợ lý Điều phối BQI.P11</span>
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                    <Activity className="h-2.5 w-2.5" />
                    LUÔN BẬT 24/7
                  </span>
                </div>
                <div className="font-mono text-[10px] text-cyan-300">
                  {listening
                    ? 'Đang nghe rảnh tay · Tự động thực thi'
                    : 'Giám sát & Tự khắc phục lỗi 24/7'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleTriggerSelfHeal()}
                disabled={selfHealing || sending}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                title="Chạy tự kiểm tra & khắc phục lỗi ngay"
              >
                {selfHealing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wrench className="h-3 w-3" />}
                <span>Tự sửa lỗi</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (speakReply) stopAudioPlayback();
                  setSpeakReply((v) => !v);
                }}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-white/5 hover:text-white"
                title={speakReply ? 'Tắt phản hồi giọng nói' : 'Bật phản hồi giọng nói'}
              >
                {speakReply ? <Volume2 className="h-4 w-4 text-emerald-400" /> : <VolumeX className="h-4 w-4 text-slate-500" />}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                aria-label="Thu gọn trợ lý"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Background Supervisor Watch Banner */}
          <div className="border-b border-white/10 bg-emerald-950/20 px-3 py-2 text-[10px] space-y-1">
            <div className="flex items-center justify-between gap-2 text-emerald-300 font-mono">
              <span className="inline-flex items-center gap-1 truncate">
                <ShieldCheck className="h-3 w-3 shrink-0" />
                <span className="truncate">{supervisor?.currentWatchSummary || 'Đang giám sát hệ thống nền 24/7...'}</span>
              </span>
              <span className="shrink-0 text-slate-400 tabular-nums">
                Chu kỳ #{supervisor?.cycleCount ?? 0}
              </span>
            </div>
            {supervisor?.lastYouTubeStatus && !supervisor.lastYouTubeStatus.ok && (
              <div className="flex items-center justify-between gap-2 text-amber-300 font-mono">
                <span className="truncate">
                  YouTube: {supervisor.lastYouTubeStatus.code}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('youtube-publishing')}
                  className="shrink-0 underline hover:text-white"
                >
                  Mở sửa API
                </button>
              </div>
            )}
          </div>

          {/* Mode Switcher & Quick Chips */}
          <div className="border-b border-white/10 bg-black/30 px-3 py-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex rounded-lg border border-white/10 bg-black/40 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('voice');
                    setAlwaysListening(true);
                  }}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                    inputMode === 'voice' ? 'bg-cyan-500 text-slate-950' : 'text-slate-300'
                  }`}
                >
                  <Mic className="h-3 w-3" />
                  Nghe trực tiếp
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('text');
                    setAlwaysListening(false);
                  }}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                    inputMode === 'text' ? 'bg-cyan-500 text-slate-950' : 'text-slate-300'
                  }`}
                >
                  <MessageSquare className="h-3 w-3" />
                  Văn bản
                </button>
              </div>
              <span className="font-mono text-[10px] text-emerald-300">
                {selfHealing
                  ? 'Đang tự sửa...'
                  : sending
                    ? 'Đang thực thi...'
                    : listening
                      ? 'Micro ĐANG NGHE'
                      : 'Giám sát nền BẬT'}
              </span>
            </div>

            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              {QUICK_COMMANDS.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  disabled={sending || selfHealing}
                  onClick={() => void submitCommand(cmd)}
                  className="shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/40 hover:text-white disabled:opacity-50"
                >
                  {cmd}
                </button>
              ))}
            </div>
          </div>

          {/* Conversation History */}
          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-2 leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-cyan-500/20 border border-cyan-400/40 text-cyan-50'
                      : 'bg-slate-900/90 border border-white/10 text-slate-200'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>

                  {msg.audioUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        if (audioRef.current && msg.audioUrl) {
                          const targetUrl = msg.audioUrl;
                          audioPlayingRef.current = true;
                          lastAudioUrlRef.current = targetUrl;
                          audioRetriedRef.current = false;
                          stopRecognitionLoop();
                          void ensureMediaTicket().then(() => {
                            if (!audioRef.current) return;
                            audioRef.current.src = withMediaTicket(targetUrl) || targetUrl;
                            void audioRef.current.play().catch(() => {
                              audioPlayingRef.current = false;
                              setMicStatus('Không phát được giọng nói phản hồi. Hãy thử nhấn lại.');
                            });
                          });
                        }
                      }}
                      className="mt-1.5 inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300 hover:underline"
                    >
                      <Volume2 className="h-3 w-3" />
                      Nghe lại phản hồi
                    </button>
                  )}

                  {msg.actionResult?.downloadUrls && msg.actionResult.downloadUrls.length > 0 && (
                    <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
                      {msg.actionResult.downloadUrls.map((dl) => (
                        <a
                          key={dl.relativePath}
                          href={withMediaTicket(dl.url)}
                          download={dl.fileName}
                          className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-2.5 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-900/40"
                        >
                          <span className="truncate">{dl.label}</span>
                          <Download className="h-3.5 w-3.5 shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {sending && (
              <div className="flex items-center gap-2 text-xs text-cyan-300 font-mono">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Trợ lý AI đang thực thi lệnh...
              </div>
            )}
          </div>

          {micStatus && (
            <div className="border-t border-white/10 bg-cyan-950/30 px-3 py-1.5 font-mono text-[11px] text-cyan-200">
              {micStatus}
            </div>
          )}

          {/* Input Footer */}
          <div className="border-t border-white/10 bg-[#080f1e] p-3">
            {inputMode === 'voice' ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleMic}
                  disabled={sending}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold transition ${
                    listening || alwaysListening
                      ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                      : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
                  } disabled:opacity-50`}
                >
                  {listening || alwaysListening ? <Mic className="h-4 w-4 animate-pulse" /> : <MicOff className="h-4 w-4" />}
                  <span>
                    {listening
                      ? 'Đang nghe liên tục (Nhấn để tạm dừng)'
                      : alwaysListening
                        ? 'Tự động nghe BẬT (Nhấn để tạm dừng)'
                        : 'Bật nghe liên tục'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAlwaysListening(false);
                    setInputMode('text');
                  }}
                  className="rounded-xl border border-white/15 px-3 py-2.5 text-xs text-slate-300 hover:text-white"
                >
                  Gõ
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitCommand(textInput);
                }}
                className="flex items-center gap-2"
              >
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('voice');
                    setAlwaysListening(true);
                  }}
                  disabled={sending}
                  className="rounded-xl border border-cyan-500/40 bg-cyan-500/15 p-2.5 text-cyan-300 hover:bg-cyan-500/25"
                  title="Quay lại chế độ nghe liên tục"
                >
                  <Mic className="h-4 w-4" />
                </button>
                <input
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder="Nhập lệnh cho BQI.P11..."
                  className="flex-1 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !textInput.trim()}
                  className="rounded-xl bg-cyan-500 p-2.5 text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                  aria-label="Gửi lệnh"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
