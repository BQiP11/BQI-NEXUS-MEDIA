import crypto from 'crypto';
import { execFile } from 'child_process';
import fs from 'fs';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import path from 'path';
import { promisify } from 'util';
import type { DialogueCue, VoiceDictionaryEntry, VoiceProfileId } from '../src/types/nexus.ts';
import {
  stripAllSpeakerLabels,
  stripInaudibleMarkersForTTS,
  synthesizeVietnameseSpeech,
} from './geminiService.ts';
import { AUDIO_DIR, nexusStorage } from './storage.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: readonly string[],
  opts?: { timeout?: number; maxBuffer?: number },
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 240_000,
    ...(opts || {}),
  });

export interface TTSProviderStatus {
  id: string;
  name: string;
  available: boolean;
  costTier: 'free' | 'open_source';
}

const geminiModelCooldownUntil = new Map<string, number>();

export function isGeminiModelInCooldown(modelId: string): boolean {
  return Date.now() < (geminiModelCooldownUntil.get(modelId) ?? 0);
}

export function setGeminiModelCooldown(modelId: string, durationMs = 10 * 60_000): void {
  geminiModelCooldownUntil.set(modelId, Date.now() + durationMs);
}

export function listAvailableTTSProviders(): TTSProviderStatus[] {
  const state = nexusStorage.getState();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  const ttsQuotaOk = state.quota.ttsCharactersToday < state.quota.ttsDailyFreeLimit;
  const openSourceEndpoint = Boolean(process.env.OPEN_SOURCE_TTS_ENDPOINT?.trim());

  return [
    {
      id: 'gemini_flash_lite_tts',
      name: 'Gemini 3.8 Flash Lite TTS (Miễn phí)',
      available: hasGemini && ttsQuotaOk && !isGeminiModelInCooldown('gemini-3.8-flash-lite-tts'),
      costTier: 'free',
    },
    {
      id: 'gemini_flash_tts',
      name: 'Gemini 3.8 Flash TTS (Dự phòng chất lượng cao)',
      available: hasGemini && ttsQuotaOk && !isGeminiModelInCooldown('gemini-3.8-flash-tts'),
      costTier: 'free',
    },
    {
      id: 'edge_neural_vi_tts',
      name: 'Edge Neural Vietnamese TTS (Hoài My & Nam Minh — Tự nhiên như người thật)',
      available: true,
      costTier: 'free',
    },
    {
      id: 'opensource_http_tts',
      name: 'Self-Hosted Open-Source TTS Adapter',
      available: openSourceEndpoint,
      costTier: 'open_source',
    },
    {
      id: 'google_translate_vi_tts',
      name: 'Free Zero-Cost Vietnamese TTS (Emergency Fallback)',
      available: true,
      costTier: 'free',
    },
  ];
}

export function applyPronunciationDictionary(
  text: string,
  dictionary: VoiceDictionaryEntry[],
): string {
  let result = text;
  for (const entry of dictionary) {
    if (!entry.zhTerm.trim() || !entry.viPronunciation.trim()) continue;
    result = result.split(entry.zhTerm).join(entry.viPronunciation);
  }
  return result.replace(/\s{2,}/g, ' ').trim();
}

export interface VoiceAudioHealthReport {
  valid: boolean;
  durationSec: number;
  meanVolumeDb: number;
  maxVolumeDb: number;
  issue?: string;
}

function getMinimumExpectedDurationSec(expectedText?: string): number {
  const len = (expectedText || '').replace(/\s+/g, ' ').trim().length;
  if (len === 0) return 0.5;
  if (len <= 10) return 0.08;
  if (len <= 24) return 0.30;
  if (len <= 60) return 0.75;
  return 1.2;
}

