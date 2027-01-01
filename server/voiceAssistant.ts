import fs from 'fs';
import path from 'path';
import {
  type VoiceAssistantActionResult,
  VOICE_PROFILES,
  type VoiceProfileId,
} from '../src/types/nexus.ts';
import {
  resolveTrendSourceFilePath,
  searchDouyinVideosByTopic,
} from './douyinAdapter.ts';
import { runGeminiJsonPrompt } from './geminiService.ts';
import {
  getLiveExecutionState,
  isExecutionBusy,
  publishScheduleToYouTube,
  redoVoiceoverForProject,
  runAutonomousSelfHealCycle,
  runOneClickAutonomousCycle,
  selectBestAutopilotCandidate,
  updateSupervisorYouTubeStatus,
} from './orchestrator.ts';
import { nexusStorage } from './storage.ts';
import { synthesizeWithProviderFailover } from './voiceProviderAdapter.ts';
import { diagnoseYouTubeConnection } from './youtubeService.ts';

const VALID_VOICE_IDS = new Set<string>(VOICE_PROFILES.map((v) => v.id));

interface IntentRouterOutput {
  intent: VoiceAssistantActionResult['intent'];
  topic?: string;
  count?: number;
  trendId?: string;
  projectId?: string;
  voiceFeedback?: string;
  voiceProfile?: VoiceProfileId;
  confirmPublish?: boolean;
  replyHint?: string;
}

function fallbackIntentDetection(message: string): IntentRouterOutput {
  const lower = message.toLowerCase();
  if (/tự\s*sửa|khắc\s*phục|chẩn\s*đoán|self[- ]?heal|sửa\s*lỗi|kiểm\s*tra\s*lỗi|lỗi\s*(?:api|ipi|youtube|douyin)/.test(lower)) {
    return { intent: 'self_heal' };
  }
  if (/tiến độ|đang làm gì|xong chưa|trạng thái|bước nào|lỗi gì/.test(lower)) {
    return { intent: 'check_progress' };
  }
  if (/làm lại giọng|đổi giọng|thuyết minh lại|giọng tự nhiên|đọc lại/.test(lower)) {
    let voiceProfile: VoiceProfileId | undefined;
    if (/nữ|cảm xúc/.test(lower)) voiceProfile = 'emotional';
    else if (/điện ảnh|trầm/.test(lower)) voiceProfile = 'cinematic';
    else if (/hài|vui/.test(lower)) voiceProfile = 'comedic';
    else if (/nhanh|shorts|review/.test(lower)) voiceProfile = 'youthful';
    return { intent: 'redo_voice', voiceFeedback: message, voiceProfile };
  }
  if (/tìm|quét|search/.test(lower) && /douyin|video|chủ đề|phim|clip/.test(lower)) {
    const countMatch = lower.match(/(\d+)\s*(?:video|clip|bài)/);
    const cleaned = message
      .replace(/(?:hãy|vui lòng|giúp tôi|cho tôi|tìm kiếm|tìm|quét)\s*/gi, '')
      .replace(/\d+\s*(?:video|clip|bài)/gi, '')
      .replace(/(?:trên\s*)?douyin(?:\s*về|\s*chủ đề)?/gi, '')
      .trim();
    return {
      intent: 'search_douyin',
      topic: cleaned || 'phim ngắn giải trí',
      count: countMatch ? Math.min(10, Math.max(1, Number(countMatch[1]))) : 5,
    };
  }
  if (/xuất|tải về|download|file|thư mục|lưu ở đâu|bqi_p11|thành phẩm/.test(lower)) {
    return { intent: 'export_and_locate' };
  }
  if (/đăng\s*youtube|xuất bản|publish|upload\s*youtube/.test(lower)) {
    const confirmPublish = /xác nhận|đồng ý|đăng ngay|đăng luôn/.test(lower);
    return { intent: 'publish_control', confirmPublish };
  }
  if (/biên tập|chỉnh sửa|dựng video|chạy.*1[- ]?click|làm video|sản xuất/.test(lower)) {
    return { intent: 'select_and_edit' };
  }
  return { intent: 'chat_reply' };
}

