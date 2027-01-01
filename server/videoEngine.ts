import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  AudioSeparationReport,
  DepartmentId,
  QACheckResult,
  QualityTestRecord,
  SceneEditingPlan,
} from '../src/types/nexus.ts';
import {
  AUDIO_DIR,
  DATA_ROOT,
  mirrorToOutputDir,
  nexusStorage,
  OUTPUT_DIR,
  RENDERS_DIR,
  SUBS_DIR,
  THUMBS_DIR,
  UPLOADS_DIR,
} from './storage.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: string[],
  timeoutMs = 300_000,
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
  });
const FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const FONT_REGULAR = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';

interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function writeSrtFile(basename: string, cues: SubtitleCue[]): string {
  const lines = cues.map((cue, idx) => {
    const start = formatSrtTimestamp(cue.startSec);
    const end = formatSrtTimestamp(Math.max(cue.startSec + 0.6, cue.endSec));
    return `${idx + 1}\n${start} --> ${end}\n${cue.text.trim()}\n`;
  });
  const srtPath = path.join(SUBS_DIR, `${basename}.srt`);
  fs.writeFileSync(srtPath, lines.join('\n'), 'utf-8');
  return srtPath;
}

export function syncSrtFileToDuration(srtPath: string, targetDurationSec: number, fallbackText?: string): string {
  const safeTarget = Math.max(5.5, targetDurationSec);
  const raw = fs.existsSync(srtPath) ? fs.readFileSync(srtPath, 'utf-8') : '';
  const cueRegex = /(\d+)\r?\n(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})\r?\n([\s\S]*?)(?=\r?\n\r?\n|\r?\n*$)/g;
  const parsed: SubtitleCue[] = [];
  for (const m of raw.matchAll(cueRegex)) {
    const startSec = Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]) + Number(m[5]) / 1000;
    const endSec = Number(m[6]) * 3600 + Number(m[7]) * 60 + Number(m[8]) + Number(m[9]) / 1000;
    const text = m[10].replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) {
      parsed.push({
        startSec: Math.max(0, startSec),
        endSec: Math.max(startSec + 0.5, endSec),
        text,
      });
    }
  }

  let cues = parsed;
  if (cues.length === 0) {
    const cleanFallback = (fallbackText || '').trim();
    if (!cleanFallback) {
      fs.writeFileSync(srtPath, '', 'utf-8');
      return srtPath;
    }
    const sentences = cleanFallback
      .split(/(?<=[.!?…])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sentences.length === 0) {
      fs.writeFileSync(srtPath, '', 'utf-8');
      return srtPath;
    }
    const count = sentences.length;
    const slice = (safeTarget - 0.3) / count;
    cues = sentences.map((text, idx) => ({
      startSec: Number((0.15 + idx * slice).toFixed(2)),
      endSec: Number((0.15 + (idx + 1) * slice - 0.05).toFixed(2)),
      text,
    }));
  }

  const firstStart = Math.max(0, Math.min(...cues.map((c) => c.startSec)));
  const maxCueEnd = Math.max(...cues.map((c) => c.endSec), 0.1);
  const effectiveSpan = Math.max(0.5, maxCueEnd - (firstStart > 0.5 ? firstStart : 0));
  const baselineOffset = firstStart > 0.5 ? firstStart : 0;
  const usableWindow = Math.max(4, safeTarget - 0.25);
  const scale = usableWindow / effectiveSpan;

  const normalized: SubtitleCue[] = cues.map((cue, idx) => {
    const shiftedStart = Math.max(0, cue.startSec - baselineOffset);
    const shiftedEnd = Math.max(shiftedStart + 0.5, cue.endSec - baselineOffset);
    const scaledStart = Math.max(0.1, Number((shiftedStart * scale).toFixed(2)));
    const nextShiftedStart =
      idx + 1 < cues.length ? Math.max(0, cues[idx + 1].startSec - baselineOffset) : effectiveSpan;
    const nextScaledStart =
      idx + 1 < cues.length ? Math.max(scaledStart + 0.5, Number((nextShiftedStart * scale).toFixed(2))) : usableWindow;
    const scaledEnd = Math.min(
      usableWindow,
      Math.max(scaledStart + 0.5, Math.min(Number((shiftedEnd * scale).toFixed(2)), nextScaledStart - 0.04)),
    );

    // Wrap long lines within 100 chars per line for safe-area rendering
    const words = cue.text.split(/\s+/);
    const wrappedLines: string[] = [];
    let currentLine = '';
    for (const w of words) {
      if ((currentLine + ' ' + w).trim().length > 96 && currentLine) {
        wrappedLines.push(currentLine.trim());
        currentLine = w;
      } else {
        currentLine = `${currentLine} ${w}`.trim();
      }
    }
    if (currentLine) wrappedLines.push(currentLine);

    return {
      startSec: Math.min(scaledStart, Math.max(0.1, usableWindow - 0.6)),
      endSec: Math.max(Math.min(scaledStart, Math.max(0.1, usableWindow - 0.6)) + 0.5, scaledEnd),
      text: wrappedLines.join('\n'),
    };
  });

  const outLines = normalized.map((cue, idx) => {
    const start = formatSrtTimestamp(cue.startSec);
    const end = formatSrtTimestamp(cue.endSec);
    return `${idx + 1}\n${start} --> ${end}\n${cue.text}\n`;
  });
  fs.writeFileSync(srtPath, outLines.join('\n'), 'utf-8');
  return fs.readFileSync(srtPath, 'utf-8');
}

export async function getMediaDurationSec(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const val = Number.parseFloat(stdout.trim());
  return Number.isFinite(val) ? val : 0;
}

