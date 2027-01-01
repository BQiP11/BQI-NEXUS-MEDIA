import { execFile } from 'child_process';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { AUDIO_DIR, nexusStorage } from './storage.ts';
import { canConsumeFreeServiceQuota } from './resourceManager.ts';
import {
  type ContentVerificationReport,
  type DialogueCue,
  type SceneEditingPlan,
  type TranslationAuditResult,
  VOICE_PROFILES,
  type VoiceProfileId,
} from '../src/types/nexus.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: readonly string[],
  opts?: { timeout?: number; maxBuffer?: number },
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 180_000,
    ...(opts || {}),
  });

let cachedAi: GoogleGenAI | null = null;
let cachedAiKey: string | undefined;
let cachedAudioAi: GoogleGenAI | null = null;
let cachedAudioAiKey: string | undefined;

function ensureApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error('Chưa cấu hình khóa bí mật GEMINI_API_KEY trên máy chủ. Vui lòng thiết lập biến môi trường GEMINI_API_KEY trong phần Secrets.');
  }
  return key;
}

function getAi(): GoogleGenAI {
  const key = ensureApiKey();
  if (!cachedAi || cachedAiKey !== key) {
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedAiKey = key;
  }
  return cachedAi;
}

function getAudioAi(): GoogleGenAI {
  const key = ensureApiKey();
  if (!cachedAudioAi || cachedAudioAiKey !== key) {
    cachedAudioAi = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedAudioAiKey = key;
  }
  return cachedAudioAi;
}

function ensureFreeQuota(kind: 'gemini' | 'tts', amount = 1): void {
  const check = canConsumeFreeServiceQuota(kind, amount);
  if (!check.allowed) {
    throw new Error(check.reason || 'Free-tier quota reached.');
  }
}

function makeCacheKey(kind: string, payload: unknown): string {
  return crypto.createHash('sha256').update(`${kind}:${JSON.stringify(payload)}`).digest('hex');
}

function getCachedAnalysis<T>(kind: string, keyObj: unknown): T | null {
  const state = nexusStorage.getState();
  const hash = makeCacheKey(kind, keyObj);
  const hit = state.analysisCache?.[hash];
  if (!hit) return null;
  // Cache valid for 72 hours
  if (Date.now() - Date.parse(hit.createdAt) > 72 * 3600_000) {
    delete state.analysisCache[hash];
    nexusStorage.save();
    return null;
  }
  state.quota.cacheHitsToday = (state.quota.cacheHitsToday || 0) + 1;
  nexusStorage.save();
  return hit.payload as T;
}

function setCachedAnalysis(kind: string, keyObj: unknown, payload: unknown): void {
  const state = nexusStorage.getState();
  const hash = makeCacheKey(kind, keyObj);
  state.analysisCache[hash] = {
    hash,
    kind,
    payload,
    createdAt: new Date().toISOString(),
  };
  const keys = Object.keys(state.analysisCache);
  if (keys.length > 250) {
    delete state.analysisCache[keys[0]];
  }
  nexusStorage.save();
}

function recordGeminiUsage(costUsd: number, ttsChars = 0): void {
  const state = nexusStorage.getState();
  state.quota.geminiCallsToday += 1;
  state.quota.ttsCharactersToday += ttsChars;
  // Zero-Cost Free Services First policy keeps spend at $0 while within free-tier limits
  const effectiveCost = state.settings.costPolicy === 'free_services_first' ? 0 : costUsd;
  state.quota.estimatedMonthlySpendUsd = Number(
    (state.quota.estimatedMonthlySpendUsd + effectiveCost).toFixed(4),
  );
  nexusStorage.save();
}

const TEXT_MODEL_CANDIDATES = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite-preview',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
] as const;

const modelCooldownUntil = new Map<string, number>();

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms (${label})`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isFailoverEligibleError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('api_key_invalid') || msg.includes('permission_denied') || msg.includes('401') || msg.includes('403')) {
    return false;
  }
  return (
    msg.includes('timeout') ||
    msg.includes('503') ||
    msg.includes('service_unavailable') ||
    msg.includes('high demand') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('not_found') ||
    msg.includes('404') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    err instanceof SyntaxError
  );
}

function extractJsonText(raw?: string): string {
  const trimmed = (raw || '{}').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

async function runJsonInteractionWithFailover<T>(
  input: string,
  timeoutMs = 25_000,
  options?: { thinkingLevel?: 'low' | 'medium'; systemInstruction?: string },
): Promise<T> {
  const client = getAi();
  const now = Date.now();
  const ready = TEXT_MODEL_CANDIDATES.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const candidates = ready.length > 0 ? ready : [...TEXT_MODEL_CANDIDATES];

  const errors: string[] = [];
  for (const model of candidates) {
    const perModelTimeout = model === 'gemini-4-hydrogen' ? Math.min(timeoutMs, 28_000) : timeoutMs;
    try {
      const interaction = await runWithTimeout(
        client.interactions.create({
          model,
          ...(options?.systemInstruction ? { system_instruction: options.systemInstruction } : {}),
          input,
          store: false,
          generation_config: {
            thinking_level: options?.thinkingLevel || 'low',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          },
        }),
        perModelTimeout,
        `Gemini ${model}`,
      );
      const parsed = JSON.parse(extractJsonText(interaction.output_text)) as T;
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${model}: ${msg}`);
      if (!isFailoverEligibleError(err)) {
        throw err;
      }
      modelCooldownUntil.set(model, Date.now() + 5 * 60_000);
    }
  }
  throw new Error(`Tất cả mô hình Gemini văn bản đều tạm thời thất bại (${errors.join(' | ')})`);
}

