import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { AudioSeparationReport, DialogueCue } from '../src/types/nexus.ts';
import { AUDIO_DIR, nexusStorage, syncFileToBqiFolder } from './storage.ts';

const rawExecFileAsync = promisify(execFile);
const execFileAsync = (
  file: string,
  args: readonly string[],
  opts?: { timeout?: number; maxBuffer?: number },
) =>
  rawExecFileAsync(file, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 300_000,
    ...(opts || {}),
  });

interface AudioStreamProbe {
  hasAudio: boolean;
  channels: number;
  sampleRate: number;
  durationSec: number;
}

async function probeAudioStream(mediaPath: string): Promise<AudioStreamProbe> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=channels,sample_rate,duration:format=duration',
      '-of',
      'json',
      mediaPath,
    ]);
    const data = JSON.parse(stdout || '{}') as {
      streams?: Array<{ channels?: number; sample_rate?: string; duration?: string }>;
      format?: { duration?: string };
    };
    const stream = data.streams?.[0];
    if (!stream) {
      return { hasAudio: false, channels: 0, sampleRate: 0, durationSec: 0 };
    }
    const dur =
      Number.parseFloat(stream.duration || '') ||
      Number.parseFloat(data.format?.duration || '') ||
      0;
    return {
      hasAudio: true,
      channels: Math.max(1, Number(stream.channels || 1)),
      sampleRate: Number.parseInt(stream.sample_rate || '48000', 10) || 48000,
      durationSec: dur,
    };
  } catch {
    return { hasAudio: false, channels: 0, sampleRate: 0, durationSec: 0 };
  }
}

async function measureMeanVolumeDb(audioPath: string): Promise<number> {
  if (!fs.existsSync(audioPath)) return -91;
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-i',
      audioPath,
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ]);
    const m = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
    if (m) return Number.parseFloat(m[1]);
  } catch {
    // Non-fatal volume probe error
  }
  return -91;
}