export async function inspectGeneratedWavAudio(
  wavPath: string,
  expectedText?: string,
): Promise<VoiceAudioHealthReport> {
  if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size < 1000) {
    return {
      valid: false,
      durationSec: 0,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      issue: 'Generated WAV track is missing or abnormally small.',
    };
  }

  let durationSec = 0;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      wavPath,
    ]);
    durationSec = Number.parseFloat(stdout.trim()) || 0;
  } catch {
    return {
      valid: false,
      durationSec: 0,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      issue: 'ffprobe failed to parse WAV audio header.',
    };
  }

  const minExpectedDur = getMinimumExpectedDurationSec(expectedText);
  if (durationSec < minExpectedDur) {
    return {
      valid: false,
      durationSec,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      issue: `Audio duration too short (${durationSec.toFixed(2)}s < ${minExpectedDur.toFixed(2)}s).`,
    };
  }

  let meanVolumeDb = -22;
  let maxVolumeDb = -2;
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-i',
      wavPath,
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ]);
    const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
    if (meanMatch) meanVolumeDb = Number.parseFloat(meanMatch[1]);
    if (maxMatch) maxVolumeDb = Number.parseFloat(maxMatch[1]);
  } catch {
    // Non-fatal if volumedetect fails on odd header
  }

  if (meanVolumeDb < -60) {
    return {
      valid: false,
      durationSec,
      meanVolumeDb,
      maxVolumeDb,
      issue: `Narration audio near-silent (${meanVolumeDb} dB).`,
    };
  }
  if (maxVolumeDb > -0.05) {
    return {
      valid: false,
      durationSec,
      meanVolumeDb,
      maxVolumeDb,
      issue: `Narration audio peak clipping detected (${maxVolumeDb} dB).`,
    };
  }

  return {
    valid: true,
    durationSec,
    meanVolumeDb,
    maxVolumeDb,
  };
}

async function masterVoiceoverWav(filePath: string, voiceProfile: VoiceProfileId): Promise<boolean> {
  const warmthByProfile: Partial<Record<VoiceProfileId, string>> = {
    cinematic: 'highpass=f=68,equalizer=f=180:width_type=o:width=1.2:g=1.8,equalizer=f=3000:width_type=o:width=1.4:g=1.2',
    male_narrative: 'highpass=f=72,equalizer=f=200:width_type=o:width=1.2:g=1.4,equalizer=f=3200:width_type=o:width=1.4:g=1.4',
    storytelling: 'highpass=f=75,equalizer=f=220:width_type=o:width=1.2:g=1.2,equalizer=f=3300:width_type=o:width=1.5:g=1.5',
    female_narrative: 'highpass=f=90,equalizer=f=280:width_type=o:width=1.2:g=1.0,equalizer=f=3600:width_type=o:width=1.5:g=1.5',
    emotional: 'highpass=f=80,equalizer=f=260:width_type=o:width=1.2:g=1.5,equalizer=f=3100:width_type=o:width=1.5:g=1.0',
    comedic: 'highpass=f=85,equalizer=f=260:width_type=o:width=1.2:g=0.8,equalizer=f=3500:width_type=o:width=1.4:g=1.8',
    youthful: 'highpass=f=88,equalizer=f=260:width_type=o:width=1.2:g=0.8,equalizer=f=3600:width_type=o:width=1.4:g=1.8',
  };
  const eq = warmthByProfile[voiceProfile] || 'highpass=f=75,equalizer=f=220:width_type=o:width=1.2:g=1.2,equalizer=f=3200:width_type=o:width=1.5:g=1.4';
  const af = `${eq},acompressor=threshold=-20dB:ratio=2.4:attack=10:release=120:makeup=1.5,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.90:level=disabled`;
  const tmpOut = `${filePath}.master.wav`;
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      filePath,
      '-af',
      af,
      '-ar',
      '24000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      tmpOut,
    ]);
    if (fs.existsSync(tmpOut) && fs.statSync(tmpOut).size >= 1000) {
      fs.renameSync(tmpOut, filePath);
      return true;
    }
  } catch {
    // Non-fatal: keep original WAV
  } finally {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // Ignore temp cleanup
      }
    }
  }
  return false;
}