async function runMultimodalJsonWithFailover<T>(
  parts: Array<{ type: 'video' | 'audio'; data: string; mime_type: string }>,
  promptText: string,
  timeoutMs = 38_000,
  options?: { thinkingLevel?: 'low' | 'medium'; systemInstruction?: string },
): Promise<T> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);
  const client = getAi();
  const now = Date.now();
  const ready = TEXT_MODEL_CANDIDATES.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const candidates = ready.length > 0 ? ready : [...TEXT_MODEL_CANDIDATES];

  const errors: string[] = [];
  for (const model of candidates) {
    const perModelTimeout = model === 'gemini-4-hydrogen' ? Math.min(timeoutMs, 32_000) : timeoutMs;
    try {
      const interaction = await runWithTimeout(
        client.interactions.create({
          model,
          ...(options?.systemInstruction ? { system_instruction: options.systemInstruction } : {}),
          input: [
            ...parts,
            {
              type: 'text',
              text: promptText,
            },
          ],
          store: false,
          generation_config: {
            thinking_level: options?.thinkingLevel || 'medium',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          },
        }),
        perModelTimeout,
        `Gemini Multimodal Audit (${model})`,
      );
      recordGeminiUsage(0.003);
      return JSON.parse(extractJsonText(interaction.output_text)) as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${model}: ${msg}`);
      if (!isFailoverEligibleError(err)) {
        throw err;
      }
      modelCooldownUntil.set(model, Date.now() + 3 * 60_000);
    }
  }
  throw new Error(`Tất cả mô hình Gemini kiểm định âm thanh đều tạm thời thất bại (${errors.join(' | ')})`);
}

export interface ContentFilterEvaluation {
  approved: boolean;
  reason: string;
  category: string;
  vnYouthScore: number;
  competitionScore: number;
  localizationScore: number;
  storytellingPotential: number;
  contentQuality: number;
  productionComplexity: number;
}

export async function evaluateDouyinContentWithGemini(input: {
  title: string;
  creator: string;
  category: string;
  description?: string;
  transcriptHint?: string;
  existingTitles: string[];
}): Promise<ContentFilterEvaluation> {
  const cacheInput = {
    title: input.title,
    creator: input.creator,
    transcriptHint: input.transcriptHint || '',
  };
  const cached = getCachedAnalysis<ContentFilterEvaluation>('douyin_eval_v12', cacheInput);
  if (cached) {
    return cached;
  }

  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const prompt = `Bạn là Trưởng phòng Nghiên cứu & Kiểm duyệt Nội dung (Research & Compliance Intelligence) của BQI NEXUS MEDIA.
Hãy đánh giá video nguồn Trung Quốc dưới đây cho đối tượng GIỚI TRẺ VIỆT NAM trên YouTube.

Tiêu chí CHẤP NHẬN:
- Phim ngắn Trung Quốc, phim tình cảm, phim hài, phim hành động, hoạt hình, kể chuyện, tình huống bất ngờ, giải trí viral, câu chuyện có diễn biến hấp dẫn.

Tiêu chí LOẠI BỎ NGAY LẬP TỨC (approved = false):
- Chính trị, tôn giáo, tranh chấp lãnh thổ/nhạy cảm.
- Quảng cáo, nội dung tài trợ, review sản phẩm, review dịch vụ, bán hàng, gắn giỏ hàng.
- Lừa đảo, vi phạm pháp luật, bạo lực cực đoan, vi phạm nguyên tắc cộng đồng YouTube.
- Trùng lặp nội dung đã sản xuất trong danh sách: ${JSON.stringify(input.existingTitles.slice(0, 30))}

Dữ liệu video:
- Tiêu đề: ${input.title}
- Nhà sáng tạo: ${input.creator}
- Thể loại gắn nhãn: ${input.category}
- Mô tả / Gợi ý nội dung: ${input.description || 'Không có'}
- Gợi ý lời thoại tiếng Trung: ${input.transcriptHint || 'Không có'}

Hãy chấm thêm các chỉ số 0-100:
- vnYouthScore: mức độ phù hợp giới trẻ VN
- competitionScore: mức độ cạnh tranh (càng cao = cạnh tranh càng gắt)
- localizationScore: tiềm năng Việt hóa tự nhiên
- storytellingPotential: chiều sâu kịch bản/cao trào kể chuyện
- contentQuality: chất lượng ý tưởng & tính giải trí
- productionComplexity: độ phức tạp biên tập (càng cao = càng phức tạp)

Trả về DUY NHẤT một JSON object hợp lệ với các trường:
{"approved": boolean, "reason": string, "category": string, "vnYouthScore": number, "competitionScore": number, "localizationScore": number, "storytellingPotential": number, "contentQuality": number, "productionComplexity": number}`;

  const parsed = await runJsonInteractionWithFailover<Partial<ContentFilterEvaluation>>(prompt, 25_000);
  recordGeminiUsage(0.002);
  const result: ContentFilterEvaluation = {
    approved: Boolean(parsed.approved),
    reason: String(parsed.reason || 'Evaluated by Gemini contextual filter'),
    category: String(parsed.category || input.category),
    vnYouthScore: Math.max(0, Math.min(100, Number(parsed.vnYouthScore ?? 50))),
    competitionScore: Math.max(0, Math.min(100, Number(parsed.competitionScore ?? 50))),
    localizationScore: Math.max(0, Math.min(100, Number(parsed.localizationScore ?? 50))),
    storytellingPotential: Math.max(0, Math.min(100, Number(parsed.storytellingPotential ?? 70))),
    contentQuality: Math.max(0, Math.min(100, Number(parsed.contentQuality ?? 70))),
    productionComplexity: Math.max(0, Math.min(100, Number(parsed.productionComplexity ?? 35))),
  };
  setCachedAnalysis('douyin_eval_v12', cacheInput, result);
  return result;
}

export function stripAllSpeakerLabels(text: string): string {
  if (!text) return '';
  const speakerPrefix =
    '(?:người\\s+dẫn\\s+chuyện|người\\s+đàn\\s+ông|người\\s+phụ\\s+nữ|người\\s+nói(?:\\s*\\d+)?|nhân\\s+vật(?:\\s+(?:nam|nữ|[a-zA-Z0-9]+))?|chàng\\s+trai|cô\\s+gái|bạn\\s+nam|bạn\\s+nữ|ông\\s+lão|bà\\s+lão|cậu\\s+bé|cô\\s+bé|giọng\\s+đọc|lời\\s+thoại|thuyết\\s+minh|narrator|speaker(?:\\s*[a-zA-Z0-9]+)?)';
  const inlineLabelRegex = new RegExp(`(?:^|[\\n\\r]|[\\.!?…]\\s+|\\s+)${speakerPrefix}(?:\\s*\\([^)]{0,30}\\))?\\s*:\\s*`, 'gi');
  return text
    .replace(/\[\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*\]/g, ' ')
    .replace(inlineLabelRegex, (match) => {
      const lead = match.trimStart();
      if (/^[.!?…]/.test(match.trim())) {
        return `${match.trim()[0]} `;
      }
      if (match.includes('\n') || match.includes('\r')) return '\n';
      return lead === match ? '' : ' ';
    })
    .replace(/\s+[""«»]\s*/g, ' ')
    .replace(/^[""«»]|[""«»]$/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\r?\n{3,}/g, '\n\n')
    .trim();
}

const INAUDIBLE_MARKER_REGEX =
  /[\[\(]\s*(?:kh[ôo]ng\s+nghe\s+r[õo]|kh[ôo]ng\s+x[áa]c\s+đ[ịi]nh|kh[ôo]ng\s+r[õo]|no[_\s-]?speech|inaudible|unclear|unintelligible|music[_\s-]?only|silence|不清晰|听不清|听不清楚|无法识别|听不懂)\s*[\]\)]/gi;

export function stripInaudibleMarkersForTTS(text: string): string {
  if (!text) return '';
  return text
    .replace(INAUDIBLE_MARKER_REGEX, ' ')
    .replace(/\s*[,;:]\s*(?=[.!?…]|$)/g, '')
    .replace(/(?:^|\s)[.…,;:!?]+(?=\s|$)/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function countInaudibleMarkers(text: string): number {
  if (!text) return 0;
  const matches = text.match(INAUDIBLE_MARKER_REGEX);
  return matches ? matches.length : 0;
}

export function isAllInaudibleOrNoSpeech(text?: string | null): boolean {
  if (isNoSpeechTranscript(text)) return true;
  const stripped = stripInaudibleMarkersForTTS(stripAllSpeakerLabels(text || ''));
  return stripped.replace(/[\s.,;:!?…"'()\[\]\-–—]/g, '').length === 0;
}

function parseTimestampTokenToSec(token: string): number | null {
  const parts = token.trim().split(':').map((p) => Number.parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function cleanExtractedTranscriptLines(raw: string): string {
  const trimmed = (raw || '')
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z]*\s*/gi, '').replace(/```/g, ''))
    .trim();
  if (!trimmed || isNoSpeechTranscript(trimmed)) return '[NO_SPEECH]';

  const preambleRe = /^(?:dưới đây là|sau đây là|bản chép|tôi đã chép|here is the|below is|transcript\s*:|lưu ý\s*:)/i;
  const rawLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !preambleRe.test(l));

  const parsedEntries: Array<{ sortSec: number; origIdx: number; line: string }> = [];
  rawLines.forEach((line, idx) => {
    const tsMatch = line.match(/\[\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
    const sortSec = tsMatch?.[1] ? (parseTimestampTokenToSec(tsMatch[1]) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    parsedEntries.push({ sortSec, origIdx: idx, line });
  });

  const hasTimedLines = parsedEntries.some((e) => Number.isFinite(e.sortSec) && e.sortSec < Number.MAX_SAFE_INTEGER);
  if (hasTimedLines) {
    parsedEntries.sort((a, b) => (a.sortSec === b.sortSec ? a.origIdx - b.origIdx : a.sortSec - b.sortSec));
  }

  const out = parsedEntries.map((e) => e.line).join('\n').trim();
  return !out || isNoSpeechTranscript(out) ? '[NO_SPEECH]' : out;
}

export function isNoSpeechTranscript(text?: string | null): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return true;
  if (/^\[?\s*(no[_\s-]?speech|silence|music[_\s-]?only|instrumental)\s*\]?$/i.test(trimmed)) {
    return true;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/\[\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*\]/g, '')
        .replace(/^(?:nhân vật|người nói|speaker)\s*[^:]*:\s*/i, '')
        .trim(),
    )
    .filter(Boolean);

  if (lines.length === 0) return true;
  return lines.every((line) =>
    /^(?:\[|\()?\s*(no[_\s-]?speech|silence|music[_\s-]?only|instrumental|không có lời thoại(?:\s*\/\s*nhạc nền)?|chưa phát hiện lời thoại|chỉ có nhạc nền)\s*(?:\]|\))?\.?$/i.test(
      line,
    ),
  );
}

export async function transcribeAudioWithGemini(audioFilePath: string, mimeType: string): Promise<string> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);
  const base64Audio = fs.readFileSync(audioFilePath).toString('base64');
  const interaction = await runWithTimeout(
    getAudioAi().interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: base64Audio,
          mime_type: mimeType,
        },
        {
          type: 'text',
          text: [
            'Transcribe strictly word-for-word every spoken word and character dialogue audible in this audio in its original spoken language (Chinese/original).',
            'Include [MM:SS] timestamps and speaker turns when clear (e.g. [00:02] Nhân vật 1 (Nam): ...).',
            'STRICT ACCURACY RULES:',
            '- Understand every Chinese/original sentence accurately before writing it down.',
            '- Do NOT invent, guess, paraphrase, summarize, or fabricate any word that is not clearly audible.',
            '- If ANY word, phrase, or sentence is unclear, muffled, overlapping, or masked by music/noise, write EXACTLY [KHÔNG NGHE RÕ] in that spot — NEVER guess.',
            '- Do NOT add narrator commentary or explanations outside what is actually spoken.',
            '- If there is only background music, sound effects, or silence with zero human speech, return exactly: [NO_SPEECH].',
          ].join('\n'),
        },
      ],
      store: false,
    }),
    30_000,
    'Gemini Transcribe',
  );

  recordGeminiUsage(0.004);
  const text = (interaction.output_text || '').trim();
  return isNoSpeechTranscript(text) ? '[NO_SPEECH]' : text;
}