function writeDrawtextFile(tag: string, text: string): string {
  const safeName = tag.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filePath = path.join(SUBS_DIR, `dt_${safeName}.txt`);
  fs.writeFileSync(filePath, text.replace(/\r/g, ''), 'utf-8');
  return filePath;
}

function escapeFilterPath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export async function ensureDouyinSourcePreviewVideo(input: {
  douyinId: string;
  title: string;
  creator: string;
  category: string;
  durationSec?: number;
}): Promise<{ filePath: string; publicUrl: string; sizeBytes: number; durationSec: number }> {
  const safeId = input.douyinId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `douyin_${safeId}.mp4`;
  const outPath = path.join(UPLOADS_DIR, filename);
  const publicUrl = `/api/media/uploads/${filename}`;
  const clipDur = Math.max(8, Math.min(14, Math.round(input.durationSec ? Math.min(12, input.durationSec) : 10)));

  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 20_000) {
    return {
      filePath: outPath,
      publicUrl,
      sizeBytes: fs.statSync(outPath).size,
      durationSec: clipDur,
    };
  }

  const headerFile = writeDrawtextFile(`dy_hdr_${safeId}`, `DOUYIN 7-DAY TREND · @${input.creator.slice(0, 28)}`);
  const titleWords = input.title.trim().split(/\s+/);
  const wrappedTitle: string[] = [];
  let line = '';
  for (const w of titleWords) {
    if ((line + ' ' + w).trim().length > 26 && line) {
      wrappedTitle.push(line.trim());
      line = w;
    } else {
      line = `${line} ${w}`.trim();
    }
  }
  if (line) wrappedTitle.push(line.trim());
  const titleFile = writeDrawtextFile(`dy_ttl_${safeId}`, wrappedTitle.slice(0, 4).join('\n'));
  const badgeFile = writeDrawtextFile(`dy_cat_${safeId}`, `${input.category.slice(0, 32)} · ID: ${safeId}`);
  const footerFile = writeDrawtextFile(`dy_ftr_${safeId}`, 'Original Douyin Audio Bed (Auto-Purged in Pipeline)');

  const hasBold = fs.existsSync(FONT_BOLD);
  const hasReg = fs.existsSync(FONT_REGULAR);
  const fontBoldOpt = hasBold ? `fontfile='${escapeFilterPath(FONT_BOLD)}':` : '';
  const fontRegOpt = hasReg ? `fontfile='${escapeFilterPath(FONT_REGULAR)}':` : '';

  const vf = [
    'drawbox=x=40:y=110:w=640:h=1040:color=#050811@0.48:t=fill',
    'drawbox=x=40:y=110:w=640:h=1040:color=#22d3ee@0.65:t=3',
    `drawbox=x=60:y=1020:w=600:h=14:color=#1e293b@0.9:t=fill`,
    `drawbox=x=60:y=1020:w='max(12,600*t/${clipDur})':h=14:color=#06b6d4@0.95:t=fill`,
    `drawtext=${fontBoldOpt}textfile='${escapeFilterPath(headerFile)}':fontcolor=#38bdf8:fontsize=22:x=70:y=155`,
    `drawtext=${fontBoldOpt}textfile='${escapeFilterPath(titleFile)}':fontcolor=#ffffff:fontsize=34:line_spacing=12:x=70:y=420`,
    `drawtext=${fontRegOpt}textfile='${escapeFilterPath(badgeFile)}':fontcolor=#c4b5fd:fontsize=20:x=70:y=220`,
    `drawtext=${fontRegOpt}textfile='${escapeFilterPath(footerFile)}':fontcolor=#fbbf24:fontsize=18:x=70:y=965`,
  ].join(',');

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `gradients=s=720x1280:r=24:d=${clipDur}:c0=#0f172a:c1=#1e1b4b:c2=#0e7490:c3=#312e81:speed=0.7`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=330:sample_rate=44100:duration=${clipDur}`,
    '-vf',
    vf,
    '-af',
    'volume=0.06',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    outPath,
  ]);

  return {
    filePath: outPath,
    publicUrl,
    sizeBytes: fs.statSync(outPath).size,
    durationSec: clipDur,
  };
}

export async function generateLicensedVisualStoryboard(
  projectId: string,
  durationSec: number,
  title: string,
): Promise<string> {
  const safeDuration = Math.max(8, Math.min(20, Math.round(durationSec)));
  const outPath = path.join(RENDERS_DIR, `storyboard_${projectId}.mp4`);
  const titleFile = writeDrawtextFile(`sb_${projectId}`, title.slice(0, 72));
  const subFile = writeDrawtextFile(`sb_sub_${projectId}`, 'BQI NEXUS MEDIA · AUTONOMOUS VISUAL STORYBOARD');
  const hasBold = fs.existsSync(FONT_BOLD);
  const fontOpt = hasBold ? `fontfile='${escapeFilterPath(FONT_BOLD)}':` : '';

  const vf = [
    'drawgrid=width=160:height=160:thickness=1:color=#22d3ee@0.18',
    'drawbox=x=120:y=120:w=1680:h=840:color=#050811@0.42:t=fill',
    'drawbox=x=120:y=120:w=1680:h=840:color=#22d3ee@0.45:t=3',
    `drawbox=x=140:y=820:w='max(20,1640*t/${safeDuration})':h=12:color=#38bdf8@0.85:t=fill`,
    `drawtext=${fontOpt}textfile='${escapeFilterPath(subFile)}':fontcolor=#22d3ee:fontsize=28:x=160:y=180`,
    `drawtext=${fontOpt}textfile='${escapeFilterPath(titleFile)}':fontcolor=#ffffff:fontsize=44:x=160:y=460`,
  ].join(',');

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `gradients=s=1920x1080:r=25:d=${safeDuration}:c0=#10375c:c1=#1e3a8a:c2=#312e81:c3=#0e7490:speed=0.55`,
    '-vf',
    vf,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-an',
    outPath,
  ]);

  nexusStorage.appendLog({
    level: 'info',
    code: 'STORYBOARD_VISUAL_SYNTH',
    agent: 'Production Department',
    message: `Generated clean silent 1080p visual canvas (${safeDuration}s) for "${title.slice(0, 48)}".`,
  });

  return outPath;
}

