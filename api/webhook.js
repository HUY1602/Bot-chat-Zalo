/**
 * Main Zalo Webhook Handler for Vercel Serverless Function
 * Endpoint: POST /api/webhook
 */

const botService = require('../lib/bot-service');
const geminiService = require('../lib/gemini-service');
const memoryService = require('../lib/memory-service');
const avatarService = require('../lib/avatar-service');
const imageService = require('../lib/image-service');
const reminderService = require('../lib/reminder-service');
const { parseReminderEditCommand } = require('../lib/reminder-commands');
const dailyDigestService = require('../lib/daily-digest-service');
const weatherService = require('../lib/weather-service');
const quizService = require('../lib/quiz-service');

const { requireWebhook } = require('../lib/auth');

function isZaloAdmin(userId) {
  const raw = (process.env.ADMIN_ZALO_IDS || '').trim();
  if (!raw) return true;
  const allowed = raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  return allowed.length === 0 || (Boolean(userId) && allowed.includes(String(userId)));
}
const stateStore = require('../lib/state-store');

function normalizeCompletedArtCaption(rawCaption, senderName) {
  const name = senderName && senderName !== 'Thành viên' ? senderName : 'anh';
  const text = String(rawCaption || '').trim();
  if (!text || /(?:đang\s+vẽ|vẽ\s+liền|chờ\s+em|đợi\s+em)/iu.test(text)) {
    return `Dạ Bọt biển vẽ xong tranh cho ${name} rồi nè! 🎨✨`;
  }
  return text;
}

/**
 * Tải ảnh AI về trước và gửi trực tiếp vào Zalo qua 3 lớp dự phòng:
 * 1. Upload binary (multipart/form-data) trực tiếp lên Zalo sendPhoto
 * 2. Lưu tạm lên Redis/hosted endpoint /api/image?id=xxx.jpg để Zalo tải nhanh
 * 3. Gửi URL gốc đã vẽ (nếu khả dụng)
 */
async function deliverGeneratedImage(req, chatId, promptOrUrl, caption, replyToMsgId, options = {}) {
  botService.sendChatAction(chatId, 'upload_photo').catch(() => {});
  const primaryUrl = options.imageUrl || (String(promptOrUrl || '').startsWith('http') ? promptOrUrl : imageService.buildImageUrl(promptOrUrl));
  const fetched = typeof imageService.fetchBestGeneratedImage === 'function'
    ? await imageService.fetchBestGeneratedImage(options.prompt || promptOrUrl, { primaryUrl })
    : await imageService.fetchGeneratedImage(primaryUrl);
  let hostedUrl = null;

  if (fetched?.buffer) {
    try {
      const uploadRes = await botService.sendPhotoBuffer(chatId, fetched.buffer, {
        caption,
        filename: `artwork.${fetched.ext}`,
        mimeType: fetched.mimeType,
        replyToMsgId
      });
      if (uploadRes?.ok === true) {
        return { method: 'multipart', ok: true };
      }
      console.warn('[Image Delivery] sendPhotoBuffer thất bại:', JSON.stringify(uploadRes));
    } catch (err) {
      console.warn('[Image Delivery] Lỗi sendPhotoBuffer:', err.message);
    }

    try {
      const saved = await imageService.saveTempImage(fetched.buffer, fetched.mimeType);
      if (saved?.id) {
        hostedUrl = imageService.buildHostedImageUrl(req, saved.id, saved.ext);
        const hostedRes = await botService.sendPhoto(chatId, hostedUrl, caption, replyToMsgId);
        if (hostedRes?.ok === true) {
          return { method: 'hosted', ok: true, hostedUrl };
        }
        console.warn('[Image Delivery] sendPhoto hostedUrl thất bại:', JSON.stringify(hostedRes));
      }
    } catch (err) {
      console.warn('[Image Delivery] Lỗi gửi qua hostedUrl:', err.message);
    }
  }

  const directUrl = fetched?.sourceUrl || primaryUrl;
  try {
    const directRes = await botService.sendPhoto(chatId, directUrl, caption, replyToMsgId);
    if (directRes?.ok === true) {
      return { method: 'directUrl', ok: true };
    }
    console.warn('[Image Delivery] sendPhoto directUrl thất bại:', JSON.stringify(directRes));
  } catch (err) {
    console.warn('[Image Delivery] Lỗi sendPhoto directUrl:', err.message);
  }

  const fallbackUrl = hostedUrl || directUrl;
  await botService.sendMessage(chatId, `${caption}\n\n🔗 Bấm vào đây để xem ảnh: ${fallbackUrl}`, replyToMsgId);
  return { method: 'linkFallback', ok: false, url: fallbackUrl };
}

/**
 * Clean up @mentions or bot name prefix from message text
 * @param {string} rawText 
 * @returns {string}
 */
/**
 * Trích xuất link hình ảnh và thông tin trích dẫn từ sự kiện webhook
 * Hỗ trợ cả trường hợp gửi ảnh trực tiếp và trả lời (quote/reply) tin nhắn ảnh
 * @param {object} payload - Toàn bộ request body
 * @param {object} event - Đối tượng sự kiện
 * @param {object} message - Đối tượng tin nhắn
 * @returns {{ imageUrl: string|null, quoteText: string, quotedSender: string }}
 */