export async function processVoiceAssistantCommand(input: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  activeProjectId?: string;
  speakReply?: boolean;
  youtubeAccessToken?: string;
  hostHeader?: string;
}): Promise<{
  replyText: string;
  audioUrl?: string;
  actionResult: VoiceAssistantActionResult;
}> {
  const cleanMsg = input.message.trim();
  if (!cleanMsg) {
    throw new Error('Vui lòng nhập hoặc nói yêu cầu của bạn.');
  }

  const state = nexusStorage.getState();
  const liveExec = getLiveExecutionState();
  const tree = nexusStorage.getBqiStorageTree(input.hostHeader);
  const readyTrends = state.trends
    .filter((t) => Boolean(resolveTrendSourceFilePath(t)))
    .slice(0, 8)
    .map((t) => ({ id: t.id, title: t.title, category: t.category, score: t.potentialScore, status: t.sourceAcquisitionStatus }));
  const recentProjects = state.projects.slice(0, 6).map((p) => ({
    id: p.id,
    title: p.vnTitle || p.title,
    status: p.status,
    voiceProfile: p.voiceProfile,
    qaPassed: Boolean(p.qaResult?.passed),
    hasLong: Boolean(p.longVideoUrl),
    hasShort: Boolean(p.shortVideoUrl),
  }));
  const finalVideos = tree.files.filter(
    (f) => f.folder === '06_FINAL_VIDEOS/Long_Videos' || f.folder === '06_FINAL_VIDEOS/Shorts',
  );

  let routed: IntentRouterOutput;
  try {
    const historyBlock = (input.history || [])
      .slice(-4)
      .map((h) => `${h.role === 'user' ? 'Người dùng' : 'Trợ lý'}: ${h.text}`)
      .join('\n');

    const prompt = `Bạn là Trợ lý Điều phối AI (Copilot) của hệ thống BQI.P11 AUTONOMOUS MEDIA AGENT.
Hãy phân tích câu lệnh của người dùng (bằng giọng nói hoặc văn bản) và ánh xạ đúng 1 trong 8 intent hành động sau:
1. "search_douyin": Người dùng muốn tìm kiếm/quét video thực tế trên Douyin theo chủ đề (vd: "tìm 5 video phim ngắn Douyin", "tìm clip hài Douyin"). Trả về "topic" và "count" (1-10).
2. "select_and_edit": Người dùng muốn chọn video Douyin đã có và chạy dựng/biên tập/thuyết minh/render tự động 1-Click. Có thể chỉ định "trendId".
3. "redo_voice": Người dùng muốn làm lại giọng thuyết minh (đổi giọng, đọc tự nhiên hơn, nhấn nhá cảm xúc, sửa nhịp đọc) cho dự án hiện tại. Trả về "projectId", "voiceFeedback", và "voiceProfile" (nếu chọn: male_narrative | female_narrative | storytelling | comedic | emotional | cinematic | youthful).
4. "check_progress": Hỏi tiến độ hiện tại, trạm đang chạy hoặc nhật ký.
5. "export_and_locate": Hỏi file lưu ở đâu, muốn xem/tải video thành phẩm về máy, mở thư mục BQI_P11.
6. "publish_control": Hỏi về đăng lên YouTube, xác nhận đăng hoặc kiểm tra lịch xuất bản. Đặt "confirmPublish": true chỉ khi người dùng nói rõ xác nhận/đồng ý đăng ngay.
7. "self_heal": Yêu cầu tự khắc phục lỗi hệ thống, kiểm tra/sửa lỗi kết nối YouTube API, khôi phục tác vụ treo hoặc tự nạp video Douyin mới.
8. "chat_reply": Trao đổi, tư vấn, giải thích tổng quan.

NGỮ CẢNH HỆ THỐNG HIỆN TẠI:
- Trạng thái dây chuyền: ${liveExec.status} (${liveExec.progressPct}%) tại "${liveExec.currentLocation}" — "${liveExec.currentAction}"
- Video Douyin đã có file MP4 thật (${readyTrends.length}): ${JSON.stringify(readyTrends)}
- Dự án gần đây (${recentProjects.length}): ${JSON.stringify(recentProjects)}
- Dự án đang mở trên UI: ${input.activeProjectId || recentProjects[0]?.id || 'chưa có'}
- Số file thành phẩm trong BQI_P11/06_FINAL_VIDEOS/: ${finalVideos.length}
- Môi trường lưu trữ: ${tree.environmentMode} (${tree.rootPath})
${historyBlock ? `\nLịch sử hội thoại gần đây:\n${historyBlock}` : ''}

CÂU LỆNH NGƯỜI DÙNG:
"${cleanMsg}"

Trả về DUY NHẤT JSON hợp lệ:
{
  "intent": "search_douyin" | "select_and_edit" | "redo_voice" | "check_progress" | "export_and_locate" | "publish_control" | "self_heal" | "chat_reply",
  "topic": string | null,
  "count": number | null,
  "trendId": string | null,
  "projectId": string | null,
  "voiceFeedback": string | null,
  "voiceProfile": string | null,
  "confirmPublish": boolean,
  "replyHint": string
}`;

    routed = await runGeminiJsonPrompt<IntentRouterOutput>(prompt, 12_000);
    if (!routed?.intent) {
      routed = fallbackIntentDetection(cleanMsg);
    }
  } catch {
    routed = fallbackIntentDetection(cleanMsg);
  }

  let replyText = '';
  let actionResult: VoiceAssistantActionResult;

  switch (routed.intent) {
    case 'search_douyin': {
      const topic = (routed.topic || cleanMsg).trim();
      const count = Math.max(1, Math.min(10, Number(routed.count) || 5));
      try {
        const searchRes = await searchDouyinVideosByTopic(topic, count);
        replyText = searchRes.notice;
        actionResult = {
          intent: 'search_douyin',
          success: searchRes.trends.length > 0,
          summary: searchRes.notice,
          navigateTo: 'douyin-radar',
          data: {
            topic: searchRes.topic,
            totalFound: searchRes.trends.length,
            downloadedCount: searchRes.downloadedCount,
            blockedCount: searchRes.blockedCount,
          },
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        replyText = `Tìm kiếm Douyin gặp lỗi: ${errMsg}`;
        actionResult = {
          intent: 'search_douyin',
          success: false,
          summary: replyText,
          navigateTo: 'douyin-radar',
        };
      }
      break;
    }

    case 'select_and_edit': {
      if (isExecutionBusy()) {
        replyText = `Dây chuyền đang bận xử lý tại "${liveExec.currentLocation}" (${liveExec.progressPct}%): ${liveExec.currentAction}. Vui lòng đợi hoàn tất bước hiện tại.`;
        actionResult = {
          intent: 'select_and_edit',
          success: false,
          summary: replyText,
          navigateTo: 'command-center',
        };
        break;
      }

      const explicitTrend = routed.trendId
        ? state.trends.find((t) => t.id === routed.trendId)
        : undefined;
      const autopilotPick = !explicitTrend ? selectBestAutopilotCandidate() : null;
      const targetTrend = explicitTrend || autopilotPick?.trend;
      const sourceVideoPath = resolveTrendSourceFilePath(targetTrend) || autopilotPick?.localVideoPath;

      if (!targetTrend || !sourceVideoPath) {
        replyText =
          'Hiện chưa có video Douyin MP4 thật nào đã được tải hoặc nạp lên trong BQI_P11/01_DOUYIN_SOURCES/. Hãy tìm video theo chủ đề, dán link MP4 hoặc tải tệp .mp4 Douyin từ máy lên trước khi bắt đầu biên tập.';
        actionResult = {
          intent: 'select_and_edit',
          success: false,
          summary: replyText,
          navigateTo: 'douyin-radar',
        };
        break;
      }

      void runOneClickAutonomousCycle({
        trendId: targetTrend.id,
        sourceVideoPath,
        youtubeAccessToken: input.youtubeAccessToken,
        publishImmediately: false,
      }).catch((err) => {
        nexusStorage.appendLog({
          level: 'error',
          code: 'ASSISTANT_AUTOPILOT_ERR',
          agent: 'AI Voice Copilot',
          message: err instanceof Error ? err.message : String(err),
        });
      });
      await new Promise((r) => setTimeout(r, 30));

      replyText = `Đã chọn video Douyin thật "${targetTrend.title}" và khởi chạy toàn bộ dây chuyền: xóa audio gốc, dịch tiếng Việt, lồng giọng, dựng 16:9 & Shorts 9:16 và kiểm định QA 5 tầng. Đang chờ xác nhận đăng YouTube ở bước cuối.`;
      actionResult = {
        intent: 'select_and_edit',
        success: true,
        summary: replyText,
        navigateTo: 'command-center',
        data: { trendId: targetTrend.id, sourceFile: path.basename(sourceVideoPath) },
      };
      break;
    }

    case 'redo_voice': {
      const targetProjId = routed.projectId || input.activeProjectId || state.projects[0]?.id;
      const proj = state.projects.find((p) => p.id === targetProjId);
      if (!proj) {
        replyText = 'Chưa có dự án sản xuất nào để làm lại giọng thuyết minh. Hãy chạy biên tập một video Douyin trước.';
        actionResult = {
          intent: 'redo_voice',
          success: false,
          summary: replyText,
          navigateTo: 'video-production',
        };
        break;
      }
      if (isExecutionBusy()) {
        replyText = `Hệ thống đang xử lý tại "${liveExec.currentLocation}" (${liveExec.progressPct}%). Vui lòng đợi xong rồi yêu cầu làm lại giọng.`;
        actionResult = {
          intent: 'redo_voice',
          success: false,
          summary: replyText,
          navigateTo: 'video-production',
        };
        break;
      }

      const feedback = (routed.voiceFeedback || cleanMsg).trim();
      const validatedProfile =
        routed.voiceProfile && VALID_VOICE_IDS.has(routed.voiceProfile)
          ? (routed.voiceProfile as VoiceProfileId)
          : undefined;
      void redoVoiceoverForProject(
        proj.id,
        feedback,
        validatedProfile,
      ).catch((err) => {
        nexusStorage.appendLog({
          level: 'error',
          code: 'ASSISTANT_REDO_VOICE_ERR',
          agent: 'AI Voice Copilot',
          message: err instanceof Error ? err.message : String(err),
        });
      });
      await new Promise((r) => setTimeout(r, 30));

      replyText = `Đã bắt đầu làm lại giọng thuyết minh cho "${proj.vnTitle || proj.title}" theo góp ý của bạn ("${feedback}"). Gemini đang chỉnh câu từ tự nhiên hơn, thu âm WAV mới và render lại 16:9 + Shorts.`;
      actionResult = {
        intent: 'redo_voice',
        success: true,
        summary: replyText,
        navigateTo: 'video-production',
        data: { projectId: proj.id, feedback },
      };
      break;
    }

    case 'check_progress': {
      const runningJobs = state.jobs.filter((j) => j.status === 'running').length;
      const failedJobs = state.jobs.filter((j) => j.status === 'dead_letter' || j.status === 'failed').length;
      const latestLog = state.logs[0];
      if (liveExec.status === 'running') {
        replyText = `Hệ thống đang chạy (${liveExec.progressPct}%) tại trạm "${liveExec.currentLocation}": ${liveExec.currentAction}. Hiện có ${runningJobs} tác vụ đang xử lý.`;
      } else if (liveExec.status === 'error') {
        replyText = `Dây chuyền vừa dừng do lỗi tại "${liveExec.currentLocation}": ${liveExec.errorMessage || liveExec.currentAction}.`;
      } else {
        replyText = `Hệ thống đang ở trạng thái ${liveExec.status.toUpperCase()} (${liveExec.progressPct}%). Tổng cộng có ${readyTrends.length} video Douyin MP4 thật sẵn sàng, ${state.projects.length} dự án sản xuất, ${finalVideos.length} video thành phẩm trong BQI_P11/06_FINAL_VIDEOS/, và ${failedJobs} tác vụ lỗi. Sự kiện gần nhất: ${latestLog?.message || 'Chưa có.'}`;
      }
      actionResult = {
        intent: 'check_progress',
        success: true,
        summary: replyText,
        data: {
          executionStatus: liveExec.status,
          progressPct: liveExec.progressPct,
          location: liveExec.currentLocation,
          finalVideoCount: finalVideos.length,
        },
      };
      break;
    }

    case 'export_and_locate': {
      const downloadUrls = finalVideos.slice(0, 8).map((f) => ({
        label: `${f.folder.includes('Shorts') ? 'Shorts 9:16' : 'Long 16:9'} · ${f.fileName} (${(f.sizeBytes / (1024 * 1024)).toFixed(2)} MB)`,
        url: f.downloadUrl,
        fileName: f.fileName,
        relativePath: f.relativePath,
      }));
      if (downloadUrls.length === 0) {
        replyText = `Thư mục lưu trữ có cấu trúc đang nằm tại ${tree.rootPath} (${tree.environmentMode === 'cloud_server' ? 'máy chủ đám mây' : 'máy cục bộ'}). Hiện chưa có video thành phẩm MP4 nào trong 06_FINAL_VIDEOS/.`;
      } else {
        replyText = `Đã tìm thấy ${downloadUrls.length} video thành phẩm trong ${tree.environmentMode === 'cloud_server' ? 'thư mục máy chủ' : 'máy cục bộ'} BQI_P11/06_FINAL_VIDEOS/. Bạn có thể bấm nút tải trực tiếp bên dưới về máy tính hoặc mở mục Lưu trữ & Dựng Video.`;
      }
      actionResult = {
        intent: 'export_and_locate',
        success: downloadUrls.length > 0,
        summary: replyText,
        navigateTo: 'video-production',
        downloadUrls,
        data: { rootPath: tree.rootPath, environmentMode: tree.environmentMode },
      };
      break;
    }

    case 'publish_control': {
      const pendingSlots = state.schedules.filter((s) => s.status === 'queued');
      if (pendingSlots.length === 0) {
        replyText = 'Hiện không có video nào đang chờ xác nhận đăng YouTube trong hàng đợi. Hãy hoàn tất biên tập một dự án trước.';
        actionResult = {
          intent: 'publish_control',
          success: false,
          summary: replyText,
          navigateTo: 'youtube-publishing',
        };
        break;
      }

      if (!routed.confirmPublish) {
        replyText = `Đang có ${pendingSlots.length} video (Long/Shorts) sẵn sàng chờ bạn xác nhận đăng lên YouTube (${pendingSlots.map((s) => s.title).join('; ')}). Hãy kiểm tra ở trang Xuất bản YouTube hoặc nói "Xác nhận đăng ngay".`;
        actionResult = {
          intent: 'publish_control',
          success: true,
          summary: replyText,
          navigateTo: 'youtube-publishing',
        };
        break;
      }

      if (!input.youtubeAccessToken) {
        replyText = 'Chưa có token YouTube OAuth hợp lệ trong phiên làm việc. Vui lòng bấm nút "Kết nối YouTube OAuth" trên thanh công cụ để cấp quyền tải lên.';
        actionResult = {
          intent: 'publish_control',
          success: false,
          summary: replyText,
          navigateTo: 'youtube-publishing',
        };
        break;
      }

      let uploadedCount = 0;
      const errs: string[] = [];
      for (const slot of pendingSlots.slice(0, 2)) {
        try {
          await publishScheduleToYouTube(slot.id, input.youtubeAccessToken, false);
          uploadedCount += 1;
        } catch (err) {
          errs.push(err instanceof Error ? err.message : String(err));
        }
      }
      replyText =
        uploadedCount > 0
          ? `Đã tải & xếp lịch ${uploadedCount} video lên kênh YouTube thành công và lưu biên bản vào BQI_P11/07_UPLOAD_HISTORY/.`
          : `Không thể đăng lên YouTube: ${errs[0] || 'Lỗi kết nối YouTube API.'}`;
      actionResult = {
        intent: 'publish_control',
        success: uploadedCount > 0,
        summary: replyText,
        navigateTo: 'youtube-publishing',
      };
      break;
    }

    case 'self_heal': {
      const healRes = await runAutonomousSelfHealCycle({
        youtubeAccessToken: input.youtubeAccessToken,
        trigger: 'assistant',
        allowDouyinReplenish: true,
      });
      const ytDiag = await diagnoseYouTubeConnection(input.youtubeAccessToken);
      updateSupervisorYouTubeStatus({
        ok: ytDiag.ok,
        code: ytDiag.code,
        message: ytDiag.message,
        activationUrl: ytDiag.activationUrl,
        analyticsActivationUrl: ytDiag.analyticsActivationUrl,
        grantedScopes: ytDiag.grantedScopes,
        channelTitle: ytDiag.channelTitle,
        checkedAt: ytDiag.checkedAt,
      });

      const repairSummary =
        healRes.repairs.length > 0
          ? `Đã tự khắc phục ${healRes.repairs.length} vấn đề: ${healRes.repairs.join(' ')}`
          : 'Không có tác vụ kẹt hay lịch quá hạn.';
      const ytNote = ytDiag.ok
        ? `YouTube API OK (${ytDiag.channelTitle}).`
        : `YouTube API (${ytDiag.code}): ${ytDiag.nextAction}`;
      replyText = `${repairSummary} ${ytNote}`;
      actionResult = {
        intent: 'self_heal',
        success: true,
        summary: replyText,
        navigateTo: !ytDiag.ok && ytDiag.code !== 'TOKEN_MISSING' ? 'youtube-publishing' : undefined,
        data: {
          repairs: healRes.repairs,
          youtubeCode: ytDiag.code,
          activationUrl: ytDiag.activationUrl,
        },
      };
      break;
    }

    default: {
      replyText =
        routed.replyHint?.trim() ||
        `Tôi là Trợ lý Điều phối Nền BQI.P11 (luôn hoạt động 24/7). Hiện hệ thống có ${readyTrends.length} video Douyin thật, ${state.projects.length} dự án và ${finalVideos.length} video thành phẩm. Bạn có thể yêu cầu: "Tìm 5 video Douyin phim ngắn", "Biên tập video mới nhất", "Tự khắc phục lỗi hệ thống", hoặc "Tải video thành phẩm về máy".`;
      actionResult = {
        intent: 'chat_reply',
        success: true,
        summary: replyText,
      };
      break;
    }
  }

  let audioUrl: string | undefined;
  if (input.speakReply !== false && replyText.trim()) {
    try {
      const spokenText = replyText
        .replace(/BQI_P11\/[A-Za-z0-9_/.]+/g, 'thư mục dự án')
        .replace(/https?:\/\/\S+/gi, 'liên kết trên màn hình')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/[*_`~#>|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 260);
      const rawDefaultVoice = state.settings.defaultVoiceProfile || 'storytelling';
      const assistantVoice: VoiceProfileId = VALID_VOICE_IDS.has(rawDefaultVoice)
        ? (rawDefaultVoice as VoiceProfileId)
        : 'storytelling';
      const tts = await synthesizeWithProviderFailover({
        text: spokenText,
        voiceProfile: assistantVoice,
        outputBasename: `assistant_reply_${Date.now()}`,
        emotionNote: 'Trợ lý điều phối quen thuộc, rõ ràng, ấm áp, tự nhiên bằng giọng kể chuyện chuẩn',
      });
      if (fs.existsSync(tts.filePath)) {
        audioUrl = tts.publicUrl;
      }
    } catch {
      // Text reply always succeeds even if free-tier TTS fails
    }
  }

  nexusStorage.appendLog({
    level: 'ai',
    code: 'VOICE_ASSISTANT_ACTION',
    agent: 'Trợ lý Giọng nói AI',
    message: `[${actionResult.intent}] "${cleanMsg.slice(0, 80)}" -> ${actionResult.success ? 'HOÀN TẤT' : 'LƯU Ý'}`,
  });

  return { replyText, audioUrl, actionResult };
}