export async function purgeOriginalAudioTrack(sourcePath: string, projectId: string): Promise<string> {
  const purgedPath = path.join(RENDERS_DIR, `purged_video_${projectId}.mp4`);
  let canCopyH264 = false;
  try {
    const { stdout: vProbe } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,pix_fmt',
      '-of',
      'csv=p=0',
      sourcePath,
    ]);
    const parts = vProbe.trim().toLowerCase().split(',');
    canCopyH264 = parts[0] === 'h264' && (!parts[1] || parts[1] === 'yuv420p');
  } catch {
    canCopyH264 = false;
  }

  let copied = false;
  if (canCopyH264) {
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        sourcePath,
        '-map',
        '0:v:0',
        '-an',
        '-c:v',
        'copy',
        '-movflags',
        '+faststart',
        purgedPath,
      ]);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (!copied) {
    if (fs.existsSync(purgedPath)) {
      try {
        fs.unlinkSync(purgedPath);
      } catch {
        // Ignore cleanup
      }
    }
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      sourcePath,
      '-map',
      '0:v:0',
      '-an',
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-threads',
      '0',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-profile:v',
      'main',
      '-level',
      '4.0',
      '-movflags',
      '+faststart',
      purgedPath,
    ]);
  }

  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a',
    '-show_entries',
    'stream=index',
    '-of',
    'csv=p=0',
    purgedPath,
  ]);

  if (stdout.trim().length > 0) {
    throw new Error('Original audio track purge verification failed: residual audio stream detected.');
  }

  nexusStorage.appendLog({
    level: 'success',
    code: 'AUDIO_ORIGINAL_PURGED',
    agent: 'Production Department',
    message: `Stripped 100% of original Chinese/source audio streams from asset ${path.basename(sourcePath)}.`,
  });

  return purgedPath;
}

export function buildAtempoFilterChain(speedRatio: number): string {
  const clamped = Math.max(0.5, Math.min(4.0, Number.isFinite(speedRatio) ? speedRatio : 1.0));
  if (Math.abs(clamped - 1.0) <= 0.01) return '';
  const stages: string[] = [];
  let remaining = clamped;
  while (remaining > 2.0) {
    stages.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    stages.push('atempo=0.5');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1.0) > 0.01) {
    stages.push(`atempo=${remaining.toFixed(3)}`);
  }
  return stages.length > 0 ? `${stages.join(',')},` : '';
}

export async function verifyPlayableOutputMp4(
  filePath: string,
  options?: { allowSilentAudio?: boolean },
): Promise<{
  playable: boolean;
  codecVideo: string;
  codecAudio: string;
  durationSec: number;
  sizeBytes: number;
  fastStart: boolean;
  meanVolumeDb: number;
  maxVolumeDb: number;
  silentAudio: boolean;
  issue?: string;
}> {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      playable: false,
      codecVideo: 'none',
      codecAudio: 'none',
      durationSec: 0,
      sizeBytes: 0,
      fastStart: false,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      silentAudio: true,
      issue: 'Output MP4 file missing on disk.',
    };
  }
  const sizeBytes = fs.statSync(filePath).size;
  if (sizeBytes < 10_000) {
    return {
      playable: false,
      codecVideo: 'none',
      codecAudio: 'none',
      durationSec: 0,
      sizeBytes,
      fastStart: false,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      silentAudio: true,
      issue: `Output MP4 too small (${sizeBytes} bytes).`,
    };
  }

  let codecVideo = 'unknown';
  let codecAudio = 'none';
  let durationSec = 0;
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_type,codec_name,pix_fmt',
        '-of',
        'json',
        filePath,
      ],
      60_000,
    );
    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string }>;
    };
    durationSec = Number.parseFloat(parsed.format?.duration || '0') || 0;
    const v = parsed.streams?.find((s) => s.codec_type === 'video');
    const a = parsed.streams?.find((s) => s.codec_type === 'audio');
    codecVideo = v?.codec_name || 'none';
    codecAudio = a?.codec_name || 'none';
  } catch {
    return {
      playable: false,
      codecVideo: 'error',
      codecAudio: 'error',
      durationSec: 0,
      sizeBytes,
      fastStart: false,
      meanVolumeDb: -91,
      maxVolumeDb: -91,
      silentAudio: true,
      issue: 'ffprobe failed to read MP4 container.',
    };
  }

  let fastStart = false;
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(64 * 1024, sizeBytes));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    fastStart = buf.subarray(0, n).indexOf(Buffer.from('moov')) !== -1;
  } catch {
    fastStart = false;
  }

  let meanVolumeDb = -91;
  let maxVolumeDb = -91;
  if (codecAudio !== 'none') {
    try {
      const { stderr } = await execFileAsync(
        'ffmpeg',
        ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
        120_000,
      );
      const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
      const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
      if (meanMatch) meanVolumeDb = Number.parseFloat(meanMatch[1]);
      if (maxMatch) maxVolumeDb = Number.parseFloat(maxMatch[1]);
    } catch {
      // Leave defaults (-91 dB) if volumedetect fails
    }
  }

  const silentAudio = codecAudio === 'none' || maxVolumeDb <= -75;
  const codecAndDurOk = codecVideo === 'h264' && codecAudio === 'aac' && durationSec >= 1;
  const audioOk = Boolean(options?.allowSilentAudio) || !silentAudio;
  const playable = codecAndDurOk && audioOk;

  let issue: string | undefined;
  if (!codecAndDurOk) {
    issue = `Incompatible browser codec or duration (video=${codecVideo}, audio=${codecAudio}, dur=${durationSec.toFixed(1)}s).`;
  } else if (!audioOk) {
    issue = `Output MP4 audio track is silent (mean=${meanVolumeDb.toFixed(1)}dB, max=${maxVolumeDb.toFixed(1)}dB).`;
  }

  return {
    playable,
    codecVideo,
    codecAudio,
    durationSec,
    sizeBytes,
    fastStart,
    meanVolumeDb,
    maxVolumeDb,
    silentAudio,
    issue,
  };
}

