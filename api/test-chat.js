/**
 * Test Chat with the configured AI provider
 * Allows direct chat testing from the dashboard
 */

const geminiService = require('../lib/gemini-service');
const avatarService = require('../lib/avatar-service');
const imageService = require('../lib/image-service');
const quizService = require('../lib/quiz-service');

const { requireAdmin } = require('../lib/auth');

module.exports = async function handler(req, res) {
  if (!requireAdmin(req, res)) return;
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { message, apiKey, model } = req.body || {};

  if (typeof message !== 'string' || !message.trim() || message.length > 12000) {
    return res.status(400).json({ ok: false, error: 'Vui lòng cung cấp nội dung câu hỏi' });
  }

  // Fast-path: Lệnh trực tiếp /draw hoặc /ve
  if (/^\/(?:draw|image|ve|paint|art|gen)\s+/i.test(message)) {
    const startTime = Date.now();
    try {
      const { imageUrl, caption } = await imageService.generateArtwork(message, 'Bạn');
      const duration = Date.now() - startTime;
      return res.status(200).json({
        ok: true,
        answer: caption,
        photoUrl: imageUrl,
        durationMs: duration
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: `Lỗi tạo ảnh: ${err.message}` });
    }
  }

  // Fast-path: Đố vui / Đố mẹo nhanh
  const dashboardChatId = 'dashboard-quiz';
  const activeQuiz = await quizService.getActiveQuiz(dashboardChatId);
  const quizCmd = quizService.parseQuizCommand(message.trim(), { activeQuiz, isReplyToQuiz: false });
  if (quizCmd) {
    const startTime = Date.now();
    const quizResult = await quizService.handleQuizCommand(dashboardChatId, quizCmd, {
      playerKey: 'dashboard-user',
      senderName: 'Bạn'
    });
    if (quizResult?.message) {
      return res.status(200).json({
        ok: true,
        answer: quizResult.message,
        durationMs: Date.now() - startTime
      });
    }
  }

  try {
    const startTime = Date.now();

    const { action, search } = await geminiService.generateAnswerWithAction(`[Bạn]: ${message}`, {
      apiKey: apiKey || process.env.GEMINI_API_KEY,
      model: model || process.env.GEMINI_MODEL,
      searchQuery: message,
      senderName: 'Bạn'
    });
    const duration = Date.now() - startTime;

    if (action.type === 'SEND_AVATAR') {
      const avatarUrl = await avatarService.getBotAvatarUrl(req);
      const caption = action.text || avatarService.getAvatarCaption('Bạn', action.isOther);
      return res.status(200).json({
        ok: true,
        answer: caption,
        photoUrl: avatarUrl,
        durationMs: duration
      });
    }

    if (action.type === 'GENERATE_IMAGE') {
      const imageUrl = imageService.buildImageUrl(action.imagePrompt);
      const caption = action.text || `Dạ tranh của bạn đây nè! 🎨✨`;
      return res.status(200).json({
        ok: true,
        answer: caption,
        photoUrl: imageUrl,
        durationMs: duration
      });
    }

    return res.status(200).json({
      ok: true,
      answer: action.text,
      search: search || null,
      durationMs: duration
    });
  } catch (err) {
    console.error('Lỗi khi test chat AI:', err);

    // Fallback: Nếu Gemini lỗi nhưng người dùng hỏi ảnh đại diện theo keyword
    if (avatarService.isBotPhotoRequest(message)) {
      const isOther = avatarService.isOtherPhotoRequest(message);
      const avatarUrl = await avatarService.getBotAvatarUrl(req);
      const caption = avatarService.getAvatarCaption('Bạn', isOther);
      return res.status(200).json({
        ok: true,
        answer: caption,
        photoUrl: avatarUrl,
        durationMs: 50
      });
    }

    return res.status(500).json({
      ok: false,
      error: err.message
    });
  }
};