async function detectCommandOnPath(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds an FFmpeg volume expression that gently lowers the remaining center/mid vocal band
 * during known Chinese dialogue cue windows while leaving non-dialogue SFX & music full volume.
 */
function buildDialogueDuckExpression(
  cues: Array<{ startSec: number; endSec: number }>,
  duckFactor: number,
  normalFactor = 1.0,
): string {
  if (!cues || cues.length === 0) return String(normalFactor);
  // Merge overlapping/close windows and cap count so FFmpeg expression stays compact and fast
  const sorted = [...cues]
    .filter((c) => Number.isFinite(c.startSec) && Number.isFinite(c.endSec) && c.endSec > c.startSec)
    .sort((a, b) => a.startSec - b.startSec);
  const merged: Array<{ startSec: number; endSec: number }> = [];
  for (const w of sorted) {
    const start = Math.max(0, w.startSec - 0.15);
    const end = w.endSec + 0.18;
    const prev = merged[merged.length - 1];
    if (prev && start <= prev.endSec + 0.35) {
      prev.endSec = Math.max(prev.endSec, end);
    } else {
      merged.push({ startSec: start, endSec: end });
    }
    if (merged.length >= 28) break;
  }
  if (merged.length === 0) return String(normalFactor);
  const cond = merged
    .map((w) => `between(t,${w.startSec.toFixed(2)},${w.endSec.toFixed(2)})`)
    .join('+');
  return `if(gt(${cond},0),${duckFactor.toFixed(3)},${normalFactor.toFixed(3)})`;
}

async function runDemucsIfAvailable(
  sourceAudioWav: string,
  projectId: string,
): Promise<{ backgroundWav: string; vocalsWav: string } | null> {
  const hasDemucs = await detectCommandOnPath('demucs');
  if (!hasDemucs) return null;

  const outDir = path.join(AUDIO_DIR, `demucs_${projectId}`);
  try {
    fs.mkdirSync(outDir, { recursive: true });
    await execFileAsync(
      'demucs',
      ['--two-stems=vocals', '-n', 'htdemucs', '-o', outDir, sourceAudioWav],
      { timeout: 10 * 60_000 },
    );
    const baseName = path.basename(sourceAudioWav, path.extname(sourceAudioWav));
    const modelDir = path.join(outDir, 'htdemucs', baseName);
    const noVocals = path.join(modelDir, 'no_vocals.wav');
    const vocals = path.join(modelDir, 'vocals.wav');
    if (fs.existsSync(noVocals) && fs.existsSync(vocals)) {
      const bgTarget = path.join(AUDIO_DIR, `bg_bed_${projectId}.wav`);
      const vocalTarget = path.join(AUDIO_DIR, `vocal_isolated_${projectId}.wav`);
      fs.copyFileSync(noVocals, bgTarget);
      fs.copyFileSync(vocals, vocalTarget);
      fs.rmSync(outDir, { recursive: true, force: true });
      return { backgroundWav: bgTarget, vocalsWav: vocalTarget };
    }
  } catch {
    if (fs.existsSync(outDir)) {
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  return null;
}

/**
 * Separates original source video audio into two distinct stems:
 *  A. Isolated Chinese vocal track (`vocal_isolated_${projectId}.wav`)
 *  B. Preserved background music + ambient + SFX bed (`bg_bed_${projectId}.wav`)
 *
 * Uses Demucs neural separation when installed on PATH; otherwise uses true stereo
 * Mid/Side vocal cancellation combined with sub-bass (<145Hz) + air/foley (>4800Hz)
 * preservation and dialogue-window dynamic suppression. NEVER deletes all original audio!
 */
export async function separateVocalsAndBackground(input: {
  sourceVideoPath: string;
  projectId: string;
  dialogueCues?: DialogueCue[];
}): Promise<AudioSeparationReport> {
  const checkedAt = new Date().toISOString();
  const bgBedFile = `bg_bed_${input.projectId}.wav`;
  const vocalFile = `vocal_isolated_${input.projectId}.wav`;
  const bgBedPath = path.join(AUDIO_DIR, bgBedFile);
  const isolatedVocalPath = path.join(AUDIO_DIR, vocalFile);
  const fullExtractPath = path.join(AUDIO_DIR, `src_full_${input.projectId}.wav`);

  const probe = await probeAudioStream(input.sourceVideoPath);
  if (!probe.hasAudio) {
    // Source literally has no audio stream — create silent stereo bed matching video duration
    const dur = Math.max(1, probe.durationSec || 6);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-t',
      String(dur),
      '-c:a',
      'pcm_s16le',
      bgBedPath,
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=16000:cl=mono',
      '-t',
      String(dur),
      '-c:a',
      'pcm_s16le',
      isolatedVocalPath,
    ]);
    return {
      method: 'no_audio_source',
      sourceChannels: 0,
      backgroundPreserved: false,
      originalMeanDb: -91,
      backgroundMeanDb: -91,
      vocalAttenuationDb: 0,
      backgroundBedPath: bgBedPath,
      isolatedVocalPath,
      backgroundBedUrl: `/api/media/audio/${bgBedFile}`,
      notes: 'Video nguồn không chứa luồng âm thanh.',
      processedAt: checkedAt,
    };
  }

  try {
    // 1. Extract lossless stereo 48kHz PCM stem from original source
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      input.sourceVideoPath,
      '-vn',
      '-ar',
      '48000',
      '-ac',
      String(Math.min(2, probe.channels)),
      '-c:a',
      'pcm_s16le',
      fullExtractPath,
    ]);

    const originalMeanDb = await measureMeanVolumeDb(fullExtractPath);

    // 2. Tier 1: Neural ML Source Separation (Demucs) if available
    const demucsOut = await runDemucsIfAvailable(fullExtractPath, input.projectId);
    if (demucsOut) {
      const bgMeanDb = await measureMeanVolumeDb(demucsOut.backgroundWav);
      const vocalMeanDb = await measureMeanVolumeDb(demucsOut.vocalsWav);
      syncFileToBqiFolder(demucsOut.backgroundWav, 'VOICE');
      const report: AudioSeparationReport = {
        method: 'demucs_ml',
        sourceChannels: probe.channels,
        backgroundPreserved: bgMeanDb > -68,
        originalMeanDb,
        backgroundMeanDb: bgMeanDb,
        vocalAttenuationDb: Number(Math.max(0, vocalMeanDb - bgMeanDb).toFixed(1)),
        backgroundBedPath: demucsOut.backgroundWav,
        isolatedVocalPath: demucsOut.vocalsWav,
        backgroundBedUrl: `/api/media/audio/${bgBedFile}`,
        notes: 'Đã tách giọng nói gốc khỏi nhạc nền & hiệu ứng bằng AI Audio Separation (Demucs htdemucs).',
        processedAt: checkedAt,
      };
      nexusStorage.appendLog({
        level: 'success',
        code: 'AUDIO_SEPARATION_DEMUCS',
        agent: 'Phòng Âm Thanh & Hậu Kỳ',
        message: `Tách nguồn âm thanh bằng Demucs thành công (nền: ${bgMeanDb.toFixed(1)} dB, gốc: ${originalMeanDb.toFixed(1)} dB).`,
      });
      return report;
    }

    // 3. Extract isolated center/speech vocal band stem for reference & measurement
    const vocalFilter =
      probe.channels >= 2
        ? 'pan=mono|c0=0.5*c0+0.5*c1,highpass=f=160,lowpass=f=3800,aresample=16000'
        : 'highpass=f=160,lowpass=f=3800,aresample=16000';
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      fullExtractPath,
      '-af',
      vocalFilter,
      '-c:a',
      'pcm_s16le',
      isolatedVocalPath,
    ]);

    const speechWindows = (input.dialogueCues || []).map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
    }));
    const hasSpeechWindows = speechWindows.length > 0;

    // 4. Tier 2: True Stereo Mid/Side Vocal Cancellation + Sub-Bass & Foley Air Preservation
    if (probe.channels >= 2) {
      // Side (L - R) removes dead-center dialogue aggressively while keeping stereo music, ambience & SFX.
      // Low (<145Hz) keeps bass/drums/explosions/engines; High (>4800Hz) keeps footsteps/doors/glass/air.
      // Non-dialogue moments retain gentle mid fill so action SFX never sounds hollow!
      const midDuckExpr = hasSpeechWindows
        ? buildDialogueDuckExpression(speechWindows, 0.04, 0.55)
        : '0.12';

      const filterGraph = [
        '[0:a]asplit=4[inSide][inLow][inHigh][inMidFill]',
        // Side channel cancels center Chinese speech cleanly while preserving stereo BGM & SFX
        '[inSide]pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0,highpass=f=110,lowpass=f=14000,equalizer=f=1200:width_type=o:width=1.4:g=-4,equalizer=f=2400:width_type=o:width=1.2:g=-3,volume=1.55[sideBed]',
        // Sub-bass foundation (<145Hz) preserves drums, cars, thunder, impacts, room warmth
        '[inLow]pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,lowpass=f=145,lowpass=f=145,volume=0.85[subBed]',
        // High air/foley (>4800Hz) preserves crisp footsteps, doors, wind, metallic clashes
        '[inHigh]highpass=f=4800,volume=0.45[airBed]',
        // Non-speech mid fill: full SFX/music outside dialogue timestamps, heavily ducked (0.04 = -28 dB) during Chinese speech!
        `[inMidFill]highpass=f=145,lowpass=f=4800,bandreject=f=1100:width_type=o:width=1.6,volume='${midDuckExpr}':eval=frame[midFill]`,
        '[sideBed][subBed][airBed][midFill]amix=inputs=4:normalize=0:dropout_transition=0,afftdn=nf=-28,alimiter=limit=0.92:level=disabled,aresample=48000,aformat=channel_layouts=stereo[bgout]',
      ].join(';');

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          fullExtractPath,
          '-filter_complex',
          filterGraph,
          '-map',
          '[bgout]',
          '-c:a',
          'pcm_s16le',
          bgBedPath,
        ],
        { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
      );
    } else {
      // Mono fallback: surgical speech-formant band suppression + dialogue-window ducking (keeps bass/SFX/air)
      const monoDuckExpr = hasSpeechWindows
        ? buildDialogueDuckExpression(speechWindows, 0.14, 0.72)
        : '0.28';

      const filterGraph = [
        '[0:a]asplit=3[inLow][inMid][inHigh]',
        '[inLow]lowpass=f=185,lowpass=f=185,volume=0.92[subBed]',
        '[inHigh]highpass=f=4400,volume=0.62[airBed]',
        `[inMid]highpass=f=185,lowpass=f=4400,bandreject=f=850:width_type=o:width=1.6,bandreject=f=2200:width_type=o:width=1.5,volume='${monoDuckExpr}':eval=frame[midBed]`,
        '[subBed][midBed][airBed]amix=inputs=3:normalize=0:dropout_transition=0,afftdn=nf=-28,alimiter=limit=0.92:level=disabled,aresample=48000,aformat=channel_layouts=stereo[bgout]',
      ].join(';');

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          fullExtractPath,
          '-filter_complex',
          filterGraph,
          '-map',
          '[bgout]',
          '-c:a',
          'pcm_s16le',
          bgBedPath,
        ],
        { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
      );
    }

    const bgMeanDb = await measureMeanVolumeDb(bgBedPath);
    const vocalMeanDb = await measureMeanVolumeDb(isolatedVocalPath);

    // Safety guarantee: if stereo source happened to be dual-mono (L == R so Side cancelled everything),
    // automatically rebuild using spectral band attenuation so background music & SFX are NOT lost!
    let finalMethod: AudioSeparationReport['method'] =
      probe.channels >= 2 ? 'stereo_mid_side_spectral' : 'mono_band_ducking';
    let finalBgDb = bgMeanDb;
    if (probe.channels >= 2 && originalMeanDb > -48 && bgMeanDb < -58) {
      const monoFallbackExpr = hasSpeechWindows
        ? buildDialogueDuckExpression(speechWindows, 0.14, 0.72)
        : '0.28';
      const fallbackGraph = [
        '[0:a]asplit=3[inLow][inMid][inHigh]',
        '[inLow]lowpass=f=185,lowpass=f=185,volume=0.92[subBed]',
        '[inHigh]highpass=f=4400,volume=0.62[airBed]',
        `[inMid]highpass=f=185,lowpass=f=4400,bandreject=f=850:width_type=o:width=1.6,bandreject=f=2200:width_type=o:width=1.5,volume='${monoFallbackExpr}':eval=frame[midBed]`,
        '[subBed][midBed][airBed]amix=inputs=3:normalize=0:dropout_transition=0,afftdn=nf=-28,alimiter=limit=0.92:level=disabled,aresample=48000,aformat=channel_layouts=stereo[bgout]',
      ].join(';');
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          fullExtractPath,
          '-filter_complex',
          fallbackGraph,
          '-map',
          '[bgout]',
          '-c:a',
          'pcm_s16le',
          bgBedPath,
        ],
        { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
      );
      finalBgDb = await measureMeanVolumeDb(bgBedPath);
      finalMethod = 'mono_band_ducking';
    }

    syncFileToBqiFolder(bgBedPath, 'VOICE');

    const attenuationDb = Number(Math.max(0, vocalMeanDb - finalBgDb).toFixed(1));
    const report: AudioSeparationReport = {
      method: finalMethod,
      sourceChannels: probe.channels,
      backgroundPreserved: finalBgDb > -65,
      originalMeanDb: Number(originalMeanDb.toFixed(1)),
      backgroundMeanDb: Number(finalBgDb.toFixed(1)),
      vocalAttenuationDb: attenuationDb,
      backgroundBedPath: bgBedPath,
      isolatedVocalPath,
      backgroundBedUrl: `/api/media/audio/${bgBedFile}`,
      notes:
        finalMethod === 'stereo_mid_side_spectral'
          ? `Tách kênh Stereo Mid/Side + lọc dải thoại trung tâm: giữ nhạc nền, tiếng động môi trường & hiệu ứng gốc (${finalBgDb.toFixed(1)} dB), giảm mạnh giọng Trung ở giữa${hasSpeechWindows ? ` theo ${speechWindows.length} mốc thoại` : ''}.`
          : `Nguồn âm thanh dạng mono/dual-mono: giảm dải tần giọng thoại gốc (${attenuationDb} dB), giữ nguyên bass, nhạc nền & hiệu ứng môi trường.`,
      processedAt: checkedAt,
    };

    nexusStorage.appendLog({
      level: 'success',
      code: 'AUDIO_SEPARATION_OK',
      agent: 'Phòng Âm Thanh & Hậu Kỳ',
      message: `Hoàn tất tách giọng/nhạc nền (${finalMethod}): gốc ${originalMeanDb.toFixed(1)} dB -> nền giữ lại ${finalBgDb.toFixed(1)} dB.`,
    });

    return report;
  } finally {
    if (fs.existsSync(fullExtractPath)) {
      try {
        fs.unlinkSync(fullExtractPath);
      } catch {
        // Ignore temp extraction cleanup error
      }
    }
  }
}

