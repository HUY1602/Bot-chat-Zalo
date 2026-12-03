const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const quizService = require('../lib/quiz-service');
const bot = require('../lib/bot-service');
const digest = require('../lib/daily-digest-service');
const webhook = require('../api/webhook');
const searchService = require('../lib/search-service');

let originalEnv;
const originals = {
  sendMessage: bot.sendMessage,
  sendChatAction: bot.sendChatAction,
  register: digest.registerChatForDigest,
  fetch: global.fetch
};

beforeEach(() => {
  originalEnv = { ...process.env };
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.LLM_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.FREEMODEL_API_KEY;
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';
});

afterEach(async () => {
  process.env = originalEnv;
  bot.sendMessage = originals.sendMessage;
  bot.sendChatAction = originals.sendChatAction;
  digest.registerChatForDigest = originals.register;
  global.fetch = originals.fetch;
  await quizService.clearQuizState('quiz-chat-1');
  await quizService.clearQuizState('quiz-chat-2');
  await quizService.clearQuizState('quiz-webhook-chat');
});

test('curated quiz bank has valid structure and distinct options', () => {
  assert.ok(quizService.CURATED_QUIZZES.length >= 40);
  for (const item of quizService.CURATED_QUIZZES) {
    assert.ok(item.id && item.question && item.hint && item.explanation);
    assert.ok(['meo', 'vui'].includes(item.mode));
    assert.ok(['A', 'B', 'C', 'D'].includes(item.correctLetter));
    const vals = Object.values(item.options);
    assert.equal(vals.length, 4);
    assert.equal(new Set(vals.map(v => v.toLowerCase().trim())).size, 4, `Duplicate options in ${item.id}`);
  }
});

test('quiz lifecycle: start, wrong-attempt limit, hint, correct answer with streak, and leaderboard', async () => {
  const chatId = 'quiz-chat-1';

  // 1. Start a brain teaser
  const startRes = await quizService.startQuiz(chatId, { mode: 'meo', senderName: 'Huy', preferLocal: true });
  assert.equal(startRes.ok, true);
  assert.equal(startRes.quiz.mode, 'meo');
  assert.match(startRes.message, /ĐỐ MẸO NHANH/);

  const active = await quizService.getActiveQuiz(chatId);
  assert.ok(active);
  const wrongLetter = ['A', 'B', 'C', 'D'].find(l => l !== active.correctLetter);

  // 2. Wrong guess blocks second attempt from the same player
  const wrongRes = await quizService.submitAnswer(chatId, {
    playerKey: 'u1',
    playerName: 'Nam',
    answerText: wrongLetter
  });
  assert.equal(wrongRes.ok, true);
  assert.equal(wrongRes.correct, false);

  const retryBlocked = await quizService.submitAnswer(chatId, {
    playerKey: 'u1',
    playerName: 'Nam',
    answerText: active.correctLetter
  });
  assert.equal(retryBlocked.ok, false);
  assert.equal(retryBlocked.reason, 'already_attempted');

  // 3. Hint lowers base points to 7
  const hintRes = await quizService.getHint(chatId, 'Lan');
  assert.equal(hintRes.ok, true);
  assert.match(hintRes.message, /Gợi ý/);

  // 4. Another player answers correctly and clears active quiz
  const winRes = await quizService.submitAnswer(chatId, {
    playerKey: 'u2',
    playerName: 'Lan',
    answerText: `chọn ${active.correctLetter}`
  });
  assert.equal(winRes.ok, true);
  assert.equal(winRes.correct, true);
  assert.equal(winRes.streak, 1);
  assert.ok(winRes.pointsEarned >= 7);
  assert.equal(await quizService.getActiveQuiz(chatId), null);

  // 5. Same player wins second round back-to-back -> streak 2 bonus
  const round2 = await quizService.startQuiz(chatId, { mode: 'vui', senderName: 'Lan', preferLocal: true });
  const win2 = await quizService.submitAnswer(chatId, {
    playerKey: 'u2',
    playerName: 'Lan',
    answerText: round2.quiz.options[round2.quiz.correctLetter]
  });
  assert.equal(win2.correct, true);
  assert.equal(win2.streak, 2);
  assert.match(win2.message, /Chuỗi 2 câu/);

  const lb = await quizService.getLeaderboard(chatId, { playerKey: 'u2', playerName: 'Lan' });
  assert.equal(lb.entries[0].name, 'Lan');
  assert.equal(lb.entries[0].correct, 2);
  assert.match(lb.message, /🥇 Lan/);
});