async function runMultimodalDialogueExtraction(
  parts: Array<{ type: 'video' | 'audio'; data: string; mime_type: string }>,
  promptText: string,
  timeoutMs = 35_000,
): Promise<string> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);
  const now = Date.now();
  const ready = TEXT_MODEL_CANDIDATES.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const candidates = ready.length > 0 ? ready : [...TEXT_MODEL_CANDIDATES];

  const errors: string[] = [];
  const client = getAi();
  for (const model of candidates) {
    try {
      const interaction = await runWithTimeout(
        client.interactions.create({
          model,
          system_instruction:
            'Bạn là chuyên gia chép lời thoại video chính xác tuyệt đối. CHỈ chép đúng nguyên văn những gì nhân vật thực sự nói trong âm thanh hoặc chữ thoại nhân vật hiển thị trên màn hình video. Đoạn nào không nghe rõ phải ghi [KHÔNG NGHE RÕ], TUYỆT ĐỐI KHÔNG đoán, KHÔNG bịa lời, KHÔNG tự tạo lời dẫn chuyện.',
          input: [
            ...parts,
            {
              type: 'text',
              text: promptText,
            },
          ],
          generation_config: {
            thinking_level: 'medium',
          },
          store: false,
        }),
        model === 'gemini-4-hydrogen' ? Math.min(timeoutMs, 28_000) : timeoutMs,
        `Gemini Video Dialogue (${model})`,
      );
      recordGeminiUsage(0.003);
      return (interaction.output_text || '').trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${model}: ${msg}`);
      if (!isFailoverEligibleError(err)) {
        throw err;
      }
      modelCooldownUntil.set(model, Date.now() + 3 * 60_000);
    }
  }
  throw new Error(`Multimodal dialogue extraction failed (${errors.join(' | ')})`);
}

export async function extractExactVideoDialogueWithGemini(input: {
  videoPath: string;
  hasAudio?: boolean;
}): Promise<{
  transcript: string;
  speechDetected: boolean;
  method: 'audio_and_video' | 'audio_transcribe' | 'multimodal_video' | 'no_speech';
}> {
  if (!fs.existsSync(input.videoPath)) {
    return { transcript: '[NO_SPEECH]', speechDetected: false, method: 'no_speech' };
  }

  const tmpAudio = path.join(
    AUDIO_DIR,
    `dlg_ext_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp3`,
  );
  const tmpProxyVideo = path.join(
    AUDIO_DIR,
    `dlg_proxy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`,
  );
  let audioTranscript = '';
  let hasExtractedAudio = false;

  try {
    if (input.hasAudio !== false) {
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          input.videoPath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          '-t',
          '1200',
          tmpAudio,
        ]);
        hasExtractedAudio = fs.existsSync(tmpAudio) && fs.statSync(tmpAudio).size > 512;
      } catch {
        hasExtractedAudio = false;
      }
    }

    if (hasExtractedAudio) {
      try {
        const rawAudioText = await transcribeAudioWithGemini(tmpAudio, 'audio/mp3');
        if (!isNoSpeechTranscript(rawAudioText)) {
          audioTranscript = rawAudioText;
        }
      } catch {
        // Fallback handled below via multimodal inspection
      }
    }

    const fileSize = fs.statSync(input.videoPath).size;
    let videoPathForMultimodal = '';
    if (fileSize > 0 && fileSize <= 14 * 1024 * 1024) {
      videoPathForMultimodal = input.videoPath;
    } else if (fileSize > 14 * 1024 * 1024) {
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          input.videoPath,
          '-t',
          '600',
          '-vf',
          'scale=-2:480,fps=1',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '34',
          '-c:a',
          'aac',
          '-b:a',
          '32k',
          '-ac',
          '1',
          '-ar',
          '16000',
          tmpProxyVideo,
        ]);
        if (fs.existsSync(tmpProxyVideo) && fs.statSync(tmpProxyVideo).size > 1000 && fs.statSync(tmpProxyVideo).size <= 14 * 1024 * 1024) {
          videoPathForMultimodal = tmpProxyVideo;
        }
      } catch {
        videoPathForMultimodal = '';
      }
    }

    if (videoPathForMultimodal) {
      try {
        const videoBase64 = fs.readFileSync(videoPathForMultimodal).toString('base64');
        const promptText = `Hãy xem và nghe thật kỹ toàn bộ video này từ đầu tới cuối.
Nhiệm vụ DUY NHẤT: Nghe hiểu chính xác và chép lại NGUYÊN VĂN toàn bộ lời nói thực tế của các nhân vật trong video (cả âm thanh gốc lẫn phụ đề/chữ thoại nhân vật hiển thị trên màn hình nếu có).

Bản chép âm thanh sơ bộ (chỉ dùng để đối chiếu, sửa lại nếu sai/sót):
${audioTranscript ? audioTranscript : '(Chưa có bản chép âm thanh)'}

NGUYÊN TẮC CHÍNH XÁC TUYỆT ĐỐI:
- CHỈ xuất các dòng thoại theo thứ tự thời gian tăng dần từ 00:00 đến hết video (KHÔNG viết câu mở đầu như "Dưới đây là..."):
  [MM:SS --> MM:SS] Nhân vật (Nam/Nữ/Người dẫn chuyện): "Nguyên văn câu nói gốc trong video"
- Ghi đúng giới tính giọng nói trong ngoặc (Nam), (Nữ) hoặc (Người dẫn chuyện).
- Giữ nguyên ngôn ngữ gốc (tiếng Trung, tiếng Anh...), KHÔNG tự dịch ở bước này.
- Đoạn nào, chữ nào KHÔNG nghe rõ / bị nhiễu / bị nhạc át / không đọc được phụ đề: BẮT BUỘC ghi [KHÔNG NGHE RÕ] đúng tại vị trí đó. TUYỆT ĐỐI KHÔNG đoán mò!
- TUYỆT ĐỐI KHÔNG bịa lời, KHÔNG viết lại câu chuyện, KHÔNG thêm lời dẫn chuyện hay giải thích ngoài nội dung gốc.
- Nếu cả video chỉ có nhạc nền / hình ảnh và hoàn toàn KHÔNG có lời nói hay chữ thoại nhân vật, trả về duy nhất chuỗi: [NO_SPEECH]`;

        const multimodalRaw = await runMultimodalDialogueExtraction(
          [{ type: 'video', mime_type: 'video/mp4', data: videoBase64 }],
          promptText,
          75_000,
        );
        const cleanedMultimodal = cleanExtractedTranscriptLines(multimodalRaw);
        if (!isNoSpeechTranscript(cleanedMultimodal)) {
          return {
            transcript: cleanedMultimodal,
            speechDetected: true,
            method: audioTranscript ? 'audio_and_video' : 'multimodal_video',
          };
        }
      } catch {
        // Continue to audio fallback if multimodal video payload fails
      }
    }

    if (!audioTranscript && hasExtractedAudio && fs.statSync(tmpAudio).size <= 14 * 1024 * 1024) {
      try {
        const audioBase64 = fs.readFileSync(tmpAudio).toString('base64');
        const fallbackAudioRaw = await runMultimodalDialogueExtraction(
          [{ type: 'audio', mime_type: 'audio/mp3', data: audioBase64 }],
          `Nghe thật kỹ tệp âm thanh gốc của video và chép nguyên văn TỪNG CÂU NÓI tiếng Trung/ngôn ngữ gốc theo thứ tự thời gian tăng dần (KHÔNG viết lời mở đầu):
[MM:SS --> MM:SS] Nhân vật (Nam/Nữ/Người dẫn chuyện): "Nguyên văn lời nói"
- Chỗ nào không nghe rõ: BẮT BUỘC ghi [KHÔNG NGHE RÕ], TUYỆT ĐỐI KHÔNG đoán.
- TUYỆT ĐỐI KHÔNG bịa thêm lời hay tạo lời dẫn chuyện không có trong âm thanh gốc.
- Nếu chỉ có nhạc nền không có tiếng người nói, trả về đúng: [NO_SPEECH]`,
          28_000,
        );
        const cleanedFallback = cleanExtractedTranscriptLines(fallbackAudioRaw);
        if (!isNoSpeechTranscript(cleanedFallback)) {
          audioTranscript = cleanedFallback;
        }
      } catch {
        // Preserve honest state if all extractors failed
      }
    }

    const finalAudioTranscript = cleanExtractedTranscriptLines(audioTranscript);
    if (finalAudioTranscript && !isNoSpeechTranscript(finalAudioTranscript)) {
      return {
        transcript: finalAudioTranscript,
        speechDetected: true,
        method: 'audio_transcribe',
      };
    }

    return {
      transcript: '[NO_SPEECH]',
      speechDetected: false,
      method: 'no_speech',
    };
  } finally {
    for (const tmp of [tmpAudio, tmpProxyVideo]) {
      if (fs.existsSync(tmp)) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // Ignore temp file cleanup error
        }
      }
    }
  }
}

export interface DualLocalizedPackage {
  vnTitle: string;
  hookText: string;
  longScript: string;
  shortScript: string;
  longSubtitles: Array<{ startSec: number; endSec: number; text: string }>;
  shortSubtitles: Array<{ startSec: number; endSec: number; text: string }>;
  dialogueCues: DialogueCue[];
  shortDialogueCues: DialogueCue[];
  longMetadata: {
    title: string;
    description: string;
    hashtags: string[];
  };
  shortMetadata: {
    title: string;
    description: string;
    hashtags: string[];
  };
}

export interface AdaptiveProductionPlan {
  detectedGenre: string;
  seriesKey: string;
  sceneCountEstimate: number;
  dialogueDensity: 'low' | 'medium' | 'high';
  narrativeComplexity: 'simple' | 'moderate' | 'layered';
  recommendedLongDurationSec: number;
  recommendedShortDurationSec: number;
  recommendedVoiceProfile: VoiceProfileId;
  recommendedEmotionNote: string;
  rationale: string;
}

export async function analyzeAdaptiveProductionPlanWithGemini(input: {
  sourceTitle: string;
  sourceCategory: string;
  chineseTranscript: string;
  sourceMediaDurationSec?: number;
  existingSeriesVoices: Array<{ seriesKey: string; voiceProfile: VoiceProfileId }>;
}): Promise<AdaptiveProductionPlan> {
  const cacheInput = {
    sourceTitle: input.sourceTitle,
    sourceCategory: input.sourceCategory,
    chineseTranscript: input.chineseTranscript,
    sourceMediaDurationSec: input.sourceMediaDurationSec || 0,
  };
  const cached = getCachedAnalysis<AdaptiveProductionPlan>('adaptive_plan_v13', cacheInput);
  if (cached) {
    const seriesMatch = input.existingSeriesVoices.find(
      (s) => s.seriesKey && cached.seriesKey && s.seriesKey.toLowerCase() === cached.seriesKey.toLowerCase(),
    );
    return seriesMatch ? { ...cached, recommendedVoiceProfile: seriesMatch.voiceProfile } : cached;
  }

  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const prompt = `Bạn là Trưởng phòng Biên tập & Chỉ đạo Giọng đọc (Adaptive Long Video & Voice Intelligence) của BQI NEXUS MEDIA.
Nhiệm vụ: Dựa trên LỜI THOẠI THỰC TẾ trong video gốc để tự quyết định THỜI LƯỢNG TỰ NHIÊN cho bản Video Dài (khớp với nhịp lời thoại nhân vật, không kéo dài lê thê, không bịa thêm cảnh/lời) và CHỌN GIỌNG LỒNG TIẾNG / THUYẾT MINH TIẾNG VIỆT phù hợp nhất theo ngữ cảnh nhân vật.

DỮ LIỆU NGUỒN:
- Tiêu đề: ${input.sourceTitle}
- Thể loại gắn nhãn: ${input.sourceCategory}
- Thời lượng file gốc (nếu có): ${input.sourceMediaDurationSec ? `${input.sourceMediaDurationSec}s` : 'Chưa xác định'}
- Lời thoại nhân vật thực tế: ${input.chineseTranscript || '[NO_SPEECH]'}
- Series đã có giọng chuẩn: ${JSON.stringify(input.existingSeriesVoices.slice(0, 15))}

QUY TẮC QUYẾT ĐỊNH THỜI LƯỢNG:
- Bám sát CHÍNH XÁC thời lượng file gốc và mật độ lời thoại thực tế (hỗ trợ video dài từ 15s đến 1200s / 20 phút). Không cắt ngắn video dài, không kéo dài gượng ép hay lặp cảnh.
- Bản Shorts (9:16): 12s–48s trích đoạn thoại cao trào có thật trong video.

QUY TẮC CHỌN GIỌNG (chọn 1 giá trị trong danh sách voiceProfile):
- "emotional" hoặc "female_narrative": phim tình cảm, gia đình, tâm lý ấm áp hoặc nhân vật nữ nói chính.
- "comedic" hoặc "youthful": phim hài, giải trí Gen Z, tình huống vui nhộn.
- "cinematic" hoặc "male_narrative": phim hành động, tổng tài, kịch tính mạnh mẽ hoặc nhân vật nam nói chính.
- "storytelling": phim bí ẩn, tâm linh, hội thoại nhiều người, kịch bản hồi hộp.
Nếu tiêu đề thuộc cùng một series đã có trong danh sách trên, giữ nguyên seriesKey và voiceProfile của series đó để nhất quán.

Trả về DUY NHẤT một JSON object hợp lệ với các trường:
{"detectedGenre": string, "seriesKey": string, "sceneCountEstimate": number, "dialogueDensity": "low"|"medium"|"high", "narrativeComplexity": "simple"|"moderate"|"layered", "recommendedLongDurationSec": number, "recommendedShortDurationSec": number, "recommendedVoiceProfile": string, "recommendedEmotionNote": string, "rationale": string}`;

  const raw = await runJsonInteractionWithFailover<Partial<AdaptiveProductionPlan>>(prompt, 25_000);
  recordGeminiUsage(0.0015);
  const validVoiceIds = new Set(VOICE_PROFILES.map((v) => v.id));
  const pickedVoice = validVoiceIds.has(raw.recommendedVoiceProfile as VoiceProfileId)
    ? (raw.recommendedVoiceProfile as VoiceProfileId)
    : 'storytelling';

  // Enforce series consistency if matching seriesKey exists
  const seriesMatch = input.existingSeriesVoices.find(
    (s) => s.seriesKey && raw.seriesKey && s.seriesKey.toLowerCase() === raw.seriesKey.toLowerCase(),
  );

  const lockedDur =
    input.sourceMediaDurationSec && input.sourceMediaDurationSec >= 6
      ? Math.max(6, Math.min(1200, Math.round(input.sourceMediaDurationSec)))
      : Math.max(15, Math.min(1200, Math.round(Number(raw.recommendedLongDurationSec || 28))));

  const result: AdaptiveProductionPlan = {
    detectedGenre: String(raw.detectedGenre || input.sourceCategory || 'Kể chuyện'),
    seriesKey: String(raw.seriesKey || 'standalone'),
    sceneCountEstimate: Math.max(1, Math.round(Number(raw.sceneCountEstimate || 4))),
    dialogueDensity:
      raw.dialogueDensity === 'low' || raw.dialogueDensity === 'high' ? raw.dialogueDensity : 'medium',
    narrativeComplexity:
      raw.narrativeComplexity === 'simple' || raw.narrativeComplexity === 'layered'
        ? raw.narrativeComplexity
        : 'moderate',
    recommendedLongDurationSec: lockedDur,
    recommendedShortDurationSec: Math.max(10, Math.min(48, Math.round(Number(raw.recommendedShortDurationSec || 16)))),
    recommendedVoiceProfile: seriesMatch ? seriesMatch.voiceProfile : pickedVoice,
    recommendedEmotionNote: String(raw.recommendedEmotionNote || 'Tự nhiên, truyền cảm đúng sắc thái lời nói nhân vật'),
    rationale: String(raw.rationale || 'AI analyzed character speech density and timing to set faithful duration and voice.'),
  };
  setCachedAnalysis('adaptive_plan_v13', cacheInput, result);
  return result;
}

export async function buildSceneEditingPlanWithGemini(input: {
  sourceTitle: string;
  chineseTranscript: string;
  targetDurationLongSec: number;
  targetDurationShortSec: number;
}): Promise<SceneEditingPlan> {
  const cacheInput = {
    sourceTitle: input.sourceTitle,
    chineseTranscript: input.chineseTranscript,
    longDur: input.targetDurationLongSec,
    shortDur: input.targetDurationShortSec,
  };
  const cached = getCachedAnalysis<SceneEditingPlan>('scene_plan_v13', cacheInput);
  if (cached) {
    return cached;
  }

  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const prompt = `Bạn là Đạo diễn Dựng phim AI (Intelligent Editing Engine) của BQI NEXUS MEDIA.
Nhiệm vụ: Dựa CHÍNH XÁC trên lời thoại nhân vật gốc (KHÔNG bịa thêm tình tiết ngoài lời thoại) để phân chia các mốc phân cảnh cho bản Long (16:9 ~${input.targetDurationLongSec}s) và bản Shorts (9:16 ~${input.targetDurationShortSec}s).

NGUỒN:
- Tiêu đề: ${input.sourceTitle}
- Lời thoại nhân vật gốc: ${input.chineseTranscript}

Trả về JSON theo schema gồm:
- pacingProfile: phong cách nhịp dựng tổng thể
- storyCompletenessNote: ghi chú đảm bảo đủ mở đầu, nút thắt và cái kết
- removedRedundantSegments: các đoạn thừa/trùng lặp đã cắt bỏ
- continuityWarnings: cảnh báo chuyển cảnh/lỗi logic hình ảnh cần tránh
- scenes: mảng 3-6 phân cảnh (index, startSec, endSec, eventSummary, narrativeRole ['hook'|'setup'|'turning_point'|'climax'|'resolution'], transitionStyle, visualContinuityNote, keepInLong, keepInShort).
Trả về DUY NHẤT JSON object hợp lệ đúng cấu trúc trên.`;

  const parsed = await runJsonInteractionWithFailover<Partial<SceneEditingPlan>>(prompt, 25_000);
  recordGeminiUsage(0.0015);
  const validRoles = new Set(['hook', 'setup', 'turning_point', 'climax', 'resolution']);
  const plan: SceneEditingPlan = {
    pacingProfile: String(parsed.pacingProfile || 'Cinematic adaptive storytelling'),
    storyCompletenessNote: String(parsed.storyCompletenessNote || 'Đủ Hook -> Cao trào -> Kết thúc rõ ràng'),
    removedRedundantSegments: Array.isArray(parsed.removedRedundantSegments)
      ? parsed.removedRedundantSegments.map(String)
      : [],
    continuityWarnings: Array.isArray(parsed.continuityWarnings) ? parsed.continuityWarnings.map(String) : [],
    scenes: Array.isArray(parsed.scenes)
      ? parsed.scenes.map((s, idx) => ({
          index: Number(s.index ?? idx + 1),
          startSec: Number(s.startSec ?? idx * 4),
          endSec: Number(s.endSec ?? (idx + 1) * 4),
          eventSummary: String(s.eventSummary || ''),
          narrativeRole: validRoles.has(String(s.narrativeRole))
            ? (s.narrativeRole as SceneEditingPlan['scenes'][number]['narrativeRole'])
            : 'setup',
          transitionStyle: String(s.transitionStyle || 'smooth_cut'),
          visualContinuityNote: String(s.visualContinuityNote || ''),
          keepInLong: Boolean(s.keepInLong ?? true),
          keepInShort: Boolean(s.keepInShort ?? idx < 3),
        }))
      : [],
  };
  setCachedAnalysis('scene_plan_v13', cacheInput, plan);
  return plan;
}

export async function buildVietnameseDualScriptsWithGemini(input: {
  sourceTitle: string;
  sourceCategory: string;
  chineseTranscript: string;
  targetDurationLongSec: number;
  targetDurationShortSec: number;
  feedbackNote?: string;
}): Promise<DualLocalizedPackage> {
  const rawTranscript = cleanExtractedTranscriptLines(input.chineseTranscript || '');
  const hasRealSpeech =
    !isNoSpeechTranscript(rawTranscript) &&
    rawTranscript.toLowerCase() !== (input.sourceTitle || '').trim().toLowerCase();

  // STRICT ACCURACY RULE: Never invent narration or read out video title when source has no speech!
  if (!hasRealSpeech) {
    return {
      vnTitle: input.sourceTitle,
      hookText: '',
      longScript: '',
      shortScript: '',
      longSubtitles: [],
      shortSubtitles: [],
      dialogueCues: [],
      shortDialogueCues: [],
      longMetadata: {
        title: input.sourceTitle.slice(0, 95),
        description: 'Video gốc không có lời thoại rõ ràng — giữ nguyên âm thanh trống để tránh tự bịa nội dung.',
        hashtags: ['#PhimNgan', '#DichChuanThoai', '#BQINexus'],
      },
      shortMetadata: {
        title: `${input.sourceTitle.slice(0, 80)} #Shorts`,
        description: 'Video gốc không có lời thoại rõ ràng — không tạo lời dẫn chuyện ngoài nội dung gốc.',
        hashtags: ['#Shorts', '#DichChuanThoai', '#BQINexus'],
      },
    };
  }

  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const prompt = `Bạn là Biên dịch viên Lồng tiếng Phim chuyên nghiệp của BQI NEXUS MEDIA.

ƯU TIÊN TUYỆT ĐỐI ĐỘ CHÍNH XÁC HƠN SỰ TRÔI CHẢY — TUYỆT ĐỐI KHÔNG BỊA ĐỂ NGHE HAY HƠN:
1. Dịch TRỰC TIẾP và SÁT NGHĨA từng câu trong "LỜI THOẠI GỐC TRONG VIDEO" sang tiếng Việt.
   - Giữ nguyên 100% ý nghĩa, thông tin, sắc thái cảm xúc và đúng nhân vật nói của bản gốc.
   - Dùng tiếng Việt tự nhiên đúng ngữ cảnh hội thoại, nhưng KHÔNG ĐƯỢC đổi ý, không lược bỏ thông tin thật, không thêm từ hoa mỹ hay tự viết lại câu chuyện.
2. XỬ LÝ ĐOẠN KHÔNG NGHE RÕ:
   - Bất kỳ câu/cụm từ nào trong bản gốc có đánh dấu [KHÔNG NGHE RÕ], [không xác định], [不清晰], [听不清], [UNCLEAR], [INAUDIBLE] => BẮT BUỘC giữ nguyên nhãn \`[KHÔNG NGHE RÕ]\` đúng tại vị trí đó trong \`text\`. TUYỆT ĐỐI KHÔNG đoán mò hay tự lấp chỗ trống!
3. NHẤT QUÁN XƯNG HÔ & ĐÚNG NHÂN VẬT 100%:
   - Giữ đúng cặp xưng hô xuyên suốt cả video (ví dụ anh/em, tôi/anh, chú/cháu, mày/tao). Không tự ý đổi xưng hô giữa chừng.
4. CẤM TUYỆT ĐỐI:
   - KHÔNG tự thêm câu thoại, lời dẫn chuyện, lời giới thiệu, bình luận hay giải thích ngoài nội dung gốc.
   - KHÔNG ghi nhãn vai diễn kiểu "Người đàn ông:", "Nhân vật Nam:", "Người dẫn chuyện:" vào bên trong \`longScript\`, \`shortScript\` hay \`text\` của \`dialogueCues\` / \`subtitles\`. Đặt người nói ở trường \`speaker\` và \`gender\`.
   - Sắp xếp mọi câu thoại ĐÚNG thứ tự thời gian tăng dần [startSec -> endSec] của video gốc!

THÔNG TIN NGUỒN:
- Tiêu đề gốc (chỉ dùng tham khảo đặt tiêu đề YouTube, TUYỆT ĐỐI KHÔNG dùng làm lời thoại): ${input.sourceTitle}
- Thể loại: ${input.sourceCategory}
- LỜI THOẠI GỐC TRONG VIDEO (nguồn duy nhất được phép dịch):
${rawTranscript}
- Thời lượng video mục tiêu bản Dài (16:9): ~${input.targetDurationLongSec} giây
- Thời lượng video mục tiêu bản Shorts (9:16): ~${input.targetDurationShortSec} giây
${input.feedbackNote ? `- Ghi chú cần sửa: ${input.feedbackNote}` : ''}

YÊU CẦU ĐẦU RA:
1. \`dialogueCues\` (dùng cho lồng tiếng đúng thời điểm nhân vật nói bản Long 16:9):
   - Dịch 1-1 TẤT CẢ các câu thoại gốc theo ĐÚNG thứ tự thời gian từ 0 đến ${input.targetDurationLongSec}s.
   - Mỗi phần tử: \`{"startSec": number, "endSec": number, "speaker": string, "gender": "male"|"female"|"narrator", "text": string}\`.
   - \`text\` CHỈ chứa lời thoại tiếng Việt sát nghĩa (hoặc \`[KHÔNG NGHE RÕ]\`), KHÔNG có nhãn vai diễn hay ngoặc kép thừa.
2. \`shortDialogueCues\` (dùng cho Shorts 9:16 ~${input.targetDurationShortSec}s):
   - CHỈ được chọn lại NGUYÊN VĂN các câu thoại CÓ THẬT từ \`dialogueCues\` nằm trong khung thời lượng Shorts (tối đa ${input.targetDurationShortSec}s). KHÔNG viết lại câu, KHÔNG tạo câu mới!
3. \`longScript\` & \`shortScript\`:
   - Ghép chính xác từng \`text\` từ \`dialogueCues\` / \`shortDialogueCues\` theo đúng thứ tự.
4. \`longSubtitles\` & \`shortSubtitles\`:
   - Khớp chính xác 1-1 với \`dialogueCues\` / \`shortDialogueCues\`.
5. \`hookText\`: Trích nguyên văn câu thoại đầu tiên có nghe rõ trong \`dialogueCues\` (KHÔNG dùng tiêu đề video, KHÔNG tự sáng tác hook).
6. \`longMetadata\` (title <= 95 ký tự sát nội dung thật, description tóm sát lời thoại, 5 hashtags) & \`shortMetadata\` (title <= 90 ký tự kèm #Shorts, description sát lời thoại, 5 hashtags).

Trả về DUY NHẤT JSON object hợp lệ:
{
  "vnTitle": string,
  "hookText": string,
  "longScript": string,
  "shortScript": string,
  "dialogueCues": [{"startSec": number, "endSec": number, "speaker": string, "gender": "male"|"female"|"narrator", "text": string}],
  "shortDialogueCues": [{"startSec": number, "endSec": number, "speaker": string, "gender": "male"|"female"|"narrator", "text": string}],
  "longSubtitles": [{"startSec": number, "endSec": number, "text": string}],
  "shortSubtitles": [{"startSec": number, "endSec": number, "text": string}],
  "longMetadata": {"title": string, "description": string, "hashtags": string[]},
  "shortMetadata": {"title": string, "description": string, "hashtags": string[]}
}`;

  const parsed = await runJsonInteractionWithFailover<Partial<DualLocalizedPackage>>(prompt, 32_000, {
    thinkingLevel: 'medium',
    systemInstruction:
      'Bạn là biên dịch viên trung thực tuyệt đối. CHỈ dịch những gì thực sự được nói trong lời thoại gốc. Ưu tiên độ chính xác hơn sự trôi chảy. Tuyệt đối không suy diễn, không bịa lời, không tạo lời dẫn chuyện ngoài nội dung gốc, và giữ nguyên [KHÔNG NGHE RÕ] ở mọi đoạn không rõ.',
  });
  recordGeminiUsage(0.005);

  const normalizeGender = (g: unknown, speaker: string): 'male' | 'female' | 'narrator' => {
    const low = String(g || '').toLowerCase();
    if (low === 'male' || low === 'nam') return 'male';
    if (low === 'female' || low === 'nu' || low === 'nữ') return 'female';
    if (low === 'narrator') return 'narrator';
    const spLow = speaker.toLowerCase();
    if (/(?:nam|đàn ông|chàng trai|ông|chú|bác trai|cậu bé|anh\b)/.test(spLow)) return 'male';
    if (/(?:nữ|phụ nữ|cô gái|bà|cô bé|chị\b|em gái)/.test(spLow)) return 'female';
    return 'narrator';
  };

  const sanitizeCues = (rawCues: unknown, maxDurSec: number): DialogueCue[] => {
    if (!Array.isArray(rawCues)) return [];
    const safeMax = Math.max(2, maxDurSec);
    const cleaned = rawCues
      .map((item) => {
        const rec = item as Partial<DialogueCue>;
        const speaker = String(rec.speaker || 'Nhân vật').trim();
        const text = stripAllSpeakerLabels(String(rec.text || ''));
        const startRaw = Number(rec.startSec ?? 0);
        const endRaw = Number(rec.endSec ?? startRaw + 2.5);
        const startSec = Math.max(0, Math.min(safeMax - 0.5, Number.isFinite(startRaw) ? startRaw : 0));
        const endSec = Math.max(startSec + 0.5, Math.min(safeMax, Number.isFinite(endRaw) ? endRaw : startSec + 2.5));
        return {
          startSec: Number(startSec.toFixed(2)),
          endSec: Number(endSec.toFixed(2)),
          speaker,
          gender: normalizeGender(rec.gender, speaker),
          text,
        };
      })
      .filter((c) => c.text.length > 0);
    cleaned.sort((a, b) => a.startSec - b.startSec);
    return cleaned;
  };

  const dialogueCues = sanitizeCues(parsed.dialogueCues, input.targetDurationLongSec);
  const shortDialogueCues = sanitizeCues(parsed.shortDialogueCues, input.targetDurationShortSec);

  const cleanScriptText = (value: unknown): string =>
    stripAllSpeakerLabels(
      String(value || '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/^\s*(?:long|short)\s*script\s*:\s*/i, ''),
    );

  // Strictly derive scripts from verified dialogue cues so nothing extra creeps into scripts
  const longScript =
    dialogueCues.length > 0
      ? dialogueCues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim()
      : cleanScriptText(parsed.longScript);

  const shortScript =
    shortDialogueCues.length > 0
      ? shortDialogueCues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim()
      : cleanScriptText(parsed.shortScript);

  const longSubtitles =
    dialogueCues.length > 0
      ? dialogueCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
      : Array.isArray(parsed.longSubtitles)
        ? parsed.longSubtitles
            .map((s) => ({
              startSec: Number(s.startSec ?? 0),
              endSec: Number(s.endSec ?? 2),
              text: stripAllSpeakerLabels(String(s.text || '')),
            }))
            .filter((s) => s.text)
        : [];
  const shortSubtitles =
    shortDialogueCues.length > 0
      ? shortDialogueCues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }))
      : Array.isArray(parsed.shortSubtitles)
        ? parsed.shortSubtitles
            .map((s) => ({
              startSec: Number(s.startSec ?? 0),
              endSec: Number(s.endSec ?? 2),
              text: stripAllSpeakerLabels(String(s.text || '')),
            }))
            .filter((s) => s.text)
        : [];

  const firstClearCueText = dialogueCues
    .map((c) => stripInaudibleMarkersForTTS(c.text))
    .find((t) => t.length > 0);
  const parsedHookClean = stripInaudibleMarkersForTTS(stripAllSpeakerLabels(String(parsed.hookText || '')));
  const hookText = firstClearCueText || parsedHookClean || '';

  return {
    vnTitle: String(parsed.vnTitle || input.sourceTitle),
    hookText,
    longScript,
    shortScript,
    longSubtitles,
    shortSubtitles,
    dialogueCues,
    shortDialogueCues,
    longMetadata: parsed.longMetadata || {
      title: String(parsed.vnTitle || input.sourceTitle).slice(0, 95),
      description: longScript,
      hashtags: ['#PhimNgan', '#DichChuanThoai', '#BQINexus'],
    },
    shortMetadata: parsed.shortMetadata || {
      title: `${String(parsed.vnTitle || input.sourceTitle).slice(0, 80)} #Shorts`,
      description: shortScript,
      hashtags: ['#Shorts', '#DichChuanThoai', '#BQINexus'],
    },
  };
}