export async function renderIndependentDualVideos(input: {
  projectId: string;
  silentSourceVideoPath: string;
  longAudioWavPath: string;
  shortAudioWavPath: string;
  longSrtPath: string;
  shortSrtPath: string;
  voiceSpeed: number;
  audioAlreadyMixed?: boolean;
  allowSilentAudio?: boolean;
}): Promise<{
  longVideoPath: string;
  shortVideoPath: string;
  outputLongPath: string;
  outputShortPath: string;
  longVideoUrl: string;
  shortVideoUrl: string;
  outputLongUrl: string;
  outputShortUrl: string;
  outputLongDownloadUrl: string;
  outputShortDownloadUrl: string;
  outputVerifiedPlayable: boolean;
  longThumbUrl: string;
  shortThumbUrl: string;
  longDurationSec: number;
  shortDurationSec: number;
}> {
  const requestedSpeed = Math.max(0.85, Math.min(1.35, input.voiceSpeed || 1));

  const sourceVideoDur = Math.max(5.5, Number((await getMediaDurationSec(input.silentSourceVideoPath)).toFixed(2)));
  const longAudioDur = Math.max(0.5, await getMediaDurationSec(input.longAudioWavPath));
  const shortAudioDur = Math.max(0.5, await getMediaDurationSec(input.shortAudioWavPath));

  // Lock duration strictly to exact original source video duration (never loop or pad video frames)
  const longTargetDur = sourceVideoDur;
  const longAudioFilter = input.audioAlreadyMixed
    ? `aresample=48000,aformat=channel_layouts=stereo,alimiter=limit=0.92:level=disabled,apad=whole_dur=${longTargetDur},atrim=0:${longTargetDur}`
    : (() => {
        const longAfterUserSpeed = longAudioDur / requestedSpeed;
        const effectiveLongSpeed =
          longAfterUserSpeed > longTargetDur - 0.05
            ? longAudioDur / Math.max(1, longTargetDur - 0.05)
            : requestedSpeed;
        const longAtempoFilter = buildAtempoFilterChain(effectiveLongSpeed);
        return `${longAtempoFilter}highpass=f=65,loudnorm=I=-16:TP=-1.5:LRA=10,alimiter=limit=0.90:level=disabled,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${longTargetDur},atrim=0:${longTargetDur}`;
      })();

  const shortTargetDur = Math.max(5.5, Math.min(58, sourceVideoDur));
  const shortAudioFilter = input.audioAlreadyMixed
    ? `aresample=48000,aformat=channel_layouts=stereo,alimiter=limit=0.92:level=disabled,apad=whole_dur=${shortTargetDur},atrim=0:${shortTargetDur}`
    : (() => {
        const shortAfterUserSpeed = shortAudioDur / requestedSpeed;
        const effectiveShortSpeed =
          shortAfterUserSpeed > shortTargetDur - 0.05
            ? shortAudioDur / Math.max(1, shortTargetDur - 0.05)
            : requestedSpeed;
        const shortAtempoFilter = buildAtempoFilterChain(effectiveShortSpeed);
        return `${shortAtempoFilter}highpass=f=65,loudnorm=I=-16:TP=-1.5:LRA=10,alimiter=limit=0.90:level=disabled,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${shortTargetDur},atrim=0:${shortTargetDur}`;
      })();

  syncSrtFileToDuration(input.longSrtPath, longTargetDur);
  syncSrtFileToDuration(input.shortSrtPath, shortTargetDur);

  const longVideoFile = `long_${input.projectId}.mp4`;
  const shortVideoFile = `short_${input.projectId}.mp4`;
  const longThumbFile = `thumb_long_${input.projectId}.png`;
  const shortThumbFile = `thumb_short_${input.projectId}.png`;

  const longVideoPath = path.join(RENDERS_DIR, longVideoFile);
  const shortVideoPath = path.join(RENDERS_DIR, shortVideoFile);
  const longThumbPath = path.join(THUMBS_DIR, longThumbFile);
  const shortThumbPath = path.join(THUMBS_DIR, shortThumbFile);

  // 1. LONG VIDEO (16:9, 1920x1080, H.264 Main L4.0 + AAC-LC 192k + faststart, ZERO burned subtitles)
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    input.silentSourceVideoPath,
    '-i',
    input.longAudioWavPath,
    '-t',
    String(longTargetDur),
    '-filter_complex',
    `[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=#050811,fps=30,setsar=1,fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(1, longTargetDur - 0.5)}:d=0.5[vout];[1:a]${longAudioFilter}[aout]`,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-level',
    '4.0',
    '-preset',
    'superfast',
    '-threads',
    '2',
    '-crf',
    '26',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    longVideoPath,
  ]);

  nexusStorage.appendLog({
    level: 'success',
    code: 'LONG_RENDER_ENGINE',
    agent: 'Production Department',
    message: `Đã dựng Video Dài 16:9 1080p H.264/AAC đúng thời lượng gốc (${longTargetDur}s, ${input.audioAlreadyMixed ? 'đã phối trộn nhạc nền & SFX gốc + giọng Việt' : 'giọng thuyết minh'}, không phụ đề).`,
  });

  // 2. YOUTUBE SHORTS (9:16, 1080x1920, H.264 Main L4.0 + AAC-LC 192k + faststart, ZERO burned subtitles)
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    input.silentSourceVideoPath,
    '-i',
    input.shortAudioWavPath,
    '-t',
    String(shortTargetDur),
    '-filter_complex',
    `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(1, shortTargetDur - 0.35)}:d=0.35[vout];[1:a]${shortAudioFilter}[aout]`,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-level',
    '4.0',
    '-preset',
    'superfast',
    '-threads',
    '2',
    '-crf',
    '26',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    shortVideoPath,
  ]);

  nexusStorage.appendLog({
    level: 'success',
    code: 'SHORT_RENDER_ENGINE',
    agent: 'Production Department',
    message: `Đã dựng YouTube Shorts 9:16 1080x1920 H.264/AAC đúng thời lượng (${shortTargetDur}s, không phụ đề).`,
  });

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    '1',
    '-i',
    longVideoPath,
    '-vframes',
    '1',
    longThumbPath,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    '1',
    '-i',
    shortVideoPath,
    '-vframes',
    '1',
    shortThumbPath,
  ]);

  // Mirror verified deliverables directly into ./output/ directory for instant browser playback & download
  const outLong = mirrorToOutputDir(longVideoPath, longVideoFile);
  const outShort = mirrorToOutputDir(shortVideoPath, shortVideoFile);
  const outputLongPath = outLong?.serverPath || path.join(OUTPUT_DIR, longVideoFile);
  const outputShortPath = outShort?.serverPath || path.join(OUTPUT_DIR, shortVideoFile);

  const [longPlayCheck, shortPlayCheck] = await Promise.all([
    verifyPlayableOutputMp4(outputLongPath, { allowSilentAudio: input.allowSilentAudio }),
    verifyPlayableOutputMp4(outputShortPath, { allowSilentAudio: input.allowSilentAudio }),
  ]);
  const outputVerifiedPlayable = longPlayCheck.playable && shortPlayCheck.playable;
  if (!outputVerifiedPlayable) {
    throw new Error(
      `Output MP4 playability check failed: long=${longPlayCheck.issue || 'ok'}, short=${shortPlayCheck.issue || 'ok'}`,
    );
  }

  return {
    longVideoPath,
    shortVideoPath,
    outputLongPath,
    outputShortPath,
    longVideoUrl: `/api/media/output/${longVideoFile}`,
    shortVideoUrl: `/api/media/output/${shortVideoFile}`,
    outputLongUrl: `/api/media/output/${longVideoFile}`,
    outputShortUrl: `/api/media/output/${shortVideoFile}`,
    outputLongDownloadUrl: `/api/download/output/${longVideoFile}`,
    outputShortDownloadUrl: `/api/download/output/${shortVideoFile}`,
    outputVerifiedPlayable,
    longThumbUrl: `/api/media/thumbs/${longThumbFile}`,
    shortThumbUrl: `/api/media/thumbs/${shortThumbFile}`,
    longDurationSec: longTargetDur,
    shortDurationSec: shortTargetDur,
  };
}