test('AI generator creates custom topic quiz and falls back gracefully on invalid JSON', async () => {
  const chatId = 'quiz-chat-2';
  const aiRes = await quizService.startQuiz(chatId, {
    mode: 'vui',
    topic: 'bóng đá',
    senderName: 'Huy',
    generator: async () => JSON.stringify({
      topic: 'Bóng đá',
      question: 'Đội tuyển nào vô địch World Cup 2022?',
      options: { A: 'Pháp', B: 'Brazil', C: 'Argentina', D: 'Đức' },
      correctLetter: 'C',
      acceptedAnswers: ['argentina'],
      hint: 'Đội bóng của Lionel Messi.',
      explanation: 'Argentina thắng Pháp trên chấm luân lưu ở chung kết World Cup 2022.'
    })
  });
  assert.equal(aiRes.quiz.topic, 'Bóng đá');
  assert.equal(aiRes.quiz.correctLetter, 'C');

  await quizService.skipQuiz(chatId, 'Huy');
  assert.equal(await quizService.getActiveQuiz(chatId), null);

  const fallbackRes = await quizService.startQuiz(chatId, {
    mode: 'meo',
    topic: 'bất kỳ',
    senderName: 'Huy',
    generator: async () => 'not valid json'
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.quiz.mode, 'meo');
});

test('parseQuizCommand avoids hijacking unrelated chat and detects direct quiz replies', () => {
  const activeQuiz = {
    ...quizService.CURATED_QUIZZES[0],
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000
  };

  assert.equal(quizService.parseQuizCommand('chào em', { activeQuiz, isReplyToQuiz: true }), null);
  assert.equal(quizService.parseQuizCommand('bot ngu thế', { activeQuiz, isReplyToQuiz: true }), null);
  assert.equal(quizService.parseQuizCommand('hôm nay thời tiết thế nào?', { activeQuiz, isReplyToQuiz: true }), null);
  assert.equal(quizService.parseQuizCommand('A', { activeQuiz: null, isReplyToQuiz: false }), null);

  assert.deepEqual(quizService.parseQuizCommand('B', { activeQuiz, isReplyToQuiz: false }), {
    type: 'ANSWER',
    answerText: 'B'
  });
  assert.deepEqual(quizService.parseQuizCommand('con vịt', { activeQuiz, isReplyToQuiz: true }), {
    type: 'ANSWER',
    answerText: 'con vịt'
  });
  assert.deepEqual(quizService.parseQuizCommand('/dovui bóng đá'), {
    type: 'START',
    mode: 'mixed',
    topic: 'bóng đá'
  });

  for (const cmd of ['/dovui', '/domeo', '/goiy', '/boqua', '/bxh', '/traloi B']) {
    assert.equal(searchService.shouldSearchWeb(cmd), false, cmd);
  }
});

test('webhook routes /domeo, reply answer, and /bxh end-to-end', async () => {
  const sent = [];
  bot.sendMessage = async (...args) => { sent.push(args); return [{ ok: true }]; };
  bot.sendChatAction = async () => ({ ok: true });
  digest.registerChatForDigest = async () => {};
  global.fetch = async () => { throw new Error('Unexpected network call'); };

  const makeReq = (id, text, userId = 'u1', name = 'Huy', extraMsg = {}) => ({
    method: 'POST',
    headers: { 'x-bot-api-secret-token': process.env.WEBHOOK_SECRET },
    body: {
      message: {
        message_id: id,
        text,
        chat: { id: 'quiz-webhook-chat' },
        from: { id: userId, name },
        ...extraMsg
      }
    }
  });
  const makeRes = () => ({
    code: 200,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; }
  });

  const r1 = makeRes();
  await webhook(makeReq('q1', '/domeo'), r1);
  assert.equal(r1.body.action, 'quizStart');
  assert.match(sent[0][1], /ĐỐ MẸO NHANH/);

  const active = await quizService.getActiveQuiz('quiz-webhook-chat');
  const r2 = makeRes();
  await webhook(makeReq('q2', active.correctLetter, 'u2', 'Mai', {
    reply_to_message: { text: sent[0][1], from: { name: 'Bọt biển cute' } }
  }), r2);
  assert.equal(r2.body.action, 'quizCorrect');
  assert.match(sent[1][1], /CHUẨN LUÔN MAI ƠI/);

  const r3 = makeRes();
  await webhook(makeReq('q3', '/bxh'), r3);
  assert.equal(r3.body.action, 'quizLeaderboard');
  assert.match(sent[2][1], /🥇 Mai:/);
});