function splitVietnameseSpeechChunks(text: string, maxChars = 160): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const rawSentences = cleaned
    .split(/(?<=[.!?;:\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const pushWordSplit = (segment: string) => {
    const words = segment.split(' ').filter(Boolean);
    let buf = '';
    for (const w of words) {
      if (buf && buf.length + 1 + w.length > maxChars) {
        chunks.push(buf);
        buf = w;
      } else {
        buf = buf ? `${buf} ${w}` : w;
      }
    }
    if (buf) chunks.push(buf);
  };

  for (const sentence of rawSentences) {
    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      const subParts = sentence.split(/,\s+/).filter(Boolean);
      for (const part of subParts) {
        if (part.length > maxChars) {
          pushWordSplit(part);
        } else if (current && current.length + 2 + part.length <= maxChars) {
          current = `${current}, ${part}`;
        } else {
          if (current) chunks.push(current);
          current = part;
        }
      }
    } else if (current && current.length + 1 + sentence.length <= maxChars) {
      current = `${current} ${sentence}`;
    } else {
      if (current) chunks.push(current);
      current = sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [cleaned.slice(0, maxChars)];
}

export function sanitizeNarrationTextForTTS(text: string): string {
  return stripInaudibleMarkersForTTS(stripAllSpeakerLabels(text))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[^\s#]+/g, ' ')
    .replace(/[*_`~<>]/g, ' ')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/\.{3,}/g, '… ')
    .replace(/([!?])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function createSilentWavTrack(
  outputBasename: string,
  durationSec: number,
): Promise<{
  filePath: string;
  publicUrl: string;
  byteLength: number;
  providerUsed: string;
  healedRegeneration: boolean;
  audioHealth: VoiceAudioHealthReport;
}> {
  const safeDur = Math.max(1, Number((durationSec || 6).toFixed(2)));
  const filename = `${outputBasename}.wav`;
  const filePath = path.join(AUDIO_DIR, filename);
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=24000:cl=mono',
    '-t',
    String(safeDur),
    '-c:a',
    'pcm_s16le',
    filePath,
  ]);
  const byteLength = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  return {
    filePath,
    publicUrl: `/api/media/audio/${filename}`,
    byteLength,
    providerUsed: 'no_speech_silent_track',
    healedRegeneration: false,
    audioHealth: {
      valid: true,
      durationSec: safeDur,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
    },
  };
}

function escapeXmlForSsml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function resolveEdgeVietnameseVoice(
  voiceProfile: VoiceProfileId,
  genderOverride?: 'male' | 'female' | 'narrator',
): 'vi-VN-HoaiMyNeural' | 'vi-VN-NamMinhNeural' {
  if (genderOverride === 'female') return 'vi-VN-HoaiMyNeural';
  if (genderOverride === 'male') return 'vi-VN-NamMinhNeural';
  if (voiceProfile === 'female_narrative' || voiceProfile === 'emotional' || voiceProfile === 'youthful') {
    return 'vi-VN-HoaiMyNeural';
  }
  return 'vi-VN-NamMinhNeural';
}

let lastEdgeCallAt = 0;

async function synthesizeEdgeNeuralChunkToMp3(
  voiceName: 'vi-VN-HoaiMyNeural' | 'vi-VN-NamMinhNeural',
  text: string,
): Promise<Buffer> {
  const safeText = escapeXmlForSsml(text.trim());
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const sinceLast = Date.now() - lastEdgeCallAt;
    const minSpacingMs = attempt === 1 ? 1500 : 1200 * attempt;
    if (sinceLast < minSpacingMs) {
      await new Promise((r) => setTimeout(r, minSpacingMs - sinceLast));
    }
    lastEdgeCallAt = Date.now();
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(safeText);
      const buf = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => {
          reject(new Error('Edge Neural TTS timed out'));
        }, 18_000);
        audioStream.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
        audioStream.on('end', () => {
          clearTimeout(timer);
          resolve(Buffer.concat(chunks));
        });
        audioStream.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      if (buf.byteLength < 512) {
        throw new Error(`Edge Neural TTS returned tiny audio (${buf.byteLength} bytes)`);
      }
      return buf;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore socket cleanup error
      }
    }
  }
  throw lastErr || new Error('Edge Neural Vietnamese TTS failed after retries.');
}

async function synthesizeViaEdgeNeuralViTts(input: {
  text: string;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
  genderOverride?: 'male' | 'female' | 'narrator';
}): Promise<{ filePath: string; publicUrl: string; byteLength: number }> {
  const cleanedText = sanitizeNarrationTextForTTS(input.text);
  const voiceName = resolveEdgeVietnameseVoice(input.voiceProfile, input.genderOverride);
  const cacheHash = crypto
    .createHash('sha1')
    .update(`edge_vi_v1:${voiceName}:${input.voiceProfile}:${cleanedText}`)
    .digest('hex');
  const cachePath = path.join(AUDIO_DIR, `cache_edge_${cacheHash}.wav`);
  const filename = `${input.outputBasename}.wav`;
  const filePath = path.join(AUDIO_DIR, filename);

  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 1500) {
    fs.copyFileSync(cachePath, filePath);
    return {
      filePath,
      publicUrl: `/api/media/audio/${filename}`,
      byteLength: fs.statSync(filePath).size,
    };
  }

  const chunks = splitVietnameseSpeechChunks(cleanedText, 420);
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmpMp3s: string[] = [];

  try {
    for (let i = 0; i < chunks.length; i += 1) {
      if (i > 0) await new Promise((r) => setTimeout(r, 320));
      const mp3Buf = await synthesizeEdgeNeuralChunkToMp3(voiceName, chunks[i]);
      const mp3Path = path.join('/tmp', `edge_${stamp}_${i}.mp3`);
      fs.writeFileSync(mp3Path, mp3Buf);
      tmpMp3s.push(mp3Path);
    }

    const args: string[] = ['-y'];
    for (const f of tmpMp3s) {
      args.push('-i', f);
    }

    const filterParts: string[] = [];
    const concatRefs: string[] = [];
    for (let i = 0; i < tmpMp3s.length; i += 1) {
      const pauseSec = i < tmpMp3s.length - 1 ? 0.24 : 0.08;
      filterParts.push(
        `[${i}:a]aresample=24000,aformat=channel_layouts=mono,apad=pad_dur=${pauseSec}[seg${i}]`,
      );
      concatRefs.push(`[seg${i}]`);
    }

    const filterGraph =
      tmpMp3s.length > 1
        ? `${filterParts.join(';')};${concatRefs.join('')}concat=n=${tmpMp3s.length}:v=0:a=1[outa]`
        : `${filterParts[0]};[seg0]anull[outa]`;

    args.push(
      '-filter_complex',
      filterGraph,
      '-map',
      '[outa]',
      '-ar',
      '24000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      filePath,
    );

    await execFileAsync('ffmpeg', args);
    await masterVoiceoverWav(filePath, input.voiceProfile);

    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 1000) {
      throw new Error('Failed to assemble WAV from Edge Neural Vietnamese TTS.');
    }
    try {
      fs.copyFileSync(filePath, cachePath);
    } catch {
      // Non-fatal cache error
    }

    return {
      filePath,
      publicUrl: `/api/media/audio/${filename}`,
      byteLength: fs.statSync(filePath).size,
    };
  } finally {
    for (const f of tmpMp3s) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // Ignore temp cleanup
        }
      }
    }
  }
}

function getPauseSecondsForChunk(chunk: string): number {
  const trimmed = chunk.trim();
  if (/[…?!]$/.test(trimmed)) return 0.38;
  if (/[.;:]$/.test(trimmed)) return 0.28;
  if (/,$/.test(trimmed)) return 0.14;
  return 0.18;
}

async function synthesizeViaGoogleTranslateViTts(input: {
  text: string;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
}): Promise<{ filePath: string; publicUrl: string; byteLength: number }> {
  const cleanedText = sanitizeNarrationTextForTTS(input.text);
  const cacheHash = crypto
    .createHash('sha1')
    .update(`gtts_vi_v3:${input.voiceProfile}:${cleanedText}`)
    .digest('hex');
  const cachePath = path.join(AUDIO_DIR, `cache_gtts_${cacheHash}.wav`);
  const filename = `${input.outputBasename}.wav`;
  const filePath = path.join(AUDIO_DIR, filename);

  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 1500) {
    fs.copyFileSync(cachePath, filePath);
    return {
      filePath,
      publicUrl: `/api/media/audio/${filename}`,
      byteLength: fs.statSync(filePath).size,
    };
  }

  const chunks = splitVietnameseSpeechChunks(cleanedText, 160);
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmpFiles: string[] = [];

  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunks[i])}&tl=vi&client=tw-ob`;
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        throw new Error(`Free Google Translate TTS returned HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 256) {
        throw new Error(`Free Google Translate TTS returned empty audio (${buf.byteLength} bytes)`);
      }
      const head = buf.subarray(0, 128).toString('utf-8').toLowerCase();
      if (head.includes('<!doctype') || head.includes('<html')) {
        throw new Error('Free Google Translate TTS returned HTML instead of MP3 audio.');
      }
      const mp3Path = path.join('/tmp', `gtts_${stamp}_${i}.mp3`);
      fs.writeFileSync(mp3Path, buf);
      tmpFiles.push(mp3Path);
    }

    const profileTuning: Partial<Record<VoiceProfileId, { tempo: number; pitch: number; eq: string }>> = {
      youthful: { tempo: 1.04, pitch: 1.01, eq: 'highpass=f=88,equalizer=f=3600:width_type=o:width=1.4:g=1.6' },
      comedic: { tempo: 1.03, pitch: 1.008, eq: 'highpass=f=85,equalizer=f=3500:width_type=o:width=1.4:g=1.5' },
      cinematic: { tempo: 0.96, pitch: 0.985, eq: 'highpass=f=68,equalizer=f=180:width_type=o:width=1.2:g=2.0,equalizer=f=3000:width_type=o:width=1.5:g=1.2' },
      emotional: { tempo: 0.95, pitch: 0.992, eq: 'highpass=f=80,equalizer=f=260:width_type=o:width=1.2:g=1.5,equalizer=f=3100:width_type=o:width=1.5:g=0.9' },
      male_narrative: { tempo: 0.99, pitch: 0.988, eq: 'highpass=f=72,equalizer=f=200:width_type=o:width=1.2:g=1.6,equalizer=f=3200:width_type=o:width=1.5:g=1.2' },
      female_narrative: { tempo: 1.0, pitch: 1.008, eq: 'highpass=f=90,equalizer=f=280:width_type=o:width=1.2:g=1.0,equalizer=f=3600:width_type=o:width=1.5:g=1.3' },
      storytelling: { tempo: 0.98, pitch: 0.995, eq: 'highpass=f=75,equalizer=f=220:width_type=o:width=1.2:g=1.3,equalizer=f=3300:width_type=o:width=1.5:g=1.3' },
    };
    const tuning = profileTuning[input.voiceProfile] ?? { tempo: 1.0, pitch: 1.0, eq: 'highpass=f=75,equalizer=f=220:width_type=o:width=1.2:g=1.2' };
    const compensatedTempo = Math.max(0.5, Math.min(2.0, Number((tuning.tempo / tuning.pitch).toFixed(3))));
    const pitchFilter =
      Math.abs(tuning.pitch - 1.0) > 0.004
        ? `asetrate=${Math.round(24000 * tuning.pitch)},aresample=24000,atempo=${compensatedTempo}`
        : `atempo=${tuning.tempo.toFixed(3)}`;

    const args: string[] = ['-y'];
    for (const f of tmpFiles) {
      args.push('-i', f);
    }

    const filterParts: string[] = [];
    const concatRefs: string[] = [];
    for (let i = 0; i < tmpFiles.length; i += 1) {
      const pauseSec = i < tmpFiles.length - 1 ? getPauseSecondsForChunk(chunks[i]) : 0.1;
      filterParts.push(
        `[${i}:a]aresample=24000,aformat=channel_layouts=mono,afade=t=in:st=0:d=0.015,apad=pad_dur=${pauseSec}[seg${i}]`,
      );
      concatRefs.push(`[seg${i}]`);
    }

    const masterChain = `${pitchFilter},${tuning.eq},acompressor=threshold=-20dB:ratio=2.4:attack=10:release=120:makeup=1.5,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.90:level=disabled`;
    const filterGraph =
      tmpFiles.length > 1
        ? `${filterParts.join(';')};${concatRefs.join('')}concat=n=${tmpFiles.length}:v=0:a=1[joined];[joined]${masterChain}[outa]`
        : `${filterParts[0]};[seg0]${masterChain}[outa]`;

    args.push(
      '-filter_complex',
      filterGraph,
      '-map',
      '[outa]',
      '-ar',
      '24000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      filePath,
    );

    await execFileAsync('ffmpeg', args);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 1000) {
      throw new Error('Failed to assemble WAV from free Vietnamese TTS chunks.');
    }

    try {
      fs.copyFileSync(filePath, cachePath);
    } catch {
      // Cache write failure is non-fatal
    }

    return {
      filePath,
      publicUrl: `/api/media/audio/${filename}`,
      byteLength: fs.statSync(filePath).size,
    };
  } finally {
    for (const f of tmpFiles) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // Ignore temp cleanup
        }
      }
    }
  }
}

async function synthesizeViaOpenSourceHttp(input: {
  text: string;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
}): Promise<{ filePath: string; publicUrl: string; byteLength: number }> {
  const endpoint = process.env.OPEN_SOURCE_TTS_ENDPOINT?.trim();
  if (!endpoint) {
    throw new Error('OPEN_SOURCE_TTS_ENDPOINT is not configured.');
  }
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: input.text,
      language: 'vi',
      voiceProfile: input.voiceProfile,
    }),
  });
  if (!res.ok) {
    throw new Error(`Open-Source TTS endpoint returned HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const filename = `${input.outputBasename}.wav`;
  const filePath = path.join(AUDIO_DIR, filename);
  fs.writeFileSync(filePath, buf);
  return {
    filePath,
    publicUrl: `/api/media/audio/${filename}`,
    byteLength: buf.byteLength,
  };
}

function isGeminiTtsRateLimitError(msg: string): boolean {
  const low = msg.toLowerCase();
  return low.includes('429') || low.includes('rate limit') || low.includes('quota') || low.includes('exceeded');
}

function parseGeminiRetryAfterMs(msg: string): number {
  const hMatch = msg.match(/retry in\s*(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (hMatch && (hMatch[1] || hMatch[2] || hMatch[3])) {
    const hours = Number(hMatch[1] || 0);
    const mins = Number(hMatch[2] || 0);
    const secs = Number(hMatch[3] || 0);
    const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
    if (totalMs > 0) {
      return Math.max(10 * 60_000, Math.min(6 * 3600_000, totalMs));
    }
  }
  return 15 * 60_000;
}

export async function synthesizeWithProviderFailover(input: {
  text: string;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
  emotionNote?: string;
  genderOverride?: 'male' | 'female' | 'narrator';
  allowSilentIfEmpty?: boolean;
  targetDurationSec?: number;
}): Promise<{
  filePath: string;
  publicUrl: string;
  byteLength: number;
  providerUsed: string;
  healedRegeneration: boolean;
  audioHealth: VoiceAudioHealthReport;
}> {
  const state = nexusStorage.getState();
  const normalizedText = sanitizeNarrationTextForTTS(
    applyPronunciationDictionary(input.text, state.voiceDictionary || []),
  );
  if (!normalizedText) {
    if (input.allowSilentIfEmpty) {
      return createSilentWavTrack(input.outputBasename, input.targetDurationSec || 6);
    }
    throw new Error('Không có lời thoại rõ ràng để đọc TTS (chỉ chứa nhãn [KHÔNG NGHE RÕ] hoặc trống).');
  }
  const textToSpeak = normalizedText;

  const attemptOrder: Array<{
    id: string;
    isGemini?: boolean;
    geminiModelId?: string;
    cacheKey?: string;
    run: () => Promise<{ filePath: string; publicUrl: string; byteLength: number }>;
  }> = [];

  for (const modelId of ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const) {
    const adapterId = modelId === 'gemini-3.8-flash-lite-tts' ? 'gemini_flash_lite_tts' : 'gemini_flash_tts';
    const hash = crypto
      .createHash('sha1')
      .update(`gem_tts_v1:${modelId}:${input.voiceProfile}:${input.emotionNote || ''}:${textToSpeak}`)
      .digest('hex');
    const cachePath = path.join(AUDIO_DIR, `cache_gem_${hash}.wav`);
    const hasCached = fs.existsSync(cachePath) && fs.statSync(cachePath).size > 1000;

    if (hasCached || !isGeminiModelInCooldown(modelId)) {
      attemptOrder.push({
        id: adapterId,
        isGemini: true,
        geminiModelId: modelId,
        cacheKey: cachePath,
        run: async () => {
          if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 1000) {
            const filename = `${input.outputBasename}.wav`;
            const filePath = path.join(AUDIO_DIR, filename);
            fs.copyFileSync(cachePath, filePath);
            return {
              filePath,
              publicUrl: `/api/media/audio/${filename}`,
              byteLength: fs.statSync(filePath).size,
            };
          }
          const created = await synthesizeVietnameseSpeech({
            text: textToSpeak,
            voiceProfile: input.voiceProfile,
            outputBasename: input.outputBasename,
            emotionNote: input.emotionNote,
            ttsModelOverride: modelId,
          });
          await masterVoiceoverWav(created.filePath, input.voiceProfile);
          created.byteLength = fs.statSync(created.filePath).size;
          try {
            fs.copyFileSync(created.filePath, cachePath);
          } catch {
            // Non-fatal cache save failure
          }
          return created;
        },
      });
    }
  }

  // Tier 2: Human-sounding Microsoft Edge Neural Vietnamese TTS (HoaiMyNeural / NamMinhNeural)
  attemptOrder.push({
    id: 'edge_neural_vi_tts',
    run: () =>
      synthesizeViaEdgeNeuralViTts({
        text: textToSpeak,
        voiceProfile: input.voiceProfile,
        outputBasename: input.outputBasename,
        genderOverride: input.genderOverride,
      }),
  });

  if (process.env.OPEN_SOURCE_TTS_ENDPOINT?.trim()) {
    attemptOrder.push({
      id: 'opensource_http_tts',
      run: () =>
        synthesizeViaOpenSourceHttp({
          text: textToSpeak,
          voiceProfile: input.voiceProfile,
          outputBasename: input.outputBasename,
        }),
    });
  }

  attemptOrder.push({
    id: 'google_translate_vi_tts',
    run: () =>
      synthesizeViaGoogleTranslateViTts({
        text: textToSpeak,
        voiceProfile: input.voiceProfile,
        outputBasename: input.outputBasename,
      }),
  });

  const errors: string[] = [];
  for (const adapter of attemptOrder) {
    const cacheExists = Boolean(adapter.cacheKey && fs.existsSync(adapter.cacheKey) && fs.statSync(adapter.cacheKey).size > 1000);
    if (!cacheExists && adapter.isGemini && adapter.geminiModelId && isGeminiModelInCooldown(adapter.geminiModelId)) {
      errors.push(`${adapter.id}: đang tạm nghỉ do hết hạn mức tạm thời`);
      continue;
    }
    try {
      let out = await adapter.run();
      let health = await inspectGeneratedWavAudio(out.filePath, textToSpeak);
      let healedRegeneration = false;

      if (!health.valid && health.maxVolumeDb > -0.05 && health.meanVolumeDb >= -60) {
        const mastered = await masterVoiceoverWav(out.filePath, input.voiceProfile);
        if (mastered) {
          out.byteLength = fs.statSync(out.filePath).size;
          health = await inspectGeneratedWavAudio(out.filePath, textToSpeak);
        }
      }

      if (!health.valid && !cacheExists && !adapter.isGemini) {
        nexusStorage.appendLog({
          level: 'warn',
          code: 'TTS_SEGMENT_REGENERATE',
          agent: 'Translation & Voice',
          message: `Audio anomaly on ${adapter.id} (${health.issue}). Auto-regenerating segment...`,
        });
        out = await adapter.run();
        health = await inspectGeneratedWavAudio(out.filePath, textToSpeak);
        healedRegeneration = health.valid;
        if (healedRegeneration) {
          state.quota.autoHealedCount += 1;
          nexusStorage.save();
        }
      }

      if (health.valid) {
        return {
          ...out,
          providerUsed: adapter.id,
          healedRegeneration,
          audioHealth: health,
        };
      }
      errors.push(`${adapter.id}: ${health.issue}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (adapter.isGemini && adapter.geminiModelId && isGeminiTtsRateLimitError(msg)) {
        const cooldownMs = parseGeminiRetryAfterMs(msg);
        setGeminiModelCooldown(adapter.geminiModelId, cooldownMs);
        nexusStorage.appendLog({
          level: 'warn',
          code: 'GEMINI_TTS_RATE_LIMIT_FAILOVER',
          agent: 'Phòng Dịch Thuật & Giọng Đọc',
          message: `Model ${adapter.geminiModelId} tạm chạm hạn mức (${msg.slice(0, 120)}). Tạm nghỉ ${Math.round(cooldownMs / 60_000)} phút và chuyển sang giọng kế tiếp.`,
        });
      }
      errors.push(`${adapter.id}: ${msg}`);
    }
  }

  throw new Error(`All TTS adapters failed: ${errors.join(' | ')}`);
}

interface GroupedTurn {
  startSec: number;
  endSec: number;
  gender: 'male' | 'female' | 'narrator';
  text: string;
}

function groupDialogueCuesIntoTurns(cues: DialogueCue[]): GroupedTurn[] {
  const sorted = [...cues]
    .filter((c) => c.text && c.text.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  const turns: GroupedTurn[] = [];
  for (const cue of sorted) {
    const clean = sanitizeNarrationTextForTTS(cue.text);
    if (!clean) continue;
    const prev = turns[turns.length - 1];
    if (
      prev &&
      prev.gender === cue.gender &&
      cue.startSec - prev.endSec <= 1.6 &&
      prev.text.length + clean.length <= 280
    ) {
      const needsPunct = !/[.!?…,:;]$/.test(prev.text);
      prev.text = `${prev.text}${needsPunct ? '.' : ''} ${clean}`;
      prev.endSec = Math.max(prev.endSec, cue.endSec);
    } else {
      turns.push({
        startSec: Math.max(0, cue.startSec),
        endSec: Math.max(cue.startSec + 0.6, cue.endSec),
        gender: cue.gender || 'narrator',
        text: clean,
      });
    }
  }
  return turns;
}

export async function synthesizeTimestampedDialogueTrack(input: {
  cues: DialogueCue[];
  targetDurationSec: number;
  voiceProfile: VoiceProfileId;
  outputBasename: string;
  emotionNote?: string;
}): Promise<{
  filePath: string;
  publicUrl: string;
  byteLength: number;
  providerUsed: string;
  healedRegeneration: boolean;
  audioHealth: VoiceAudioHealthReport;
}> {
  const turns = groupDialogueCuesIntoTurns(input.cues);
  const safeTargetDur = Math.max(3, Number(input.targetDurationSec.toFixed(2)));

  // Zero speakable turns (e.g. [NO_SPEECH] or every cue is [KHÔNG NGHE RÕ]) -> clean silent WAV, never fabricate speech!
  if (turns.length === 0) {
    return createSilentWavTrack(input.outputBasename, safeTargetDur);
  }

  if (turns.length === 1 && turns[0].startSec <= 0.8) {
    return synthesizeWithProviderFailover({
      text: turns[0].text,
      voiceProfile: input.voiceProfile,
      outputBasename: input.outputBasename,
      emotionNote: input.emotionNote,
      genderOverride: turns[0].gender,
      allowSilentIfEmpty: true,
      targetDurationSec: safeTargetDur,
    });
  }

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmpTurnFiles: Array<{ path: string; startMs: number; speedRatio: number }> = [];
  const providersUsed = new Set<string>();
  let anyHealed = false;

  try {
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i];
      if (i > 0) await new Promise((r) => setTimeout(r, 250));

      const turnBase = `turn_${stamp}_${i}`;
      const synth = await synthesizeWithProviderFailover({
        text: turn.text,
        voiceProfile: input.voiceProfile,
        outputBasename: turnBase,
        emotionNote: input.emotionNote,
        genderOverride: turn.gender,
      });
      providersUsed.add(synth.providerUsed);
      if (synth.healedRegeneration) anyHealed = true;

      const rawDur = synth.audioHealth.durationSec || 1;
      const nextTurnStart = i < turns.length - 1 ? turns[i + 1].startSec : safeTargetDur;
      const maxWindowSec = Math.max(0.8, nextTurnStart - turn.startSec - 0.12);

      // Gentle speed-up capped at 1.28x so voices stay realistic and never sound chipmunk
      let speedRatio = 1.0;
      if (rawDur > maxWindowSec) {
        speedRatio = Math.min(1.28, rawDur / maxWindowSec);
      }

      const placedStartSec = Math.max(0, Math.min(safeTargetDur - 0.5, turn.startSec));
      tmpTurnFiles.push({
        path: synth.filePath,
        startMs: Math.round(placedStartSec * 1000),
        speedRatio: Number(speedRatio.toFixed(3)),
      });
    }

    const filename = `${input.outputBasename}.wav`;
    const outPath = path.join(AUDIO_DIR, filename);

    const args: string[] = ['-y'];
    for (const t of tmpTurnFiles) {
      args.push('-i', t.path);
    }

    const filterParts: string[] = [];
    const mixInputs: string[] = [];
    for (let i = 0; i < tmpTurnFiles.length; i += 1) {
      const t = tmpTurnFiles[i];
      const tempoPart = t.speedRatio > 1.02 ? `atempo=${t.speedRatio},` : '';
      const delayPart = t.startMs > 0 ? `adelay=${t.startMs}|${t.startMs},` : '';
      filterParts.push(
        `[${i}:a]aresample=24000,aformat=channel_layouts=mono,${tempoPart}${delayPart}volume=1.0[t${i}]`,
      );
      mixInputs.push(`[t${i}]`);
    }

    const filterGraph = `${filterParts.join(';')};${mixInputs.join('')}amix=inputs=${tmpTurnFiles.length}:normalize=0:dropout_transition=0,highpass=f=68,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.90:level=disabled,apad=whole_dur=${safeTargetDur},atrim=0:${safeTargetDur}[outa]`;

    args.push(
      '-filter_complex',
      filterGraph,
      '-map',
      '[outa]',
      '-ar',
      '24000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      outPath,
    );

    await execFileAsync('ffmpeg', args);
    const health = await inspectGeneratedWavAudio(outPath, turns.map((t) => t.text).join(' '));
    if (!health.valid) {
      throw new Error(`Timestamped dubbing track failed health check: ${health.issue}`);
    }

    const primaryProvider =
      providersUsed.size === 1
        ? `${[...providersUsed][0]}_multiturn`
        : `${[...providersUsed].join('+')}_multiturn`;

    return {
      filePath: outPath,
      publicUrl: `/api/media/audio/${filename}`,
      byteLength: fs.statSync(outPath).size,
      providerUsed: primaryProvider,
      healedRegeneration: anyHealed,
      audioHealth: health,
    };
  } finally {
    for (const t of tmpTurnFiles) {
      if (fs.existsSync(t.path)) {
        try {
          fs.unlinkSync(t.path);
        } catch {
          // Ignore temp turn cleanup error
        }
      }
    }
  }
}