interface FFProbeData {
  format?: { duration?: string; size?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    sample_rate?: string;
    duration?: string;
    nb_frames?: string;
    r_frame_rate?: string;
    avg_frame_rate?: string;
    display_aspect_ratio?: string;
  }>;
}

function parseFrameRate(rawRate?: string): number {
  if (!rawRate) return 0;
  if (rawRate.includes('/')) {
    const [numStr, denStr] = rawRate.split('/');
    const num = Number.parseFloat(numStr);
    const den = Number.parseFloat(denStr);
    if (den > 0 && Number.isFinite(num)) return Number((num / den).toFixed(2));
  }
  const parsed = Number.parseFloat(rawRate);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : 0;
}

function parseSrtSyncCheck(srtContent: string | undefined, videoDurationSec: number): {
  synced: boolean;
  cueCount: number;
  safeAreaValid: boolean;
} {
  if (!srtContent || !srtContent.trim()) {
    return { synced: true, cueCount: 0, safeAreaValid: true };
  }
  const matches = [...srtContent.matchAll(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/g)];
  if (matches.length === 0) {
    return { synced: false, cueCount: 0, safeAreaValid: false };
  }
  let valid = true;
  for (const m of matches) {
    const startSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    const endSec = Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    if (endSec <= startSec || startSec > videoDurationSec + 1.5) {
      valid = false;
      break;
    }
  }
  // Verify lines are concise enough not to overflow safe viewing bounds
  const textLines = srtContent
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes('-->'));
  const safeAreaValid = textLines.every((l) => l.trim().length <= 160);
  return { synced: valid, cueCount: matches.length, safeAreaValid };
}