function extractImageAndQuote(payload = {}, event = {}, message = {}) {
  let imageUrl = null;
  let quoteText = '';
  let quotedSender = '';

  // 1. Kiểm tra hình ảnh trực tiếp trong tin nhắn hiện tại
  if (message.photo_url) {
    imageUrl = message.photo_url;
  } else if (typeof message.photo === 'string' && message.photo.startsWith('http')) {
    imageUrl = message.photo;
  } else if (Array.isArray(message.photo) && message.photo.length > 0) {
    const best = message.photo[message.photo.length - 1];
    imageUrl = best?.url || (typeof best === 'string' ? best : null);
  } else if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    for (const att of message.attachments) {
      const u = att.url || att.photo_url || att.payload?.url;
      if (u) { imageUrl = u; break; }
    }
  }

  // 2. Kiểm tra tin nhắn được trích dẫn / trả lời (Quote / Reply)
  const quoteCandidates = [
    message.reply_to_message,
    message.quote,
    message.reply,
    message.quoted_message,
    message.message_reply,
    message.quote_message,
    event.reply_to_message,
    event.quote,
    event.quote_message,
    payload.reply_to_message,
    payload.quote
  ].filter(Boolean);

  let quotedObj = quoteCandidates.length > 0 ? quoteCandidates[0] : null;

  // Nếu quote là chuỗi JSON được serialize
  if (typeof quotedObj === 'string' && (quotedObj.startsWith('{') || quotedObj.startsWith('['))) {
    try {
      quotedObj = JSON.parse(quotedObj);
    } catch (e) {}
  }

  if (quotedObj && typeof quotedObj === 'object') {
    // Trích xuất tên người được quote
    quotedSender = quotedObj.from?.display_name || quotedObj.from?.name || quotedObj.sender_name || '';

    // Nếu tin nhắn hiện tại chưa có ảnh, tìm ảnh trong tin nhắn được trích dẫn
    if (!imageUrl) {
      if (quotedObj.photo_url) {
        imageUrl = quotedObj.photo_url;
      } else if (typeof quotedObj.photo === 'string' && quotedObj.photo.startsWith('http')) {
        imageUrl = quotedObj.photo;
      } else if (Array.isArray(quotedObj.photo) && quotedObj.photo.length > 0) {
        const best = quotedObj.photo[quotedObj.photo.length - 1];
        imageUrl = best?.url || (typeof best === 'string' ? best : null);
      } else if (quotedObj.url && /^https?:\/\//i.test(quotedObj.url)) {
        imageUrl = quotedObj.url;
      } else if (quotedObj.thumb_url || quotedObj.thumbnail_url) {
        imageUrl = quotedObj.thumb_url || quotedObj.thumbnail_url;
      } else if (quotedObj.image_url) {
        imageUrl = quotedObj.image_url;
      } else if (Array.isArray(quotedObj.attachments) && quotedObj.attachments.length > 0) {
        for (const att of quotedObj.attachments) {
          const u = att.url || att.photo_url || att.payload?.url;
          if (u) { imageUrl = u; break; }
        }
      }
    }

    // Tạo ngữ cảnh trích dẫn văn bản
    const rawQuoteText = quotedObj.text || quotedObj.caption || '';
    if (rawQuoteText) {
      quoteText = quotedSender
        ? `[Đang trả lời tin nhắn của ${quotedSender}: "${rawQuoteText}"]`
        : `[Đang trả lời tin nhắn: "${rawQuoteText}"]`;
    } else if (imageUrl) {
      quoteText = quotedSender
        ? `[Đang trả lời hình ảnh do ${quotedSender} gửi]`
        : `[Đang trả lời một hình ảnh]`;
    }
  }

  // 3. Fallback tìm kiếm đệ quy mọi URL ảnh trong quotedObj nếu vẫn chưa thấy
  if (!imageUrl && quotedObj) {
    function findImageUrl(obj, depth = 0) {
      if (!obj || depth > 5) return null;
      if (typeof obj === 'string') {
        if (/^https?:\/\/[^\s"'<>]+\.(?:jpe?g|png|webp|gif)(?:\?[^\s"'<>]*)?/i.test(obj) ||
            (obj.startsWith('http') && (obj.includes('zdn.vn') || obj.includes('zalo') || obj.includes('photo')))) {
          return obj;
        }
        return null;
      }
      if (typeof obj !== 'object') return null;
      for (const key of Object.keys(obj)) {
        const res = findImageUrl(obj[key], depth + 1);
        if (res) return res;
      }
      return null;
    }
    imageUrl = findImageUrl(quotedObj, 0);
  }

  return { imageUrl, quoteText, quotedSender };
}

function cleanMention(rawText) {
  if (!rawText) return '';
  let cleaned = rawText.trim();

  // 1. Remove Zalo encoded mention tags like [@oa_id] or [@user_id]
  cleaned = cleaned.replace(/\[@[^\]]+\]\s*/g, '');

  // 2. Remove known bot names / aliases anywhere in text (with or without @)
  cleaned = cleaned.replace(/@?Bot\s*bi[eể]n\s*n[eè]\b/gi, '');
  cleaned = cleaned.replace(/@?Bọt\s*biển\s*(?:cute)?\b/gi, '');
  cleaned = cleaned.replace(/@?Bot\s+Vạn\s+Năng\b/gi, '');
  cleaned = cleaned.replace(/@?bot\.UOOvNGDv\b/gi, '');

  // 3. Remove any remaining @mention tag (e.g. "@Bot bien ne bạn là ai" -> "bạn là ai")
  cleaned = cleaned.replace(/^@[^:\n,?!]+?(\s+(?=[a-z\p{L}0-9/?!])|$)/iu, '');
  cleaned = cleaned.replace(/^@\S+\s*/i, '');
  cleaned = cleaned.replace(/\s*@\S+$/i, '');

  // 4. Strip leading/trailing punctuation or whitespace left after mention
  cleaned = cleaned.replace(/^[:,\-\s]+/, '').replace(/[:,\-\s]+$/, '');

  return cleaned.trim();
}