export async function verifyTranslationAgainstSourceAudioWithGemini(input: {
  videoPath: string;
  hasAudio?: boolean;
  sourceTranscriptZh: string;
  dialogueCues: DialogueCue[];
  shortDialogueCues: DialogueCue[];
  targetDurationLongSec: number;
  targetDurationShortSec: number;
}): Promise<{
  audit: TranslationAuditResult;
  correctedDialogueCues: DialogueCue[];
  correctedShortDialogueCues: DialogueCue[];
}> {
  const checkedAt = new Date().toISOString();
  const baseInaudible = countInaudibleMarkers(
    `${input.sourceTranscriptZh} ${input.dialogueCues.map((c) => c.text).join(' ')}`,
  );

  if (!input.videoPath || !fs.existsSync(input.videoPath) || input.hasAudio === false) {
    return {
      audit: {
        verified: false,
        accuracyScore: 0,
        removedFabrications: [],
        correctedLines: [],
        inaudibleCount: baseInaudible,
        notes: 'Không có tệp âm thanh gốc khả dụng để đối chiếu trực tiếp trước khi xuất video.',
        checkedAt,
      },
      correctedDialogueCues: input.dialogueCues,
      correctedShortDialogueCues: input.shortDialogueCues,
    };
  }

  if (input.dialogueCues.length === 0 || isNoSpeechTranscript(input.sourceTranscriptZh)) {
    return {
      audit: {
        verified: true,
        accuracyScore: 100,
        removedFabrications: [],
        correctedLines: [],
        inaudibleCount: baseInaudible,
        noSpeechVerified: true,
        notes: 'Video gốc không có lời thoại rõ ràng; đã giữ trống lời thuyết minh thay vì tự bịa.',
        checkedAt,
      },
      correctedDialogueCues: [],
      correctedShortDialogueCues: [],
    };
  }

  const tmpAudio = path.join(
    AUDIO_DIR,
    `audit_chk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp3`,
  );

  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      input.videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      '-t',
      '1200',
      tmpAudio,
    ]);

    if (!fs.existsSync(tmpAudio) || fs.statSync(tmpAudio).size < 512) {
      return {
        audit: {
          verified: false,
          accuracyScore: 0,
          removedFabrications: [],
          correctedLines: [],
          inaudibleCount: baseInaudible,
          notes: 'Không tách được âm thanh gốc để đối chiếu bản dịch.',
          checkedAt,
        },
        correctedDialogueCues: input.dialogueCues,
        correctedShortDialogueCues: input.shortDialogueCues,
      };
    }

    if (fs.statSync(tmpAudio).size > 14 * 1024 * 1024) {
      return {
        audit: {
          verified: false,
          accuracyScore: 0,
          removedFabrications: [],
          correctedLines: [],
          inaudibleCount: baseInaudible,
          notes: 'Tệp âm thanh gốc quá lớn (>14MB) để đối chiếu tự động trong một lượt.',
          checkedAt,
        },
        correctedDialogueCues: input.dialogueCues,
        correctedShortDialogueCues: input.shortDialogueCues,
      };
    }

    const audioBase64 = fs.readFileSync(tmpAudio).toString('base64');
    const promptText = `Hãy NGHE TRỰC TIẾP tệp âm thanh gốc đính kèm và ĐỐI CHIẾU NGHIÊM NGẶT từng câu trong bản dịch tiếng Việt dưới đây trước khi xuất video.

LỜI THOẠI GỐC ĐÃ CHÉP:
${input.sourceTranscriptZh}

BẢN DỊCH DỰ KIẾN (Long 16:9, ${input.targetDurationLongSec}s):
${JSON.stringify(input.dialogueCues)}

BẢN DỊCH DỰ KIẾN (Shorts 9:16, ${input.targetDurationShortSec}s):
${JSON.stringify(input.shortDialogueCues)}

QUY TẮC KIỂM ĐỊNH NGHIÊM NGẶT (ƯU TIÊN ĐỘ CHÍNH XÁC TUYỆT ĐỐI):
1. XÓA BỎ NGAY mọi câu thoại, lời dẫn chuyện, câu mở đầu/kết thúc hoặc chi tiết KHÔNG thực sự có trong âm thanh gốc -> ghi vào \`removedFabrications\`.
2. SỬA CHÍNH XÁC mọi câu dịch sai nghĩa, bịa thêm ý, đổi xưng hô giữa chừng, sai giới tính người nói (\`male\`/\`female\`/\`narrator\`), hoặc lệch mốc thời gian \`startSec/endSec\` -> ghi tóm tắt vào \`correctedLines\`.
3. Ở bất kỳ chỗ nào trong âm thanh gốc bị ồn/mờ/nhiễu KHÔNG nghe rõ mà bản dịch lại đoán mò: BẮT BUỘC thay cụm đó bằng \`[KHÔNG NGHE RÕ]\`, tuyệt đối không đoán.
4. \`correctedShortDialogueCues\` CHỈ được chọn lại NGUYÊN VĂN các câu có thật trong \`correctedDialogueCues\` (không viết lại, không sáng tác thêm).
5. Chấm \`accuracyScore\` (0-100) phản ánh mức độ trung thực của bản dịch đã chỉnh sửa so với âm thanh gốc. Nếu thực tế âm thanh gốc hoàn toàn không có tiếng người nói, đặt \`noSpeechVerified: true\` và trả về hai mảng cue rỗng.

Trả về DUY NHẤT JSON hợp lệ:
{
  "verified": boolean,
  "accuracyScore": number,
  "noSpeechVerified": boolean,
  "removedFabrications": string[],
  "correctedLines": string[],
  "notes": string,
  "correctedDialogueCues": [{"startSec": number, "endSec": number, "speaker": string, "gender": "male"|"female"|"narrator", "text": string}],
  "correctedShortDialogueCues": [{"startSec": number, "endSec": number, "speaker": string, "gender": "male"|"female"|"narrator", "text": string}]
}`;

    const parsed = await runMultimodalJsonWithFailover<{
      verified?: boolean;
      accuracyScore?: number;
      noSpeechVerified?: boolean;
      removedFabrications?: unknown[];
      correctedLines?: unknown[];
      notes?: string;
      correctedDialogueCues?: unknown[];
      correctedShortDialogueCues?: unknown[];
    }>(
      [{ type: 'audio', mime_type: 'audio/mp3', data: audioBase64 }],
      promptText,
      38_000,
      {
        thinkingLevel: 'medium',
        systemInstruction:
          'Bạn là Kiểm định viên Đối chiếu Bản dịch Âm thanh Gốc. Bạn CHỈ đối chiếu với những gì thực sự nghe được trong tệp âm thanh gốc. Xóa sạch mọi nội dung bịa đặt, sửa mọi chỗ dịch lệch, đánh dấu [KHÔNG NGHE RÕ] ở mọi đoạn không rõ. Không bao giờ tự bịa thêm lời.',
      },
    );

    const normalizeGender = (g: unknown, speaker: string): 'male' | 'female' | 'narrator' => {
      const low = String(g || '').toLowerCase();
      if (low === 'male' || low === 'nam') return 'male';
      if (low === 'female' || low === 'nu' || low === 'nữ') return 'female';
      if (low === 'narrator') return 'narrator';
      const spLow = speaker.toLowerCase();
      if (/(?:nam|đàn ông|chàng trai|ông|chú|bác trai|cậu bé|anh\b)/.test(spLow)) return 'male';
      if (/(?:nữ|phụ nữ|cô gái|bà|cô bé|chị\b|em gái)/.test(spLow)) return 'female';
      return 'narrator';
    };

    const sanitizeVerifiedCues = (rawCues: unknown, maxDurSec: number): DialogueCue[] => {
      if (!Array.isArray(rawCues)) return [];
      const safeMax = Math.max(2, maxDurSec);
      const out = rawCues
        .map((item) => {
          const rec = item as Partial<DialogueCue>;
          const speaker = String(rec.speaker || 'Nhân vật').trim();
          const text = stripAllSpeakerLabels(String(rec.text || ''));
          const startRaw = Number(rec.startSec ?? 0);
          const endRaw = Number(rec.endSec ?? startRaw + 2.0);
          const startSec = Math.max(0, Math.min(safeMax - 0.5, Number.isFinite(startRaw) ? startRaw : 0));
          const endSec = Math.max(startSec + 0.5, Math.min(safeMax, Number.isFinite(endRaw) ? endRaw : startSec + 2.0));
          return {
            startSec: Number(startSec.toFixed(2)),
            endSec: Number(endSec.toFixed(2)),
            speaker,
            gender: normalizeGender(rec.gender, speaker),
            text,
          };
        })
        .filter((c) => c.text.length > 0);
      out.sort((a, b) => a.startSec - b.startSec);
      return out;
    };

    const noSpeechVerified = Boolean(parsed.noSpeechVerified);
    const correctedDialogueCues = noSpeechVerified
      ? []
      : Array.isArray(parsed.correctedDialogueCues)
        ? sanitizeVerifiedCues(parsed.correctedDialogueCues, input.targetDurationLongSec)
        : input.dialogueCues;
    const correctedShortDialogueCues = noSpeechVerified
      ? []
      : Array.isArray(parsed.correctedShortDialogueCues)
        ? sanitizeVerifiedCues(parsed.correctedShortDialogueCues, input.targetDurationShortSec)
        : input.shortDialogueCues.filter((sc) =>
            correctedDialogueCues.some((lc) => lc.text.toLowerCase() === sc.text.toLowerCase()),
          );

    const finalInaudibleCount = countInaudibleMarkers(
      correctedDialogueCues.map((c) => c.text).join(' '),
    );
    const removedFabrications = Array.isArray(parsed.removedFabrications)
      ? parsed.removedFabrications.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const correctedLines = Array.isArray(parsed.correctedLines)
      ? parsed.correctedLines.map((s) => String(s).trim()).filter(Boolean)
      : [];

    return {
      audit: {
        verified: Boolean(parsed.verified ?? true),
        accuracyScore: Math.max(0, Math.min(100, Math.round(Number(parsed.accuracyScore ?? 85)))),
        removedFabrications,
        correctedLines,
        inaudibleCount: finalInaudibleCount,
        noSpeechVerified,
        notes: String(
          parsed.notes ||
            (noSpeechVerified
              ? 'Đối chiếu âm thanh gốc xác nhận không có lời thoại rõ ràng.'
              : 'Đã đối chiếu bản dịch với âm thanh gốc trước khi xuất video.'),
        ),
        checkedAt,
      },
      correctedDialogueCues,
      correctedShortDialogueCues,
    };
  } catch (err) {
    return {
      audit: {
        verified: false,
        accuracyScore: 0,
        removedFabrications: [],
        correctedLines: [],
        inaudibleCount: baseInaudible,
        notes: `Chưa thể hoàn tất đối chiếu âm thanh gốc (${err instanceof Error ? err.message.slice(0, 140) : 'lỗi tạm thời'}).`,
        checkedAt,
      },
      correctedDialogueCues: input.dialogueCues,
      correctedShortDialogueCues: input.shortDialogueCues,
    };
  } finally {
    if (fs.existsSync(tmpAudio)) {
      try {
        fs.unlinkSync(tmpAudio);
      } catch {
        // Ignore temp cleanup
      }
    }
  }
}

