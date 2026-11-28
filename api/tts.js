export const config = { runtime: 'edge' };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function escapeXml(text) {
  return text.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[char]);
}

export default async function handler(req) {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  const API_KEY = process.env.AZURE_TTS_KEY;
  const REGION = process.env.AZURE_TTS_REGION;
  const VOICE = process.env.AZURE_TTS_VOICE || 'ko-KR-SunHiNeural';
  if (!API_KEY || !REGION) return json({ error: 'Azure 语音尚未配置，请设置 AZURE_TTS_KEY 和 AZURE_TTS_REGION' }, 500);
  if (!/^[a-z0-9]+$/.test(REGION)) return json({ error: 'Azure 语音区域格式错误，请填写区域代码，例如 koreacentral' }, 500);
  // Limit this integration to the two selected standard neural voices (not HD).
  if (!['ko-KR-SunHiNeural', 'ko-KR-YuJinNeural'].includes(VOICE)) {
    return json({ error: 'Azure 语音名称须为 ko-KR-SunHiNeural 或 ko-KR-YuJinNeural' }, 500);
  }

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const { text, slow } = body || {};
  if (typeof text !== 'string' || !text.trim()) return json({ error: 'Missing text' }, 400);
  if (text.length > 5000) return json({ error: '单次朗读文字过长（最多 5000 字符）' }, 400);

  // Escape user text so it cannot become SSML markup or select other voices.
  const escaped = escapeXml(text);
  const content = slow ? `<prosody rate="-35%">${escaped}</prosody>` : escaped;
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ko-KR"><voice name="${VOICE}">${content}</voice></speak>`;

  try {
    const resp = await fetch(`https://${REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': API_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'KoreanLearningApp',
      },
      body: ssml,
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok) {
      const error = resp.status === 429
        ? 'Azure 语音请求过于频繁或额度已用完，请稍后再试（429）'
        : resp.status === 401 || resp.status === 403
          ? `Azure 语音授权失败，请检查密钥、区域及资源状态（${resp.status}）`
          : `Azure 语音服务暂时不可用（${resp.status}）`;
      return json({ error }, resp.status === 429 ? 429 : 502);
    }

    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (!bytes.length) return json({ error: 'Azure 语音未返回音频，请重试' }, 502);
    // Edge runtime has no Node Buffer; chunking also handles longer examples.
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    // Preserve the existing frontend's { audio: base64MP3 } contract.
    return json({ audio: btoa(binary) });
  } catch {
    return json({ error: 'Azure 语音连接失败或超时，请稍后再试' }, 502);
  }
}
