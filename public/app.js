/**
 * Dashboard Client Application
 */

document.addEventListener('DOMContentLoaded', () => {
  const webhookUrlInput = document.getElementById('webhook-url');
  const secretTokenInput = document.getElementById('secret-token');
  const btnUseCurrentDomain = document.getElementById('btn-use-current-domain');
  const webhookForm = document.getElementById('webhook-form');
  const btnSetWebhook = document.getElementById('btn-set-webhook');
  const btnTestWebhook = document.getElementById('btn-test-webhook');
  const webhookResult = document.getElementById('webhook-result');

  const systemBadge = document.getElementById('system-badge');
  const systemStatusText = document.getElementById('system-status-text');
  const pulseDot = systemBadge.querySelector('.pulse-dot');

  const botProfileBox = document.getElementById('bot-profile-box');
  const profileDetails = document.getElementById('profile-details');
  const btnRefreshInfo = document.getElementById('btn-refresh-info');
  const currentModelTag = document.getElementById('current-model-tag');

  const chatViewport = document.getElementById('chat-viewport');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const btnSendChat = document.getElementById('btn-send-chat');
  const btnTestSearch = document.getElementById('btn-test-search');
  const searchStatus = document.getElementById('search-status');
  function showSearchStatus(search) {
    if (!searchStatus || !search) return;
    const labels = { ok: 'Có dữ liệu', empty: 'Không có kết quả phù hợp', unavailable: 'Chưa tra cứu được',
      quota: 'Hết hạn mức', auth: 'Khóa không hợp lệ hoặc thiếu quyền', missing_key: 'Chưa cấu hình khóa',
      timeout: 'Quá thời gian chờ', blocked: 'Bị chặn truy cập', http: 'Dịch vụ lỗi', network: 'Lỗi kết nối' };
    const attempts = (search.attempts || []).map(item => `${item.provider}: ${labels[item.status] || item.status}`).join(' • ');
    searchStatus.textContent = `${labels[search.status] || search.status}${search.provider ? ` (${search.provider})` : ''}. ${attempts}`;
  }
  btnTestSearch?.addEventListener('click', async () => {
    btnTestSearch.disabled = true;
    searchStatus.textContent = 'Đang kiểm tra dịch vụ tra cứu…';
    try {
      const response = await fetch('/api/setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test_search', testPrompt: chatInput.value.trim() })
      });
      const data = await response.json();
      if (!response.ok || !data.search) throw new Error(data.error || 'Không chạy được kiểm tra');
      showSearchStatus(data.search);
    } catch (error) { searchStatus.textContent = error.message; }
    finally { btnTestSearch.disabled = false; }
  });


  // Auto populate webhook URL with current origin
  function fillCurrentOrigin() {
    const origin = window.location.origin;
    if (origin && !origin.includes('file://')) {
      webhookUrlInput.value = `${origin}/api/webhook`;
    }
  }

  fillCurrentOrigin();
  btnUseCurrentDomain.addEventListener('click', fillCurrentOrigin);

  // Fetch initial environment & bot status
  async function loadStatus() {
    try {
      const res = await fetch('/api/setup');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải cấu hình');

      if (data.ok && data.env) {
        if (data.env.hasZaloToken && (data.env.hasLlmKey || data.env.hasGeminiKey || data.env.hasFreeModelKey)) {
          pulseDot.className = 'pulse-dot online';
          systemStatusText.textContent = data.env.hasLlmKey
            ? 'Hệ Thống Sẵn Sàng · Ưu Tiên LLM Chính'
            : (data.env.hasFreeModelKey
              ? 'Hệ Thống Sẵn Sàng · Ưu Tiên FreeModel'
              : 'Hệ Thống Sẵn Sàng 24/7');
        } else {
          pulseDot.className = 'pulse-dot';
          systemStatusText.textContent = 'Cần Cấu Hình Biến Môi Trường';
        }

        if (data.env.preferredModel || data.env.geminiModel) {
          currentModelTag.textContent = data.env.preferredModel || data.env.geminiModel;
        }

        loadBotInfo(data.env);
      }
    } catch (err) {
      console.warn('Không thể kết nối API setup:', err);
      pulseDot.className = 'pulse-dot error';
      systemStatusText.textContent = 'Ngoại Tuyến / Lỗi';
    }
  }

  // Load Bot Profile from Zalo
  async function loadBotInfo(envInfo = {}) {
    profileDetails.innerHTML = `<div class="loading-spinner-small"></div> Đang tải thông tin bot...`;

    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_bot_info' })
      });
      const data = await res.json();

      if (data.ok && data.data) {
        const bot = data.data.result || data.data.data || data.data;
        const botName = bot.name || bot.display_name || bot.username || 'Zalo Bot';
        const botId = bot.id || bot.bot_id || 'Chưa định danh';

        let avatarLabel = '✨ Mặc định';
        if (envInfo.isRemoteAvatar) {
          avatarLabel = `☁️ ${envInfo.avatarSource} (${envInfo.avatarCount} ảnh 🎲)`;
        } else if (envInfo.hasCustomAvatar) {
          avatarLabel = `📁 Local (${envInfo.avatarCount} ảnh 🎲)`;
        }

        profileDetails.innerHTML = `
          <div class="profile-item" style="align-items: center;">
            <span>Ảnh đại diện:</span>
            <div style="display: flex; align-items: center; gap: 8px;">
              <a href="${escapeHtml(safeImageUrl(envInfo.avatarUrl) || '#')}" target="_blank" title="Bấm để xem ảnh gốc">
                <img src="${escapeHtml(safeImageUrl(envInfo.avatarUrl) || '')}" alt="Bot Avatar" style="width: 36px; height: 36px; border-radius: 50%; object-fit: cover; border: 2px solid #00D2FF; box-shadow: 0 0 10px rgba(0, 210, 255, 0.4); cursor: pointer;">
              </a>
              <span class="val" style="color: ${envInfo.hasCustomAvatar ? '#34d399' : '#f59e0b'}; font-size: 0.82rem;">
                ${escapeHtml(avatarLabel)}
              </span>
            </div>
          </div>
          <div class="profile-item">
            <span>Tên Bot:</span>
            <span class="val">🤖 ${escapeHtml(botName)}</span>
          </div>
          <div class="profile-item">
            <span>ID Bot:</span>
            <span class="val">${escapeHtml(botId)}</span>
          </div>
          <div class="profile-item">
            <span>Zalo Bot Token:</span>
            <span class="val" style="color: #34d399;">✅ Đã kết nối</span>
          </div>
          <div class="profile-item">
            <span>LLM API Chính:</span>
            <span class="val" style="color: ${envInfo.hasLlmKey ? '#34d399' : '#f59e0b'};">
              ${envInfo.hasLlmKey ? `✅ Ưu tiên · ${escapeHtml(envInfo.llmModel)}` : '⚠️ Chưa cấu hình'}
            </span>
          </div>
          <div class="profile-item">
            <span>Google Gemini Key (dự phòng):</span>
            <span class="val" style="color: ${envInfo.hasGeminiKey ? '#34d399' : '#f87171'};">
              ${envInfo.hasGeminiKey ? '✅ Đã kích hoạt' : '⚠️ Chưa cấu hình'}
            </span>
          </div>
          <div class="profile-item">
            <span>FreeModel API Key (${envInfo.hasLlmKey ? 'dự phòng' : 'ưu tiên'}):</span>
            <span class="val" style="color: ${envInfo.hasFreeModelKey ? '#34d399' : '#f59e0b'};">
              ${envInfo.hasFreeModelKey ? `✅ ${envInfo.hasLlmKey ? 'Dự phòng' : 'Ưu tiên'} · ${escapeHtml(envInfo.freeModel)}` : '⚠️ Chưa cấu hình'}
            </span>
          </div>
          <div class="profile-item">
            <span>Điểm tin buổi sáng:</span>
            <span class="val" style="color: ${envInfo.hasUpstashRedis ? '#34d399' : '#f87171'};">
              ${escapeHtml(envInfo.morningDigestWindow)} · Thời tiết: ${escapeHtml(envInfo.defaultWeatherCity)} · ${envInfo.hasUpstashRedis
                ? '✅ Upstash Redis'
                : '⚠️ Thiếu Upstash Redis; nhóm nhận tin không được lưu bền vững'}
            </span>
          </div>
        `;
      } else {
        profileDetails.innerHTML = `
          <div style="color: #f87171; font-size: 0.88rem;">
            ⚠️ Không thể kết nối Zalo Bot Platform (${escapeHtml(data.error || 'Kiểm tra ZALO_BOT_TOKEN')}).
          </div>
        `;
      }
    } catch (err) {
      profileDetails.innerHTML = `
        <div style="color: #f87171; font-size: 0.88rem;">
          ❌ Lỗi: ${escapeHtml(err.message)}
        </div>
      `;
    }
  }

  btnRefreshInfo.addEventListener('click', () => loadStatus());

  // Handle Set Webhook Form
  webhookForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const webhookUrl = webhookUrlInput.value.trim();
    const secretToken = secretTokenInput.value.trim();

    if (!webhookUrl) return;

    btnSetWebhook.disabled = true;
    btnSetWebhook.innerHTML = `<span class="btn-icon">⏳</span> Đang cài đặt...`;
    webhookResult.className = 'result-box';
    webhookResult.textContent = 'Đang gửi yêu cầu đăng ký setWebhook đến Zalo Platform...';

    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_webhook',
          webhookUrl,
          secretToken: secretToken || undefined
        })
      });
      const data = await res.json();

      if (data.ok && (data.data?.ok !== false)) {
        webhookResult.className = 'result-box success';
        webhookResult.textContent = `🎉 ĐĂNG KÝ WEBHOOK THÀNH CÔNG!\n\nChi tiết phản hồi từ Zalo:\n${JSON.stringify(data.data, null, 2)}\n\n👉 Bây giờ bạn có thể thử nhắn tin cho bot hoặc tag bot trong nhóm Zalo!`;
      } else {
        webhookResult.className = 'result-box error';
        webhookResult.textContent = `❌ ĐĂNG KÝ THẤT BẠI: ${data.error || JSON.stringify(data.data, null, 2)}`;
      }
    } catch (err) {
      webhookResult.className = 'result-box error';
      webhookResult.textContent = `❌ Lỗi mạng: ${err.message}`;
    } finally {
      btnSetWebhook.disabled = false;
      btnSetWebhook.innerHTML = `<span class="btn-icon">🚀</span> Kích Hoạt Webhook Lên Zalo`;
    }
  });

  // Handle Test Webhook
  btnTestWebhook.addEventListener('click', async () => {
    btnTestWebhook.disabled = true;
    btnTestWebhook.innerHTML = `<span class="btn-icon">⏳</span> Đang test...`;
    webhookResult.className = 'result-box';
    webhookResult.textContent = 'Đang gọi testWebhook kiểm tra kết nối từ Zalo...';

    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test_webhook' })
      });
      const data = await res.json();

      if (data.ok) {
        webhookResult.className = 'result-box success';
        webhookResult.textContent = `📡 KẾT QUẢ KIỂM TRA WEBHOOK:\n${JSON.stringify(data.data, null, 2)}`;
      } else {
        webhookResult.className = 'result-box error';
        webhookResult.textContent = `⚠️ Kiểm tra thất bại: ${data.error || JSON.stringify(data)}`;
      }
    } catch (err) {
      webhookResult.className = 'result-box error';
      webhookResult.textContent = `❌ Lỗi: ${err.message}`;
    } finally {
      btnTestWebhook.disabled = false;
      btnTestWebhook.innerHTML = `<span class="btn-icon">🔍</span> Kiểm Tra Kết Nối (testWebhook)`;
    }
  });

  // Handle Interactive Chat Simulator
  chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = chatInput.value.trim();
    if (!query) return;

    // Append User Message
    appendMessage('user', 'Bạn', query);
    chatInput.value = '';

    // Append Typing Indicator
    const typingId = appendTypingIndicator();

    btnSendChat.disabled = true;

    try {
      const res = await fetch('/api/test-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: query })
      });
      const data = await res.json();

      removeTypingIndicator(typingId);

      if (data.search) showSearchStatus(data.search);
      if (data.ok) {
        appendMessage('bot', `Bọt biển cute (${data.durationMs}ms)`, data.answer, data.photoUrl);
      } else {
        appendMessage('bot', 'Hệ Thống Báo Lỗi', `⚠️ ${data.error || 'Không thể tạo phản hồi từ AI'}`);
      }
    } catch (err) {
      removeTypingIndicator(typingId);
      appendMessage('bot', 'Lỗi Kết Nối', `❌ Không thể gọi server: ${err.message}`);
    } finally {
      btnSendChat.disabled = false;
      chatInput.focus();
    }
  });

  function appendMessage(role, author, text, photoUrl = null) {
    const msgDiv = document.createElement('div');
    msgDiv.className = `chat-message ${role}-msg`;

    const avatar = role === 'user' ? '👤' : '🫧';

    // Simple markdown renderer for bolding **text**
    const formattedText = escapeHtml(text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

    let photoHtml = '';
    photoUrl = safeImageUrl(photoUrl);
    if (photoUrl) {
      photoHtml = `
        <div class="msg-photo" style="margin-top: 10px;">
          <img src="${escapeHtml(photoUrl)}" alt="Ảnh đại diện của Bot" style="max-width: 240px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.15); box-shadow: 0 4px 16px rgba(0,0,0,0.4); display: block;">
        </div>
      `;
    }

    msgDiv.innerHTML = `
      <div class="msg-avatar">${avatar}</div>
      <div class="msg-bubble">
        <div class="msg-author">${escapeHtml(author)}</div>
        <div class="msg-text">${formattedText}${photoHtml}</div>
      </div>
    `;

    chatViewport.appendChild(msgDiv);
    chatViewport.scrollTop = chatViewport.scrollHeight;
  }

  function appendTypingIndicator() {
    const id = 'typing-' + Date.now();
    const msgDiv = document.createElement('div');
    msgDiv.id = id;
    msgDiv.className = 'chat-message bot-msg';
    msgDiv.innerHTML = `
      <div class="msg-avatar">🤖</div>
      <div class="msg-bubble">
        <div class="msg-author">Bọt biển cute</div>
        <div class="msg-text" style="color: #9ca3af; font-style: italic;">AI đang tra cứu và soạn câu trả lời...</div>
      </div>
    `;
    chatViewport.appendChild(msgDiv);
    chatViewport.scrollTop = chatViewport.scrollHeight;
    return id;
  }

  function removeTypingIndicator(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  function safeImageUrl(value) {
    try {
      const url = new URL(value, window.location.origin);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Initial load
  loadStatus();
});

// Helper to copy template
window.copyEnvTemplate = function () {
  const text = `ZALO_BOT_TOKEN=token_bot_cua_ban\nGEMINI_API_KEY=khoa_api_gemini_cua_ban`;
  navigator.clipboard.writeText(text).then(() => {
    alert('Đã copy mẫu biến môi trường vào bộ nhớ tạm!');
  }).catch(() => {
    prompt('Vui lòng copy thủ công:', text);
  });
};