export async function synthesizeVietnameseSpeech(input: {
  text: string;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
  emotionNote?: string;
  ttsModelOverride?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
}): Promise<{ filePath: string; publicUrl: string; byteLength: number }> {
  ensureApiKey();
  const cleanText = stripInaudibleMarkersForTTS(stripAllSpeakerLabels(input.text))
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[^\s#]+/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`~<>]/g, ' ')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/\.{3,}/g, '…')
    .replace(/([!?])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanText) {
    throw new Error('Không còn lời thoại rõ ràng để đọc TTS (chỉ chứa nhãn [KHÔNG NGHE RÕ] hoặc trống).');
  }
  const textToSpeak = cleanText;
  ensureFreeQuota('tts', textToSpeak.length);

  const profile = VOICE_PROFILES.find((v) => v.id === input.voiceProfile) || VOICE_PROFILES[2];
  const baseDirection = `${profile.styleDirective}. Speak strictly in natural Vietnamese (vi-VN) with smooth sentence flow and clear emotional emphasis.`;
  const style = input.emotionNote
    ? `${baseDirection} Emotion & pacing note: ${input.emotionNote}`
    : baseDirection;

  // Free Services First: prioritize gemini-3.8-flash-lite-tts unless explicit override/mode
  const isFreeFirst = nexusStorage.getState().settings.costPolicy !== undefined
    ? nexusStorage.getState().settings.costPolicy === 'free_services_first'
    : true;
  const model =
    input.ttsModelOverride ||
    (isFreeFirst
      ? 'gemini-3.8-flash-lite-tts'
      : input.voiceProfile === 'cinematic' || input.voiceProfile === 'emotional'
        ? 'gemini-3.8-flash-tts'
        : 'gemini-3.8-flash-lite-tts');

  const interaction = (await runWithTimeout(
    getAudioAi().interactions.create({
      model,
      stream: false,
      input: [
        {
          type: 'text',
          text: textToSpeak,
          annotations: [
            {
              type: 'speech_metadata',
              style,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: 'vi-VN',
            voice: profile.geminiVoice,
          },
        ],
      },
      store: false,
    }),
    25_000 + 15_000,
    `Gemini TTS ${model}`,
  )) as { output_audio?: { data?: string } };

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Gemini TTS không trả về dữ liệu âm thanh.');
  }

  const wavBuffer = Buffer.from(audio.data, 'base64');
  if (wavBuffer.byteLength < 1000) {
    throw new Error(`Gemini TTS returned invalid/truncated audio payload (${wavBuffer.byteLength} bytes).`);
  }
  const filename = `${input.outputBasename}.wav`;
  const filePath = path.join(AUDIO_DIR, filename);
  fs.writeFileSync(filePath, wavBuffer);

  recordGeminiUsage(0.008, textToSpeak.length);

  return {
    filePath,
    publicUrl: `/api/media/audio/${filename}`,
    byteLength: wavBuffer.byteLength,
  };
}

export async function generatePerformanceInsightWithGemini(input: {
  title: string;
  format: 'long' | 'short';
  views: number | null;
  likes: number | null;
  comments: number | null;
  retentionPct: number | null;
}): Promise<{ verdict: string; recommendation: string }> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const metricsSummary =
    input.views === null
      ? 'YouTube Analytics chưa cung cấp số liệu lượt xem cho video vừa xuất bản.'
      : `Views: ${input.views}, Likes: ${input.likes ?? 0}, Comments: ${input.comments ?? 0}, Retention: ${input.retentionPct ?? 'N/A'}%`;

  const parsed = await runJsonInteractionWithFailover<{ verdict?: string; recommendation?: string }>(
    `Bạn là YouTube Growth Strategist của BQI NEXUS MEDIA.
Video: "${input.title}" (Định dạng: ${input.format}).
Số liệu hiện tại: ${metricsSummary}.
Nếu chưa có dữ liệu từ YouTube, hãy nêu rõ trạng thái đang chờ đồng bộ và đưa ra khuyến nghị tối ưu hook/tiêu đề tiếp theo dựa trên định dạng. Không được bịa số liệu.
Trả về DUY NHẤT JSON object hợp lệ: {"verdict": string, "recommendation": string}`,
    10_000,
  );

  recordGeminiUsage(0.0015);
  return {
    verdict: String(parsed.verdict || ''),
    recommendation: String(parsed.recommendation || ''),
  };
}