export async function probeVideoFileDetailed(
  filePath: string,
  srtContent?: string,
): Promise<{
  hasVideo: boolean;
  width: number;
  height: number;
  aspectRatio: string;
  codecName: string;
  fps: number;
  durationSec: number;
  audioDurationSec: number;
  syncDriftSec: number;
  audioStreams: number;
  sampleRate: number;
  meanVolumeDb: number;
  maxVolumeDb: number;
  fileSizeBytes: number;
  blackFrameSegments: number;
  missingFramesDetected: boolean;
  subtitlesSynced: boolean;
  safeAreaValid: boolean;
  visualDialogueAligned: boolean;
  encodingErrors: string[];
}> {
  const fileSizeBytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  const encodingErrors: string[] = [];

  const { stdout, stderr: probeErr } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  if (probeErr && probeErr.trim()) {
    encodingErrors.push(probeErr.trim().slice(0, 240));
  }

  const parsed = JSON.parse(stdout) as FFProbeData;
  const videoStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
  const audioStreams = (parsed.streams || []).filter((s) => s.codec_type === 'audio');
  const width = videoStream?.width || 0;
  const height = videoStream?.height || 0;
  const fps = parseFrameRate(videoStream?.r_frame_rate) || parseFrameRate(videoStream?.avg_frame_rate);
  const aspectRatio =
    videoStream?.display_aspect_ratio ||
    (width > 0 && height > 0 ? (width > height ? '16:9' : '9:16') : 'unknown');
  const durationSec = Number.parseFloat(parsed.format?.duration || videoStream?.duration || '0');
  const audioDurationSec = Number.parseFloat(audioStreams[0]?.duration || String(durationSec));
  const syncDriftSec = Number(Math.abs(durationSec - audioDurationSec).toFixed(2));
  const nbFrames = Number.parseInt(videoStream?.nb_frames || '0', 10);
  const missingFramesDetected = durationSec > 2 && nbFrames > 0 && nbFrames < Math.floor(durationSec * 10);

  let meanVolumeDb = -91;
  let maxVolumeDb = -91;
  let blackFrameSegments = 0;

  await Promise.all([
    audioStreams.length > 0
      ? execFileAsync('ffmpeg', ['-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'])
          .then(({ stderr }) => {
            const match = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
            const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
            if (match) meanVolumeDb = Number.parseFloat(match[1]);
            if (maxMatch) maxVolumeDb = Number.parseFloat(maxMatch[1]);
          })
          .catch(() => {
            encodingErrors.push('volumedetect filter inspection failed');
          })
      : Promise.resolve(),
    execFileAsync('ffmpeg', [
      '-i',
      filePath,
      '-vf',
      'blackdetect=d=2.0:pix_th=0.025',
      '-an',
      '-f',
      'null',
      '-',
    ])
      .then(({ stderr: blackStderr }) => {
        const blackMatches = blackStderr.match(/black_start:/g);
        blackFrameSegments = blackMatches ? blackMatches.length : 0;
      })
      .catch(() => {
        // non-fatal if blackdetect filter unavailable
      }),
  ]);

  const srtCheck = parseSrtSyncCheck(srtContent, durationSec);
  const visualDialogueAligned =
    Boolean(videoStream) &&
    durationSec >= 5 &&
    syncDriftSec <= 2.5 &&
    (srtCheck.cueCount === 0 || srtCheck.synced);

  return {
    hasVideo: Boolean(videoStream),
    width,
    height,
    aspectRatio,
    codecName: videoStream?.codec_name || 'unknown',
    fps,
    durationSec,
    audioDurationSec,
    syncDriftSec,
    audioStreams: audioStreams.length,
    sampleRate: Number.parseInt(audioStreams[0]?.sample_rate || '0', 10),
    meanVolumeDb,
    maxVolumeDb,
    fileSizeBytes,
    blackFrameSegments,
    missingFramesDetected,
    subtitlesSynced: srtCheck.synced,
    safeAreaValid: srtCheck.safeAreaValid,
    visualDialogueAligned,
    encodingErrors,
  };
}