/**
 * Kiểm tra xem người dùng có đang yêu cầu tóm tắt cuộc trò chuyện không
 * @param {string} rawText 
 * @returns {boolean}
 */
function isSummaryRequest(rawText) {
  if (!rawText) return false;
  const clean = rawText.trim().toLowerCase();

  // 1. Lệnh trực tiếp
  if (/^\/(?:tomtat|summary|recap|brief)\b/i.test(clean)) return true;

  // 2. Không kích hoạt nếu đang yêu cầu tóm tắt tài liệu, bài viết, đoạn văn bên ngoài
  if (/(?:đoạn văn|văn bản|bài viết|bài báo|cuốn sách|truyện|bài thơ|link|nội dung sau|dưới đây)/i.test(clean)) {
    return false;
  }

  // 3. Mẫu câu tóm tắt cuộc trò chuyện / nhóm / tin nhắn
  if (/\b(?:tóm tắt|recap)\b.*?(?:cuộc trò chuyện|hội thoại|tin nhắn|đoạn chat|gần đây|nhóm|vừa rồi|nội dung|20 tin|lại)/i.test(clean)) {
    return true;
  }

  // 4. Mẫu câu ngắn: "tóm tắt", "tóm tắt giúp anh", "tóm tắt nha em", "tóm tắt đi", "tóm tắt hộ em"
  if (/^(?:hãy\s+)?(?:tóm tắt|recap)(?:\s+(?:giúp|hộ|cho|nha|nhé|nè|đi))?(?:\s+(?:anh|chị|em|bot|bọt biển))?$/i.test(clean)) {
    return true;
  }

  // 5. Câu hỏi tình hình nhóm: "nãy giờ mọi người nói gì thế", "vừa nói gì thế", "có chuyện gì vừa xảy ra"
  if (/(?:nãy giờ|vừa rồi)\s+(?:nhóm|mọi người|mng|các bạn)\s+(?:nói|bàn|trò chuyện)\s+gì/i.test(clean)) {
    return true;
  }

  if (/(?:có chuyện gì|vừa xảy ra chuyện gì)\s+(?:thế|vậy|hả)/i.test(clean)) {
    return true;
  }

  return false;
}