function buildAtempoChain(speedRatio: number): string {
  const clamped = Math.max(0.5, Math.min(4.0, Number.isFinite(speedRatio) ? speedRatio : 1.0));
  if (Math.abs(clamped - 1.0) <= 0.01) return '';
  const stages: string[] = [];
  let rem = clamped;
  while (rem > 2.0) {
    stages.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    stages.push('atempo=0.5');
    rem /= 0.5;
  }
  if (Math.abs(rem - 1.0) > 0.01) {
    stages.push(`atempo=${rem.toFixed(3)}`);
  }
  return stages.length > 0 ? `${stages.join(',')},` : '';
}

/**
 * Mixes clean Vietnamese voiceover with the separated original background music & SFX bed.
 * Uses sidechain ducking so the background bed smoothly yields when Vietnamese speech plays
 * and rises back naturally during action/ambient scenes.
 */
export async function mixVietnameseVoiceWithBackgroundBed(input: {
  backgroundBedPath: string;
  vietnameseVoiceWavPath: string;
  targetDurationSec: number;
  voiceSpeed?: number;
  outputBasename: string;
  hasVietnameseSpeech?: boolean;
  backgroundGain?: number;
}): Promise<{ filePath: string; publicUrl: string; byteLength: number }> {
  const targetDur = Math.max(2, Number(input.targetDurationSec.toFixed(2)));
  const outFile = `${input.outputBasename}.wav`;
  const outPath = path.join(AUDIO_DIR, outFile);
  const bgGain = Math.max(0.15, Math.min(1.2, input.backgroundGain ?? 0.62));

  const bgExists = fs.existsSync(input.backgroundBedPath) && fs.statSync(input.backgroundBedPath).size > 1000;
  const voiceExists =
    input.hasVietnameseSpeech !== false &&
    fs.existsSync(input.vietnameseVoiceWavPath) &&
    fs.statSync(input.vietnameseVoiceWavPath).size > 1000;

  if (!bgExists && !voiceExists) {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-t',
      String(targetDur),
      '-c:a',
      'pcm_s16le',
      outPath,
    ]);
    return { filePath: outPath, publicUrl: `/api/media/audio/${outFile}`, byteLength: fs.statSync(outPath).size };
  }

  // Only background bed exists (verified no-speech video) -> preserve original music & SFX untouched!
  if (!voiceExists && bgExists) {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      input.backgroundBedPath,
      '-t',
      String(targetDur),
      '-af',
      `volume=${Math.min(1.0, bgGain + 0.25).toFixed(2)},loudnorm=I=-18:TP=-1.5:LRA=11,alimiter=limit=0.92:level=disabled,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${targetDur},atrim=0:${targetDur}`,
      '-c:a',
      'pcm_s16le',
      outPath,
    ]);
    return { filePath: outPath, publicUrl: `/api/media/audio/${outFile}`, byteLength: fs.statSync(outPath).size };
  }

  // Compute safe voice speed ratio so Vietnamese speech stays within exact target duration
  let voiceDur = targetDur;
  try {
    const p = await probeAudioStream(input.vietnameseVoiceWavPath);
    if (p.durationSec > 0.2) voiceDur = p.durationSec;
  } catch {
    // Keep targetDur
  }
  const requestedSpeed = Math.max(0.85, Math.min(1.35, input.voiceSpeed || 1));
  const afterReq = voiceDur / requestedSpeed;
  const effectiveSpeed =
    afterReq > targetDur - 0.05 ? voiceDur / Math.max(1, targetDur - 0.05) : requestedSpeed;
  const atempo = buildAtempoChain(effectiveSpeed);

  if (!bgExists) {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      input.vietnameseVoiceWavPath,
      '-t',
      String(targetDur),
      '-af',
      `${atempo}highpass=f=65,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.92:level=disabled,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${targetDur},atrim=0:${targetDur}`,
      '-c:a',
      'pcm_s16le',
      outPath,
    ]);
    return { filePath: outPath, publicUrl: `/api/media/audio/${outFile}`, byteLength: fs.statSync(outPath).size };
  }

  // Full cinematic mix: sidechaincompress lowers original music/SFX smoothly ONLY when Vietnamese voice speaks!
  const filterGraph = [
    `[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=${bgGain.toFixed(2)},apad=whole_dur=${targetDur},atrim=0:${targetDur}[bg]`,
    `[1:a]${atempo}highpass=f=65,acompressor=threshold=-20dB:ratio=2.4:attack=10:release=120:makeup=1.5,loudnorm=I=-15:TP=-1.5:LRA=8,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${targetDur},atrim=0:${targetDur},asplit=2[voKey][voMix]`,
    '[bg][voKey]sidechaincompress=threshold=0.03:ratio=4.5:attack=20:release=260:level_sc=1[bgDucked]',
    '[bgDucked][voMix]amix=inputs=2:normalize=0:dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=9,alimiter=limit=0.92:level=disabled,apad=whole_dur=' +
      `${targetDur},atrim=0:${targetDur}[mixout]`,
  ].join(';');

  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    input.backgroundBedPath,
    '-i',
    input.vietnameseVoiceWavPath,
    '-t',
    String(targetDur),
    '-filter_complex',
    filterGraph,
    '-map',
    '[mixout]',
    '-c:a',
    'pcm_s16le',
    outPath,
  ]);

  return {
    filePath: outPath,
    publicUrl: `/api/media/audio/${outFile}`,
    byteLength: fs.statSync(outPath).size,
  };
}