export interface GroundedDouyinCandidate {
  url: string;
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  transcriptHint: string;
}

export async function searchDouyinViaGeminiGrounding(
  topic: string,
  count = 5,
  options?: { minDurationSec?: number; maxAgeDays?: number },
): Promise<{
  candidates: GroundedDouyinCandidate[];
  groundedSources: Array<{ url: string; title?: string }>;
  warningReason?: string;
}> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const safeCount = Math.max(1, Math.min(10, Math.round(count)));
  const filterHints: string[] = [];
  if (options?.minDurationSec && options.minDurationSec >= 60) {
    const mins = Math.round(options.minDurationSec / 60);
    filterHints.push(`ưu tiên video dài từ ${mins} phút trở lên (>= ${options.minDurationSec} giây)`);
  }
  if (options?.maxAgeDays && options.maxAgeDays > 0) {
    filterHints.push(`ưu tiên video mới đăng trong ${options.maxAgeDays} ngày gần nhất`);
  }

  const prompt = `Tìm ${safeCount} video Douyin (site:douyin.com/video hoặc v.douyin.com) đang thịnh hành hoặc có liên quan trực tiếp đến chủ đề: "${topic}".
Ưu tiên video giải trí, tâm linh, hài hước, tình cảm, hoạt hình phù hợp giới trẻ Việt Nam${filterHints.length > 0 ? `, ${filterHints.join(', ')}` : ''}.
Với mỗi video tìm được từ kết quả tìm kiếm thực tế, liệt kê rõ:
- URL Douyin thực tế (douyin.com/video/... hoặc v.douyin.com/...)
- Tiêu đề hoặc nội dung chính
- Tên kênh/tác giả (nếu có)
Không được tự bịa URL nếu tìm kiếm không trả về URL Douyin thật.`;

  const searchModels = ['gemini-4-hydrogen', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite'] as const;
  const now = Date.now();
  const ready = searchModels.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const candidatesOrder = ready.length > 0 ? ready : [...searchModels];

  const client = getAi();
  let interaction: Awaited<ReturnType<typeof client.interactions.create>> | null = null;
  const errors: string[] = [];

  for (const model of candidatesOrder) {
    try {
      interaction = await runWithTimeout(
        client.interactions.create({
          model,
          input: prompt,
          tools: [{ type: 'google_search' }],
          generation_config: {
            thinking_level: 'low',
          },
          store: false,
        }),
        25_000,
        `Gemini Douyin Search Grounding (${model})`,
      );
      recordGeminiUsage(0.002);
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${model}: ${msg}`);
      const lower = msg.toLowerCase();
      if (
        lower.includes('429') ||
        lower.includes('quota') ||
        lower.includes('rate-limit') ||
        isFailoverEligibleError(err)
      ) {
        modelCooldownUntil.set(model, Date.now() + 3 * 60_000);
        continue;
      }
      throw err;
    }
  }

  if (!interaction) {
    const joined = errors.join(' | ');
    const isQuotaOrTimeout = /429|quota|timeout/i.test(joined);
    return {
      candidates: [],
      groundedSources: [],
      warningReason: isQuotaOrTimeout
        ? 'Công cụ tìm kiếm Google Search Grounding trên Gemini API Key hiện tại đang chạm giới hạn quota (429) hoặc phản hồi chậm. Vui lòng dán link Douyin/MP4 trực tiếp, tải tệp .mp4 lên hoặc cấu hình DOUYIN_API_ENDPOINT.'
        : `Tìm kiếm Gemini Google Search tạm thời không khả dụng: ${joined}`,
    };
  }

  const groundedSources: Array<{ url: string; title?: string }> = [];
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url) {
              groundedSources.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }

  const outputText = interaction.output_text || '';
  const urlMatches = new Set<string>();
  for (const src of groundedSources) {
    if (/douyin\.com|iesdouyin\.com/i.test(src.url)) {
      urlMatches.add(src.url);
    }
  }
  const regexUrls = outputText.match(/https?:\/\/(?:www\.|v\.|m\.)?(?:douyin|iesdouyin)\.com\/[^\s)"'<>]+/gi) || [];
  for (const u of regexUrls) {
    urlMatches.add(u.replace(/[.,;!?]+$/, ''));
  }

  const candidates: GroundedDouyinCandidate[] = [];
  const seenIds = new Set<string>();

  for (const rawUrl of urlMatches) {
    const idMatch = rawUrl.match(/\/video\/(\d+)/) || rawUrl.match(/v\.douyin\.com\/([A-Za-z0-9]+)/);
    const douyinId = idMatch?.[1] || `dy_${Buffer.from(rawUrl).toString('hex').slice(0, 10)}`;
    if (seenIds.has(douyinId)) continue;
    seenIds.add(douyinId);

    const citation = groundedSources.find((s) => s.url === rawUrl);
    candidates.push({
      url: rawUrl,
      douyinId,
      title: citation?.title?.trim() || `${topic} — Douyin ${douyinId}`,
      creator: 'Douyin Creator',
      category: topic,
      transcriptHint: '',
    });
    if (candidates.length >= safeCount) break;
  }

  return { candidates, groundedSources };
}

export async function refineVoiceoverScriptWithGemini(input: {
  sourceTitle: string;
  currentLongScript: string;
  currentShortScript: string;
  feedback: string;
  sourceTranscriptZh?: string;
}): Promise<{
  longScript: string;
  shortScript: string;
  emotionNote: string;
}> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const parsed = await runJsonInteractionWithFailover<{
    longScript?: string;
    shortScript?: string;
    emotionNote?: string;
  }>(
    `Bạn là Đạo diễn Lồng tiếng & Biên tập viên Tiếng Việt của BQI NEXUS MEDIA.
Người dùng vừa góp ý về giọng đọc cho video "${input.sourceTitle}":
"${input.feedback}"

NGUYÊN TẮC BẮT BUỘC:
- TUYỆT ĐỐI KHÔNG bịa thêm lời thoại, không thêm lời dẫn chuyện, không thêm tình tiết mới và không làm sai lệch nội dung lời nói gốc của nhân vật trong video.
- BẮT BUỘC giữ nguyên mọi nhãn [KHÔNG NGHE RÕ] đúng vị trí (không đoán mò, không xóa bỏ hay tự điền chữ thay thế).
- Chỉ tinh chỉnh nhẹ dấu ngắt câu (phẩy, chấm) để TTS đọc tự nhiên, đúng cảm xúc và giữ nguyên 100% ý nghĩa gốc.
${input.sourceTranscriptZh ? `\nLời thoại gốc đối chiếu:\n${input.sourceTranscriptZh}` : ''}

Bản dịch Long hiện tại:
${input.currentLongScript}

Bản dịch Shorts hiện tại:
${input.currentShortScript}

Trả về DUY NHẤT JSON hợp lệ:
{"longScript": string, "shortScript": string, "emotionNote": string}`,
    15_000,
    {
      thinkingLevel: 'medium',
      systemInstruction:
        'Bạn là biên tập viên lồng tiếng trung thực tuyệt đối. Không bao giờ tự bịa thêm lời hay đoán nội dung không nghe rõ. Giữ nguyên nhãn [KHÔNG NGHE RÕ].',
    },
  );
  recordGeminiUsage(0.002);

  return {
    longScript: String(parsed.longScript || input.currentLongScript).trim(),
    shortScript: String(parsed.shortScript || input.currentShortScript).trim(),
    emotionNote: String(parsed.emotionNote || input.feedback).trim(),
  };
}

export async function runGeminiJsonPrompt<T>(prompt: string, timeoutMs = 25_000): Promise<T> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);
  const res = await runJsonInteractionWithFailover<T>(prompt, timeoutMs);
  recordGeminiUsage(0.002);
  return res;
}

export async function evaluateViralWinnerWithGemini(input: {
  candidates: Array<{
    trendId: string;
    title: string;
    category: string;
    contentGroup: string;
    durationSec: number;
    views: number;
    likes: number;
    ageHours?: number;
    potentialScore: number;
  }>;
}): Promise<{
  winnerTrendId: string;
  reasonsByTrendId: Record<string, string>;
}> {
  ensureApiKey();
  ensureFreeQuota('gemini', 1);

  const summary = input.candidates.slice(0, 20).map((c) => ({
    trendId: c.trendId,
    title: c.title.slice(0, 120),
    category: c.category,
    group: c.contentGroup,
    durationSec: c.durationSec,
    views: c.views,
    likes: c.likes,
    ageHours: c.ageHours ?? null,
    potentialScore: c.potentialScore,
  }));

  const prompt = `Bạn là Giám đốc Tăng trưởng YouTube của BQI NEXUS MEDIA.
Hãy kiểm định danh sách các ứng viên video Douyin dưới đây và chọn ra DUY NHẤT 1 video có khả năng THỊNH HÀNH & NHIỀU LƯỢT XEM NHẤT khi Việt hóa đăng lên YouTube (ưu tiên chủ đề tâm linh, hài hước, tình cảm, hoạt hình; thời lượng dài >= 180s nếu có; lượt xem/thích cao và còn mới).

Danh sách ứng viên:
${JSON.stringify(summary, null, 2)}

Trả về DUY NHẤT JSON hợp lệ:
{
  "winnerTrendId": "id của ứng viên thắng cuộc",
  "reasons": [
    { "trendId": "...", "reason": "nhận định ngắn gọn 1 câu tiếng Việt" }
  ]
}`;

  const parsed = await runJsonInteractionWithFailover<{
    winnerTrendId?: string;
    reasons?: Array<{ trendId?: string; reason?: string }>;
  }>(prompt, 25_000);
  recordGeminiUsage(0.002);

  const reasonsByTrendId: Record<string, string> = {};
  for (const r of parsed.reasons || []) {
    if (r.trendId && r.reason) {
      reasonsByTrendId[String(r.trendId)] = String(r.reason).trim();
    }
  }
  const fallbackWinner = input.candidates[0]?.trendId || '';
  const validWinner = input.candidates.some((c) => c.trendId === parsed.winnerTrendId)
    ? String(parsed.winnerTrendId)
    : fallbackWinner;

  return {
    winnerTrendId: validWinner,
    reasonsByTrendId,
  };
}

/**
 * Inspects REAL video visuals + audio (not just title/hashtags/description) before approving a Douyin candidate.
 * Rejects ads, sales/shopping, product reviews, static slideshows, off-topic clips, and low-value non-story content.
 */
export async function verifyVideoCandidateContentWithGemini(input: {
  videoPath: string;
  durationSec: number;
  titleHint?: string;
}): Promise<ContentVerificationReport> {
  const checkedAt = new Date().toISOString();
  if (!input.videoPath || !fs.existsSync(input.videoPath)) {
    return {
      verified: false,
      matchesChannelTopic: false,
      hasStoryAndDialogue: false,
      isAdvertisementOrIrrelevant: false,
      detectedTopic: 'không xác định',
      dialogueClarity: 'none',
      reason: 'Không tìm thấy tệp video cục bộ để kiểm định hình ảnh và âm thanh.',
      method: 'fallback_blocked',
      checkedAt,
    };
  }

  const MAX_INLINE_BYTES = 11 * 1024 * 1024;
  const tmpDir = os.tmpdir();
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const proxyVideoPath = path.join(tmpDir, `bqi_verify_vid_${stamp}.mp4`);
  const proxyAudioPath = path.join(tmpDir, `bqi_verify_aud_${stamp}.mp3`);

  const cleanup = () => {
    for (const p of [proxyVideoPath, proxyAudioPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup error
      }
    }
  };

  try {
    // Sample up to first 180s at 360p, 0.25 fps (1 frame per 4s) + clear mono audio for accurate visual+audio inspection.
    const sampleSec = Math.min(Math.max(input.durationSec, 30), 210);
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        input.videoPath,
        '-t',
        String(Math.round(sampleSec)),
        '-vf',
        "fps=0.25,scale='min(480,iw)':-2",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '34',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '32k',
        '-movflags',
        '+faststart',
        proxyVideoPath,
      ],
      { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 },
    ).catch(() => undefined);

    const parts: Array<{ type: 'video' | 'audio'; data: string; mime_type: string }> = [];
    let method: ContentVerificationReport['method'] = 'fallback_blocked';

    if (fs.existsSync(proxyVideoPath)) {
      const sz = fs.statSync(proxyVideoPath).size;
      if (sz > 10_000 && sz <= MAX_INLINE_BYTES) {
        parts.push({
          type: 'video',
          data: fs.readFileSync(proxyVideoPath).toString('base64'),
          mime_type: 'video/mp4',
        });
        method = 'multimodal_video_audio';
      }
    }

    if (parts.length === 0) {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          input.videoPath,
          '-t',
          String(Math.round(Math.min(input.durationSec, 240))),
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          proxyAudioPath,
        ],
        { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
      ).catch(() => undefined);

      if (fs.existsSync(proxyAudioPath)) {
        const sz = fs.statSync(proxyAudioPath).size;
        if (sz > 4_000 && sz <= MAX_INLINE_BYTES) {
          parts.push({
            type: 'audio',
            data: fs.readFileSync(proxyAudioPath).toString('base64'),
            mime_type: 'audio/mp3',
          });
          method = 'multimodal_audio_only';
        }
      }
    }

    if (parts.length === 0) {
      return {
        verified: false,
        matchesChannelTopic: false,
        hasStoryAndDialogue: false,
        isAdvertisementOrIrrelevant: false,
        detectedTopic: 'không xác định',
        dialogueClarity: 'none',
        reason: 'Không thể nén luồng hình ảnh/âm thanh đủ nhẹ để kiểm định thực tế.',
        method: 'fallback_blocked',
        checkedAt,
      };
    }

    const prompt = `Bạn là Giám đốc Kiểm duyệt nội dung của kênh YouTube Việt hóa phim Trung Quốc (BQI.P11).
Hãy PHÂN TÍCH TRỰC TIẾP HÌNH ẢNH VÀ ÂM THANH thực tế trong tệp đính kèm (TUYỆT ĐỐI KHÔNG chỉ dựa vào tiêu đề gợi ý).
Tiêu đề tham khảo (có thể gây hiểu nhầm): "${(input.titleHint || '').slice(0, 120)}"
Thời lượng video: ${Math.round(input.durationSec)} giây.

Tiêu chí ĐẠT (verified = true):
1. Đúng chủ đề kênh: phim Trung Quốc hiện đại, phim ngắn (short drama), tình cảm/gia đình, hài hước, hoạt hình, hoặc giải trí có cốt truyện rõ ràng.
2. Có cốt truyện/diễn biến thực tế, KHÔNG phải video chỉ có ảnh tĩnh/slideshow minh họa.
3. Có hội thoại nhân vật NÓI CHUYỆN hoặc lời kể chuyện (narration) rõ ràng trong âm thanh để dịch thuyết minh tiếng Việt (dialogueClarity != 'none').
4. TUYỆT ĐỐI LOẠI video chỉ có giọng hát/ca nhạc/MV/DJ/lyrics mà KHÔNG có lời thoại nhân vật nói chuyện hoặc lời kể (nếu chỉ có tiếng hát hoặc nhạc nền, BẮT BUỘC trả về hasStoryAndDialogue: false và dialogueClarity: "none").
5. KHÔNG phải quảng cáo, bán hàng/livestream chốt đơn, review sản phẩm, tin tức chính trị, dạy học/luyện tập, video phản cảm, hay nội dung hoàn toàn không liên quan.

Trả về DUY NHẤT JSON hợp lệ:
{
  "matchesChannelTopic": true/false,
  "hasStoryAndDialogue": true/false,
  "isAdvertisementOrIrrelevant": true/false,
  "detectedTopic": "mô tả ngắn chủ đề thực tế nhìn/nghe được",
  "dialogueClarity": "high" | "medium" | "low" | "none",
  "reason": "1 câu giải thích ngắn gọn dựa trên hình ảnh và âm thanh thực tế"
}`;

    const parsed = await runMultimodalJsonWithFailover<{
      matchesChannelTopic?: boolean;
      hasStoryAndDialogue?: boolean;
      isAdvertisementOrIrrelevant?: boolean;
      detectedTopic?: string;
      dialogueClarity?: 'high' | 'medium' | 'low' | 'none';
      reason?: string;
    }>(parts, prompt, 55_000, { thinkingLevel: 'low' });

    const matchesChannelTopic = Boolean(parsed.matchesChannelTopic);
    const hasStoryAndDialogue = Boolean(parsed.hasStoryAndDialogue);
    const isAdvertisementOrIrrelevant = Boolean(parsed.isAdvertisementOrIrrelevant);
    const dialogueClarity: ContentVerificationReport['dialogueClarity'] =
      parsed.dialogueClarity === 'high' ||
      parsed.dialogueClarity === 'medium' ||
      parsed.dialogueClarity === 'low' ||
      parsed.dialogueClarity === 'none'
        ? parsed.dialogueClarity
        : 'low';

    const verified =
      matchesChannelTopic &&
      hasStoryAndDialogue &&
      !isAdvertisementOrIrrelevant &&
      dialogueClarity !== 'none';

    return {
      verified,
      matchesChannelTopic,
      hasStoryAndDialogue,
      isAdvertisementOrIrrelevant,
      detectedTopic: String(parsed.detectedTopic || 'chưa rõ').trim(),
      dialogueClarity,
      reason: String(parsed.reason || (verified ? 'Đạt tiêu chí hình ảnh và âm thanh.' : 'Không đạt tiêu chí chủ đề hoặc hội thoại.')).trim(),
      method,
      checkedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      verified: false,
      matchesChannelTopic: false,
      hasStoryAndDialogue: false,
      isAdvertisementOrIrrelevant: false,
      detectedTopic: 'lỗi kiểm định',
      dialogueClarity: 'none',
      reason: `Kiểm định hình ảnh/âm thanh thất bại: ${msg.slice(0, 140)}`,
      method: 'fallback_blocked',
      checkedAt,
    };
  } finally {
    cleanup();
  }
}