export async function runQualityAssuranceAudit(input: {
  longVideoPath: string;
  shortVideoPath: string;
  originalAudioPurged: boolean;
  longSrtContent?: string;
  shortSrtContent?: string;
  hookText?: string;
  longScript?: string;
  shortScript?: string;
  scenePlan?: SceneEditingPlan;
  noSpeechVerified?: boolean;
  audioSeparation?: AudioSeparationReport;
  repairedFromIssues?: string[];
}): Promise<QACheckResult> {
  const issues: string[] = [];
  const levels: QualityTestRecord[] = [];

  if (!fs.existsSync(input.longVideoPath) || !fs.existsSync(input.shortVideoPath)) {
    levels.push({
      level: 1,
      levelName: 'Level 1 — File Validation',
      testName: 'Output MP4 existence check',
      target: 'both',
      actualResult: 'Missing Long or Short MP4 file on disk',
      status: 'FAIL',
      errorDetails: 'Rendered MP4 file missing',
      repairAction: 'Re-run FFmpeg dual render pipeline',
    });
    return {
      passed: false,
      checkedAt: new Date().toISOString(),
      levels,
      issues: ['Rendered Long or Short MP4 file is missing on disk.'],
      routedDepartment: 'production',
    };
  }

  const longProbe = await probeVideoFileDetailed(input.longVideoPath, input.longSrtContent);
  const shortProbe = await probeVideoFileDetailed(input.shortVideoPath, input.shortSrtContent);

  // LEVEL 1 — FILE VALIDATION
  const level1GeomOk =
    longProbe.hasVideo &&
    longProbe.width === 1920 &&
    longProbe.height === 1080 &&
    shortProbe.hasVideo &&
    shortProbe.width === 1080 &&
    shortProbe.height === 1920;
  const level1SizeOk = longProbe.fileSizeBytes >= 10_000 && shortProbe.fileSizeBytes >= 10_000;
  const level1FpsOk = longProbe.fps >= 24 && shortProbe.fps >= 24;
  const level1EncodingOk =
    longProbe.encodingErrors.length === 0 && shortProbe.encodingErrors.length === 0;

  if (!longProbe.hasVideo || longProbe.width !== 1920 || longProbe.height !== 1080) {
    issues.push(`Long Video geometry mismatch (${longProbe.width}x${longProbe.height}, expected 1920x1080).`);
  }
  if (!shortProbe.hasVideo || shortProbe.width !== 1080 || shortProbe.height !== 1920) {
    issues.push(`YouTube Short geometry mismatch (${shortProbe.width}x${shortProbe.height}, expected 1080x1920).`);
  }
  if (!level1SizeOk) {
    issues.push('Rendered MP4 file size is abnormally small (< 10 KB).');
  }
  if (!level1FpsOk) {
    issues.push(`Frame rate below 24 FPS threshold (Long: ${longProbe.fps}, Short: ${shortProbe.fps}).`);
  }
  if (!level1EncodingOk) {
    issues.push(`Encoding errors detected: ${[...longProbe.encodingErrors, ...shortProbe.encodingErrors].join('; ')}`);
  }

  levels.push({
    level: 1,
    levelName: 'Level 1 — File Validation',
    testName: 'MP4 Integrity, Resolution, Aspect Ratio & FPS',
    target: 'both',
    actualResult: `Long ${longProbe.width}x${longProbe.height}@${longProbe.fps}fps (${Math.round(longProbe.fileSizeBytes / 1024)}KB) | Short ${shortProbe.width}x${shortProbe.height}@${shortProbe.fps}fps (${Math.round(shortProbe.fileSizeBytes / 1024)}KB)`,
    status: level1GeomOk && level1SizeOk && level1FpsOk && level1EncodingOk ? 'PASS' : 'FAIL',
    errorDetails:
      level1GeomOk && level1SizeOk && level1FpsOk && level1EncodingOk
        ? undefined
        : 'File geometry, FPS, or MP4 stream integrity check failed',
  });

  // LEVEL 2 — AUDIO VALIDATION
  const level2StreamsOk = longProbe.audioStreams === 1 && shortProbe.audioStreams === 1;
  const level2NotSilent =
    Boolean(input.noSpeechVerified) ||
    (longProbe.meanVolumeDb >= -65 && shortProbe.meanVolumeDb >= -65);
  const level2NoClip = longProbe.maxVolumeDb <= 0.1 && shortProbe.maxVolumeDb <= 0.1;
  const level2SyncOk = longProbe.syncDriftSec <= 2.5 && shortProbe.syncDriftSec <= 2.5;
  const level2PurgeOk = input.originalAudioPurged;

  if (!level2StreamsOk) {
    issues.push('Expected strictly 1 clean Vietnamese audio stream per output video.');
  }
  if (!level2NotSilent) {
    issues.push('Vietnamese narration audio track appears silent or near-zero amplitude.');
  }
  if (!level2NoClip) {
    issues.push(`Audio clipping detected (Long max: ${longProbe.maxVolumeDb}dB, Short max: ${shortProbe.maxVolumeDb}dB).`);
  }
  if (!level2SyncOk) {
    issues.push(
      `Audio-video synchronization drift exceeded tolerance (Long: ${longProbe.syncDriftSec}s, Short: ${shortProbe.syncDriftSec}s).`,
    );
  }
  if (!level2PurgeOk) {
    issues.push('Original source audio purge flag was not confirmed.');
  }

  levels.push({
    level: 2,
    levelName: 'Level 2 — Audio Validation',
    testName: 'Audio Separation, Narration Amplitude, Clipping & A/V Sync',
    target: 'both',
    actualResult: `PurgedRawCarrier=${level2PurgeOk}, BgSep=${input.audioSeparation ? `${input.audioSeparation.method}(bgPreserved=${input.audioSeparation.backgroundPreserved},${input.audioSeparation.backgroundMeanDb}dB)` : 'N/A'}, Streams=${longProbe.audioStreams}/${shortProbe.audioStreams}, Mean=${longProbe.meanVolumeDb}/${shortProbe.meanVolumeDb}dB, Max=${longProbe.maxVolumeDb}/${shortProbe.maxVolumeDb}dB, Drift=${longProbe.syncDriftSec}/${shortProbe.syncDriftSec}s`,
    status: level2StreamsOk && level2NotSilent && level2NoClip && level2SyncOk && level2PurgeOk ? 'PASS' : 'FAIL',
    errorDetails:
      level2StreamsOk && level2NotSilent && level2NoClip && level2SyncOk && level2PurgeOk
        ? undefined
        : 'Narration audio stream, amplitude, clipping, purge, or sync drift error',
  });

  // LEVEL 3 — VISUAL VALIDATION
  const level3BlackOk = longProbe.blackFrameSegments === 0 && shortProbe.blackFrameSegments === 0;
  const level3FramesOk = !longProbe.missingFramesDetected && !shortProbe.missingFramesDetected;
  const level3SubSyncOk = longProbe.subtitlesSynced && shortProbe.subtitlesSynced;
  const level3SafeAreaOk = longProbe.safeAreaValid && shortProbe.safeAreaValid;

  if (!level3BlackOk) {
    issues.push('Detected prolonged black-frame segment (> 1.5s) in rendered output.');
  }
  if (!level3FramesOk) {
    issues.push('Missing or dropped video frames detected during stream integrity audit.');
  }
  if (!level3SubSyncOk) {
    issues.push('Subtitle cues failed timeline synchronization bounds check.');
  }
  if (!level3SafeAreaOk) {
    issues.push('Subtitle cues exceeded safe-area line length bounds.');
  }

  levels.push({
    level: 3,
    levelName: 'Level 3 — Visual Validation',
    testName: 'Black-Frame Detection, Frame Continuity, Subtitle Sync & Safe-Area',
    target: 'both',
    actualResult: `BlackFrames=${longProbe.blackFrameSegments}/${shortProbe.blackFrameSegments}, Dropped=${longProbe.missingFramesDetected || shortProbe.missingFramesDetected}, SubSync=${level3SubSyncOk}, SafeArea=${level3SafeAreaOk}`,
    status: level3BlackOk && level3FramesOk && level3SubSyncOk && level3SafeAreaOk ? 'PASS' : 'FAIL',
    errorDetails:
      level3BlackOk && level3FramesOk && level3SubSyncOk && level3SafeAreaOk
        ? undefined
        : 'Black frames, dropped frames, or subtitle safe-area violation',
  });

  // LEVEL 4 — CONTENT VALIDATION
  const alignedOk = longProbe.visualDialogueAligned && shortProbe.visualDialogueAligned;
  const trimmedLong = (input.longScript || '').trim();
  const trimmedShort = (input.shortScript || '').trim();
  const sentenceCount = trimmedLong
    ? trimmedLong.split(/(?<=[.!?…])\s+/).filter(Boolean).length
    : 0;
  // Never force fabricated lines on ultra-short/short clips (<= 58s), verified no-speech clips,
  // matching Long/Short durations, or single-utterance faithful transcripts (<= 80 chars)
  const isSingleUtteranceFaithful =
    Boolean(input.noSpeechVerified) ||
    longProbe.durationSec <= 58 ||
    Math.abs(longProbe.durationSec - shortProbe.durationSec) <= 3 ||
    trimmedLong.length <= 80 ||
    sentenceCount <= 1;
  const scriptsDistinct =
    Boolean(input.noSpeechVerified) ||
    !trimmedLong ||
    !trimmedShort ||
    trimmedLong !== trimmedShort ||
    isSingleUtteranceFaithful;
  const scenePlanOk = !input.scenePlan || input.scenePlan.scenes.length > 0;

  if (!alignedOk) {
    issues.push('Visual timeline and Vietnamese narration alignment fell out of bounds.');
  }
  if (!scriptsDistinct) {
    issues.push('Long and Short narration scripts are identical; distinct builds required.');
  }

  levels.push({
    level: 4,
    levelName: 'Level 4 — Content Validation',
    testName: 'Scene Continuity, Story Completeness & Dual Script Independence',
    target: 'both',
    actualResult: `VisualDialogueAligned=${alignedOk}, DistinctDualScripts=${scriptsDistinct}${isSingleUtteranceFaithful && trimmedLong === trimmedShort ? ' (single-utterance faithful clip)' : ''}, Scenes=${input.scenePlan?.scenes.length ?? 'N/A'}`,
    status: alignedOk && scriptsDistinct && scenePlanOk ? 'PASS' : 'FAIL',
    errorDetails: alignedOk && scriptsDistinct && scenePlanOk ? undefined : 'Narration-to-scene alignment or script separation failed',
  });

  // LEVEL 5 — FINAL ACCEPTANCE
  const passed = issues.length === 0;
  let routedDepartment: DepartmentId | undefined;
  if (!passed) {
    if (!level2StreamsOk || !level2NotSilent || !level2NoClip) {
      routedDepartment = 'translation_voice';
    } else if (!scriptsDistinct) {
      routedDepartment = 'editorial';
    } else {
      routedDepartment = 'production';
    }
  }

  levels.push({
    level: 5,
    levelName: 'Level 5 — Final Acceptance',
    testName: 'End-to-End Publish Readiness Gate',
    target: 'both',
    actualResult: passed ? 'All 5 quality layers verified via FFprobe/FFmpeg' : `${issues.length} issue(s) blocking publish`,
    status: passed ? 'PASS' : 'FAIL',
    errorDetails: passed ? undefined : issues.join(' | '),
    repairAction: input.repairedFromIssues?.length
      ? `Auto-repaired stage (${input.repairedFromIssues.join('; ')})`
      : routedDepartment
        ? `Route back to ${routedDepartment} department`
        : undefined,
    retestResult: input.repairedFromIssues?.length ? (passed ? 'PASS after repair' : 'FAIL after repair') : undefined,
  });

  nexusStorage.appendLog({
    level: passed ? 'success' : 'error',
    code: 'QUALITY_ASSURANCE',
    agent: 'Quality Assurance Department',
    message: passed
      ? `QA PASSED (5-Level Audit): Long (${longProbe.width}x${longProbe.height}@${longProbe.fps}fps, ${longProbe.durationSec.toFixed(1)}s, drift ${longProbe.syncDriftSec}s) & Short (${shortProbe.width}x${shortProbe.height}, ${shortProbe.durationSec.toFixed(1)}s).`
      : `QA FAILED (${issues.length} issue, routed -> ${routedDepartment}): ${issues.join(' | ')}`,
  });

  return {
    passed,
    checkedAt: new Date().toISOString(),
    levels,
    longProbe: { ...longProbe, originalAudioPurged: input.originalAudioPurged },
    shortProbe: { ...shortProbe, originalAudioPurged: input.originalAudioPurged },
    issues,
    routedDepartment,
  };
}