module.exports = async function handler(req, res) {
  // Allow health check via GET
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'active',
      service: 'Zalo Gemini Bot Webhook',
      timestamp: new Date().toISOString()
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!requireWebhook(req, res)) return;

  const payload = req.body || {};
  if (process.env.DEBUG_WEBHOOK === 'true') await memoryService.saveDebugWebhook(payload);

  // Extract event data (support standard Zalo Bot Platform & nested result & legacy OA)
  const event = payload.result || payload;
  const eventName = event.event_name || payload.event_name || '';

  // Extract message container
  const message = event.message || payload.message;
  if (!message) {
    // Other events (e.g. bot added to group, reaction, ping)
    console.log('Sự kiện không chứa tin nhắn text:', eventName);
    return res.status(200).json({ ok: true, note: 'Event acknowledged' });
  }

  // Extract fields
  const msgId = message.msg_id || message.message_id || event.msg_id || payload.msg_id;
  const rawText = message.text || message.caption || '';
  if (typeof rawText !== 'string') return res.status(400).json({ ok: false, error: 'Invalid message text' });
  const chat = message.chat || {};
  const chatId = chat.id || event.sender?.id || payload.chat_id;
  const chatType = String(chat.type || chat.chat_type || 'group').toLowerCase();

  // Extract sender information accurately from Zalo message.from
  const fromUser = message.from || event.sender || payload.sender || {};
  const senderName = fromUser.display_name || fromUser.name || fromUser.first_name || 'Thành viên';
  const userId = fromUser.id || fromUser.user_id || event.sender?.id || payload.sender?.id;

  if (!chatId) {
    console.warn('Không tìm thấy chat_id trong payload!');
    return res.status(200).json({ ok: false, error: 'Missing chat_id' });
  }

  const deliveryKey = msgId ? `zalo:delivery:${chatId}:${msgId}` : null;
  let deliveryToken;
  try {
    if (deliveryKey) {
      deliveryToken = await stateStore.claim(deliveryKey, 86400);
      if (!deliveryToken) return res.status(200).json({ ok: true, duplicate: true });
    }
    await dailyDigestService.registerChatForDigest(chatId);
  } catch (error) {
    if (deliveryToken) await stateStore.release(deliveryKey, deliveryToken).catch(() => {});
    return res.status(503).json({ ok: false, error: 'Không thể lưu trạng thái nhận tin; vui lòng thử lại.' });
  }

  // Quản lý hiển thị trạng thái "đang soạn tin..." (Typing indicator) trên Zalo
  let typingTimer = null;
  const startTyping = () => {
    botService.sendChatAction(chatId, 'typing').catch(err => {
      console.warn('[sendChatAction Error]:', err.message);
    });
    // Zalo tự tắt trạng thái sau ~5s, tự động refresh mỗi 4s nếu tác vụ suy nghĩ kéo dài
    if (!typingTimer) {
      typingTimer = setInterval(() => {
        botService.sendChatAction(chatId, 'typing').catch(() => {});
      }, 4000);
    }
  };

  const stopTyping = () => {
    if (typingTimer) {
      clearInterval(typingTimer);
      typingTimer = null;
    }
  };

  // Kích hoạt ngay lập tức để người dùng thấy bot đang soạn tin
  let userQuery = cleanMention(rawText);
  try {
    startTyping();

    // Extract image and quoted message context (Vision & Contextual Reply)
    const { imageUrl, quoteText } = extractImageAndQuote(payload, event, message);
    let imageBuffer = null;
    if (imageUrl) {
      console.log(`[Vision] Phát hiện hình ảnh đính kèm: ${imageUrl}`);
      imageBuffer = await geminiService.fetchImageAsBase64(imageUrl);
      if (imageBuffer) {
        console.log(`[Vision] Nạp ảnh thành công (MIME: ${imageBuffer.mimeType}, Base64: ${imageBuffer.data.length} chars)`);
      }
    }

    // Process text message
    if (!userQuery && imageBuffer) {
      userQuery = 'Hãy quan sát kỹ bức ảnh này và mô tả, phân tích hoặc nhận xét chi tiết giúp anh nhé!';
    }
    console.log(`[Chat ${chatId} (${chatType})] Từ ${senderName}: "${rawText}" -> Câu hỏi: "${userQuery}"${imageUrl ? ' [KÈM ẢNH]' : ''}`);

    // 0. Built-in command: /reset, /clear hoặc /forget (xóa bộ nhớ trò chuyện)
    if (userQuery === '/reset' || userQuery === '/clear' || userQuery === '/forget' || userQuery === '/quen') {
      if (!isZaloAdmin(userId)) {
        await botService.sendMessage(chatId, `Dạ chỉ Admin nhóm mới có quyền làm mới bộ nhớ trò chuyện của cả nhóm nha ${senderName} ơi! 🫧`, msgId);
        return res.status(200).json({ ok: false, error: 'Admin required' });
      }
      await memoryService.clearHistory(chatId);
      const resetText = `Dạ em đã làm mới bộ nhớ của nhóm mình rồi nè anh ơi! Giờ tụi mình bắt đầu câu chuyện mới nghen 🫧✨`;
      await botService.sendMessage(chatId, resetText, msgId);
      return res.status(200).json({ ok: true });
    }

    // 0.5 Built-in command: /id (Tra cứu nhanh Zalo Bot User ID & Chat ID)
    if (/^\/(?:id|myid|userid)\b/i.test(userQuery)) {
      const adminLabel = process.env.ADMIN_ZALO_IDS ? (isZaloAdmin(userId) ? ' (Admin)' : '') : '';
      const idText = `🪪 Thông tin định danh Zalo Bot của ${senderName}:\n• User ID: ${userId || 'Không xác định'}${adminLabel}\n• Chat ID: ${chatId}`;
      await botService.sendMessage(chatId, idText, msgId);
      return res.status(200).json({ ok: true, action: 'getId' });
    }

    // 1. Built-in command: /start hoặc /help
    if (userQuery === '/start' || userQuery === '/help' || userQuery === '!help') {
      const helpText = `Chào ${senderName} nè! Em là Bọt biển cute 🫧✨\n\nEm là trợ lý AI trong nhóm Zalo này, anh cần gì cứ hỏi em nha!\n\n📌 Các tính năng của em:\n• Hỏi đáp thông minh: Gõ @tên_bot kèm câu hỏi hoặc Reply tin nhắn của em\n• 🎯 Đố vui & Đố mẹo nhanh: /dovui [chủ đề], /domeo, /goiy, /boqua, /bxh\n• ☀️ Điểm tin sáng 7h30: Tự động gửi lời chúc & thời tiết mỗi sáng (/morning, /diemtin on/off, /diemtin city Hà Nội)\n• 🌤️ Thời tiết: /thoitiet <tỉnh/thành phố> (ví dụ: /thoitiet Đà Nẵng)\n• ⏰ Hẹn giờ & Nhắc việc: "nhắc anh 10 phút nữa uống nước", /reminders, /huynhac\n• 🔁 Nhắc lặp: /repeat daily 08:00 uống nước; /repeat weekly mon 08:00 họp\n• ⏳ Hoãn: /hoannhac ID 15m | ✏️ Sửa: /suanhac ID gio 08:30\n• 📝 Tóm tắt hội thoại: /tomtat, /summary\n• 🎨 Vẽ tranh AI: "vẽ + mô tả" hoặc "/draw ..."\n• 📸 Xem ảnh của em: "cho xem ảnh bot", "xem mặt bot"\n• /id: Xem User ID & Chat ID | /ping: Kiểm tra bot | /reset: Xóa bộ nhớ`;
      await botService.sendMessage(chatId, helpText, msgId);
      return res.status(200).json({ ok: true });
    }

    // 1.5 Built-in command: /morning, /diemtin (bật/tắt/đổi thành phố/xem trước) & /thoitiet
    const diemtinSubMatch = userQuery.match(/^\/(?:morning|diemtin)\s+(.+)$/i);
    if (diemtinSubMatch) {
      const arg = diemtinSubMatch[1].trim();
      if (/^(?:on|bat|bật|mo|mở)$/i.test(arg)) {
        await dailyDigestService.updateChatDigestSettings(chatId, { enabled: true });
        await botService.sendMessage(chatId, `☀️ Dạ em đã BẬT điểm tin buổi sáng 7h30 cho nhóm mình rồi nè! 🫧`, msgId);
        return res.status(200).json({ ok: true, action: 'digestEnable' });
      }
      if (/^(?:off|tat|tắt|dung|dừng)$/i.test(arg)) {
        await dailyDigestService.updateChatDigestSettings(chatId, { enabled: false });
        await botService.sendMessage(chatId, `🔕 Dạ em đã TẮT điểm tin buổi sáng 7h30 cho cuộc trò chuyện này rồi ạ. Khi nào cần bật lại anh gõ /diemtin on nha! 🫧`, msgId);
        return res.status(200).json({ ok: true, action: 'digestDisable' });
      }
      const cityArg = arg.replace(/^(?:city|thanh\s*pho|thành\s*phố|set)\s+/i, '').trim();
      const weather = await weatherService.resolveCityAndGetWeather(cityArg);
      if (!weather) {
        await botService.sendMessage(chatId, `Ui em chưa tìm thấy địa điểm "${cityArg}" rồi ${senderName} ơi 🥺 Anh thử nhập tên thành phố rõ hơn (ví dụ: /diemtin city Đà Nẵng) nha!`, msgId);
        return res.status(200).json({ ok: false, action: 'digestCityNotFound' });
      }
      await dailyDigestService.updateChatDigestSettings(chatId, { city: cityArg, enabled: true });
      await botService.sendMessage(chatId, `📍 Đã đặt thành phố dự báo thời tiết buổi sáng cho nhóm là ${weather.cityName} rồi nè ${senderName} ơi! 🫧`, msgId);
      return res.status(200).json({ ok: true, action: 'digestSetCity', city: weather.cityName });
    }

    const weatherQueryMatch = userQuery.match(/^\/thoitiet(?:\s+(.+))?$/i);
    if (weatherQueryMatch) {
      const rawCity = (weatherQueryMatch[1] || '').trim();
      if (/^set\s+/i.test(rawCity)) {
        const setCity = rawCity.replace(/^set\s+/i, '').trim();
        const weather = await weatherService.resolveCityAndGetWeather(setCity);
        if (!weather) {
          await botService.sendMessage(chatId, `Ui em chưa tìm thấy địa điểm "${setCity}" rồi ${senderName} ơi 🥺`, msgId);
          return res.status(200).json({ ok: false, action: 'weatherSetNotFound' });
        }
        await dailyDigestService.updateChatDigestSettings(chatId, { city: setCity });
        await botService.sendMessage(chatId, `📍 Đã cập nhật thành phố thời tiết mặc định cho nhóm là ${weather.cityName}!\n\n${dailyDigestService.formatWeatherSection(weather)}`, msgId);
        return res.status(200).json({ ok: true, action: 'weatherSetCity' });
      }
      const settings = await dailyDigestService.getChatDigestSettings(chatId);
      const targetCity = rawCity || settings.city || process.env.DEFAULT_WEATHER_CITY || 'hanoi';
      const weather = await weatherService.resolveCityAndGetWeather(targetCity);
      if (!weather) {
        await botService.sendMessage(chatId, `Ui em chưa tìm thấy thời tiết của "${targetCity}" rồi ${senderName} ơi 🥺 Anh thử nhập tên thành phố rõ hơn nha!`, msgId);
        return res.status(200).json({ ok: false, action: 'weatherNotFound' });
      }
      await botService.sendMessage(chatId, dailyDigestService.formatWeatherSection(weather), msgId);
      return res.status(200).json({ ok: true, action: 'weatherCheck', city: weather.cityName });
    }

    if (/^\/(?:morning|diemtin|chao)\b/i.test(userQuery) || /^(?:điểm tin sáng|xem điểm tin|dự báo thời tiết hôm nay)$/i.test(userQuery)) {
      const dtParts = dailyDigestService.getVietnamDateTimeParts();
      const digestMsg = await dailyDigestService.composeMorningDigestMessage(chatId, dtParts);
      await botService.sendMessage(chatId, digestMsg, msgId);
      return res.status(200).json({ ok: true, action: 'morningDigest' });
    }

    // 2. Built-in command: /ping
    if (userQuery === '/ping') {
      const memStatus = memoryService.getMemoryStatus();
      const pingText = `🏓 Pong! Em vẫn ở đây nè ⚡ Hệ thống chạy mượt lắm ạ 🫧\n💾 Bộ nhớ: ${memStatus.provider}`;
      await botService.sendMessage(chatId, pingText, msgId);
      return res.status(200).json({ ok: true });
    }

    // Edits must be routed before creation, without using AI to select a reminder.
    const editCommand = parseReminderEditCommand(userQuery);
    if (editCommand !== null) {
      if (!editCommand.ok) {
        await botService.sendMessage(chatId, editCommand.error, msgId);
        return res.status(200).json({ ok: false, action: 'editReminderHelp' });
      }
      const result = await reminderService.updateReminder(chatId, editCommand.id, userId || null, editCommand.changes);
      if (!result.ok) {
        const errors = {
          busy: 'Lịch này đang được xử lý. Hãy thử lại sau một lát.',
          not_found: 'Không tìm thấy lịch của bạn trong nhóm này. Dùng /reminders để kiểm tra ID; bạn chỉ sửa được lịch do mình tạo.',
          completed: 'Lịch đã gửi. Bạn có thể hoãn để nhận lại bằng /hoannhac ID 15m trong vòng 24 giờ.',
          invalid: 'Thay đổi không hợp lệ. Dùng /hoannhac ID 15m hoặc /suanhac ID gio 08:30.'
        };
        await botService.sendMessage(chatId, errors[result.reason] || 'Chưa thể cập nhật lịch.', msgId);
        return res.status(200).json({ ok: false, action: 'updateReminder', reason: result.reason });
      }
      const updated = result.reminder;
      const statusNote = updated.status === 'failed' ? '\n⚠️ Lịch vẫn tạm dừng do gửi lỗi. Hãy sửa giờ hoặc hoãn để thử lại.' : '';
      const recurringNote = updated.recurrence ? `\n🔁 ${reminderService.formatRecurrence(updated.recurrence)}. Thay đổi giờ/hoãn chỉ áp dụng cho lần nhắc kế tiếp.` : '';
      await botService.sendMessage(chatId, `✅ Đã cập nhật lịch nhắc.\n📌 ${updated.task}\n🕒 ${reminderService.formatTimeVN(updated.scheduledTime)}\n🔑 ID: ${updated.id}${recurringNote}${statusNote}`, msgId);
      return res.status(200).json({ ok: true, action: 'updateReminder', reminderId: updated.id });
    }

    // 2.3 Xem danh sách nhắc việc: /reminders, /dsnhac hoặc "danh sách nhắc việc"
    if (reminderService.isListRemindersRequest(userQuery)) {
      const reminders = await reminderService.listReminders(chatId);
      if (reminders.length === 0) {
        const noRemindText = `Dạ hiện tại nhóm mình chưa có lịch hẹn hay nhắc việc nào đang chờ nè ${senderName} ơi! ⏰✨\n\nanh có thể nhắn ví dụ: "nhắc anh 15 phút nữa nộp báo cáo" để em ghi nhớ nha! 🥰`;
        await botService.sendMessage(chatId, noRemindText, msgId);
      } else {
        const listItems = reminders.map((r, i) => {
          const diffMs = r.scheduledTime - Date.now();
          const relStr = r.status === 'failed' ? 'Gửi thất bại sau 5 lần; sửa giờ/hoãn để thử lại' : reminderService.formatRelativeTime(diffMs);
          return `${i + 1}. 📌 ${r.task}\n   🕒 ${reminderService.formatTimeVN(r.scheduledTime)} (${relStr})${r.recurrence ? `\n   🔁 ${reminderService.formatRecurrence(r.recurrence)}` : ''}\n   👤 Nhắc: ${r.targetName}\n   🔑 ID: ${r.id}`;
        }).join('\n\n');

        const listText = `⏰ DANH SÁCH NHẮC VIỆC ĐANG CHỜ CỦA NHÓM NÈ:\n\n${listItems}\n\n💡 Để hủy nhắc việc, anh gõ: /huynhac [ID] hoặc /huynhac all (hủy các lịch của bạn). Hoãn: /hoannhac ID 15m; sửa nội dung: /suanhac ID noi-dung Nội dung mới`;
        await botService.sendMessage(chatId, listText, msgId);
      }
      return res.status(200).json({ ok: true, action: 'listReminders' });
    }

    // 2.4 Hủy nhắc việc: /huynhac, /cancelremind hoặc "hủy nhắc việc"
    if (reminderService.isCancelReminderRequest(userQuery)) {
      const idMatch = userQuery.match(/\b(remind_[a-z0-9_]+)\b/i);
      const isAll = /\ball\b|tất\s*cả|toàn\s*bộ/i.test(userQuery);
      const targetId = idMatch ? idMatch[1] : (isAll ? 'all' : null);
      if (!targetId) {
        await botService.sendMessage(chatId, 'Hãy nhập /huynhac [ID] hoặc /huynhac all để hủy các nhắc việc của bạn.', msgId);
        return res.status(200).json({ ok: true, action: 'cancelReminderHelp' });
      }

      const cancelRes = await reminderService.cancelReminder(chatId, targetId, userId || null);
      const cancelText = cancelRes.count > 0
        ? `Dạ Bọt biển đã hủy thành công ${cancelRes.count} lịch nhắc cho nhóm mình rồi nè ${senderName} ơi! 🫧`
        : `Dạ em không tìm thấy lịch nhắc nào cần hủy trong nhóm mình nè ${senderName} ơi! 🥰`;

      await botService.sendMessage(chatId, cancelText, msgId);
      return res.status(200).json({ ok: true, action: 'cancelReminder' });
    }

    // 2.5 Hẹn giờ & Nhắc việc thông minh (/remind hoặc ngôn ngữ tự nhiên)
    if (reminderService.isReminderRequest(userQuery)) {
      console.log(`[Reminder Request] Từ ${senderName}: "${userQuery}"`);
      const parseResult = await reminderService.parseReminder(userQuery, senderName);

      if (parseResult.ok && parseResult.scheduledTime) {
        const reminder = await reminderService.createReminder({
          chatId,
          senderName,
          userId,
          targetName: parseResult.targetName,
          task: parseResult.task,
          scheduledTime: parseResult.scheduledTime,
          recurrence: parseResult.recurrence || null,
          timeFormatted: parseResult.timeFormatted,
          msgId
        });

        const confirmMsg = reminderService.buildConfirmationMessage(reminder);
        await botService.sendMessage(chatId, confirmMsg, msgId);

        // Lưu vào bộ nhớ ngữ cảnh hội thoại
        await memoryService.addTurn(
          chatId,
          `[${senderName}]: ${userQuery}`,
          `[Em đã đặt lịch nhắc "${reminder.task}" vào lúc ${reminder.timeFormatted} cho ${reminder.targetName}]`
        );

        // Nếu hẹn trong thời gian rất ngắn (dưới 25 giây), chạy hẹn giờ trong tiến trình hiện tại nếu còn sống
        if (!process.env.VERCEL && parseResult.delayMs <= 25000) {
          setTimeout(async () => {
            try {
              await reminderService.checkAndTriggerReminders();
            } catch (e) {}
          }, parseResult.delayMs);
        }

        return res.status(200).json({ ok: true, action: 'createReminder', reminderId: reminder.id });
      } else {
        if (parseResult.error && reminderService.parseRecurringReminder(userQuery) !== null) {
          await botService.sendMessage(chatId, parseResult.error, msgId);
          return res.status(200).json({ ok: false, action: 'recurringReminderHelp' });
        }
        const guideText = `Ui, ${senderName} ơi, em chưa hiểu rõ thời gian anh muốn hẹn nè 🥺\n\nanh có thể nhắn rõ hơn, ví dụ:\n• "nhắc anh 10 phút nữa uống nước"\n• "nhắc em mai 8h sáng nộp báo cáo"\n• "nhắc nhóm 15h30 chiều nay họp"\n• Hoặc dùng lệnh: /remind 15m đi ăn cơm`;
        await botService.sendMessage(chatId, guideText, msgId);
        return res.status(200).json({ ok: false, error: 'Could not parse reminder time' });
      }
    }

    // 2.6 Fast-path: Lệnh trực tiếp /draw hoặc /ve (không cần qua AI phân tích ý định)
    if (/^\/(?:draw|image|ve|paint|art|gen)\s+/i.test(userQuery)) {
      console.log(`[Fast-path Draw] ${senderName} yêu cầu vẽ tranh: "${userQuery}"`);
      try {
        const { imageUrl, rawPrompt, enhancedPrompt, caption } = await imageService.generateArtwork(userQuery, senderName);
        console.log(`[Image Generated] URL: ${imageUrl}`);

        const finalCaption = normalizeCompletedArtCaption(caption, senderName);
        const delivery = await deliverGeneratedImage(req, chatId, enhancedPrompt || imageUrl, finalCaption, msgId, { imageUrl, prompt: enhancedPrompt });

        await memoryService.addTurn(
          chatId,
          `[${senderName}]: ${userQuery}`,
          `[Em đã vẽ tranh "${rawPrompt}" và gửi ảnh thành công cho ${senderName}]`
        );

        return res.status(200).json({ ok: true, action: 'generateArtwork', deliveryMethod: delivery.method });
      } catch (drawErr) {
        console.error('Lỗi khi vẽ tranh AI:', drawErr);
        await botService.sendMessage(
          chatId,
          `Ui, em vẽ tranh bị vướng chút trục trặc rồi ${senderName} ơi 🥺 (${drawErr.message}). anh thử lại sau một lát nha!`,
          msgId
        );
        return res.status(200).json({ ok: false, error: drawErr.message });
      }
    }


    // 2.7 Tóm tắt cuộc trò chuyện (20 tin nhắn gần nhất): /tomtat, /summary, /recap hoặc ngôn ngữ tự nhiên
    if (isSummaryRequest(userQuery)) {
      console.log(`[Summary Request] Từ ${senderName}: "${userQuery}"`);
      const countMatch = userQuery.match(/(\d+)\s*(?:tin|tin nhắn|câu)/i);
      const count = countMatch ? Math.min(Math.max(parseInt(countMatch[1], 10), 5), 50) : 20;

      const history = await memoryService.getHistory(chatId);
      if (!history || history.length < 2) {
        const noHistoryText = `Dạ hiện tại nhóm mình chưa có đủ tin nhắn trò chuyện để em tóm tắt nè ${senderName} ơi! 🫧 Mọi người cùng trò chuyện thêm chút nữa rồi gọi em tóm tắt nha 🥰`;
        await botService.sendMessage(chatId, noHistoryText, msgId);
        return res.status(200).json({ ok: true, action: 'summaryEmpty' });
      }

      const recentMessages = history.slice(-count);
      const summaryText = await geminiService.summarizeConversation(recentMessages, senderName);

      await botService.sendMessage(chatId, summaryText, msgId);

      // Lưu vào bộ nhớ ngữ cảnh hội thoại
      await memoryService.addTurn(
        chatId,
        `[${senderName}]: ${userQuery}`,
        summaryText
      );

      return res.status(200).json({ ok: true, action: 'summarizeConversation', count: recentMessages.length });
    }

    // 2.8 Đố vui / Đố mẹo nhanh: /dovui, /domeo, /quiz, /goiy, /boqua, /bxh hoặc trả lời A/B/C/D
    if (userQuery && !imageBuffer) {
      const activeQuiz = await quizService.getActiveQuiz(chatId);
      const isReplyToQuiz = /ĐỐ\s+(?:MẸO|VUI)\s+NHANH|Gợi ý:\s*\/goiy|Bỏ qua:\s*\/boqua/iu.test(quoteText);
      const quizCmd = quizService.parseQuizCommand(userQuery, { activeQuiz, isReplyToQuiz });

      if (quizCmd) {
        const quizResult = await quizService.handleQuizCommand(chatId, quizCmd, {
          playerKey: userId || senderName,
          senderName
        });

        if (quizResult?.message) {
          await botService.sendMessage(chatId, quizResult.message, msgId);
          return res.status(200).json({ ok: true, action: quizResult.action || 'quiz' });
        }
      }
    }

    // 3. Nếu người dùng chỉ tag bot mà không hỏi gì và cũng không gửi kèm ảnh
    if (!userQuery && !imageBuffer) {
      const emptyText = `Dạ, ${senderName} gọi em ạ? 🫧 anh cần hỏi gì hoặc gửi hình ảnh nào cho em xem cứ nhắn nha!`;
      await botService.sendMessage(chatId, emptyText, msgId);
      return res.status(200).json({ ok: true });
    }

    // 4. Lấy lịch sử hội thoại gần nhất của chat này
    const history = await memoryService.getHistory(chatId);

    const userPrompt = `[${senderName}]${imageBuffer ? ' (kèm hình ảnh)' : ''}: ${userQuery}`;
    const contextualQuery = quoteText ? `${quoteText}\n${userPrompt}` : userPrompt;

    // Search, synthesis and source handling are shared with the dashboard.
    const { action } = await geminiService.generateAnswerWithAction(contextualQuery, {
      history,
      image: imageBuffer,
      searchQuery: userQuery,
      senderName
    });

    // 6. Xử lý các hành động ngữ nghĩa do Gemini quyết định
    if (action.type === 'SEND_AVATAR') {
      const avatarUrl = await avatarService.getBotAvatarUrl(req);
      const caption = action.text || avatarService.getAvatarCaption(senderName, action.isOther);
      console.log(`[Semantic Action: SEND_AVATAR] Gửi ảnh cho ${senderName} (${chatId}): ${avatarUrl} (isOther: ${action.isOther})`);

      try {
        const sendResult = await botService.sendPhoto(chatId, avatarUrl, caption, msgId);
        if (sendResult && sendResult.ok === false) {
          await botService.sendMessage(chatId, `${caption}\n\n🔗 ${avatarUrl}`, msgId);
        }
      } catch (photoErr) {
        console.error('Lỗi khi gọi sendPhoto:', photoErr.message);
        await botService.sendMessage(chatId, `${caption}\n\n🔗 ${avatarUrl}`, msgId);
      }

      await memoryService.addTurn(chatId, userPrompt, caption);
      return res.status(200).json({ ok: true, action: 'sendPhoto' });
    }

    if (action.type === 'GENERATE_IMAGE') {
      console.log(`[Semantic Action: GENERATE_IMAGE] Prompt: "${action.imagePrompt}"`);
      try {
        const imageUrl = imageService.buildImageUrl(action.imagePrompt);
        const caption = normalizeCompletedArtCaption(action.text, senderName);

        const delivery = await deliverGeneratedImage(req, chatId, action.imagePrompt, caption, msgId, { imageUrl, prompt: action.imagePrompt });

        await memoryService.addTurn(chatId, userPrompt, caption);
        return res.status(200).json({ ok: true, action: 'generateArtwork', deliveryMethod: delivery.method });
      } catch (drawErr) {
        console.error('Lỗi khi tải ảnh vẽ AI:', drawErr);
        await botService.sendMessage(chatId, `${action.text}\n\n(Ui, em gặp chút trục trặc khi tải ảnh: ${drawErr.message} 🥺)`, msgId);
        return res.status(200).json({ ok: false, error: drawErr.message });
      }
    }

    // 7. Trò chuyện thông thường (CHAT)
    await memoryService.addTurn(chatId, userPrompt, action.text);
    await botService.sendMessage(chatId, action.text, msgId);

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Lỗi khi xử lý tin nhắn:', err.message);
    // Keep the accepted delivery marker: retrying the whole handler could repeat a side effect.


    // Fallback thông minh: Nếu Gemini lỗi nhưng người dùng đang hỏi ảnh đại diện theo regex thì vẫn phục vụ ảnh!
    if (avatarService.isBotPhotoRequest(userQuery)) {
      try {
        const isOther = avatarService.isOtherPhotoRequest(userQuery);
        const avatarUrl = await avatarService.getBotAvatarUrl(req);
        const caption = avatarService.getAvatarCaption(senderName, isOther);
        await botService.sendPhoto(chatId, avatarUrl, caption, msgId);
        return res.status(200).json({ ok: true, fallback: 'avatar' });
      } catch (fErr) {}
    }

    // Thông báo lỗi thân thiện cho người dùng nếu xảy ra sự cố
    try {
      const errorMsg = `Ui, em bị lỗi rồi ${senderName} ơi 🥺. Anh thử nhắn lại sau chút nha!`;
      await botService.sendMessage(chatId, errorMsg, msgId);
    } catch (sendErr) {
      console.error('Không thể gửi tin nhắn báo lỗi:', sendErr);
    }

    // Luôn trả về 200 để Zalo không retry vô tận
    return res.status(200).json({ ok: false, error: err.message });
  } finally {
    stopTyping();
  }
};
