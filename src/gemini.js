// Provedor Google Gemini: uma chamada só recebe o áudio e devolve a transcrição literal e o
// texto final formatado. Tenta os modelos em ordem; se um falhar ou bater no limite, passa ao próximo.
const { SYSTEM_PROMPT, languageHint } = require('./format');

const API = 'https://generativelanguage.googleapis.com/v1beta';
// Modelos que não servem para transcrever texto (voz sintetizada, imagem, vídeo, música…).
const NOT_FOR_DICTATION = /tts|image|embedding|live|robotics|veo|lyria|banana|omni|research|antigravity|translate|aqa/i;

// As regras de revisão (prompt) são as mesmas da Groq, padrão ou personalizadas pelo usuário.
const instructionsFor = (prompt) => `Você recebe um áudio de alguém ditando um texto. Responda em JSON com dois campos:
- "transcricao": exatamente o que foi dito, palavra por palavra, sem corrigir nada;
- "texto_final": o mesmo conteúdo revisado conforme as regras abaixo.
Se o áudio não tiver fala, devolva os dois campos vazios.

Regras para "texto_final" (onde aparece <ditado>, entenda a transcrição do áudio):
${prompt}`;

const LITERAL_INSTRUCTIONS = `Você recebe um áudio de alguém ditando um texto. Responda em JSON com o campo
"transcricao": o que foi dito, com pontuação e maiúsculas corretas, sem resumir, traduzir ou responder ao conteúdo.
Se o áudio não tiver fala, devolva o campo vazio.`;

// Motivo que o Google devolve no erro (ex.: ACCESS_TOKEN_TYPE_UNSUPPORTED), para facilitar o diagnóstico.
function googleReason(body) {
  try {
    const e = JSON.parse(body).error ?? {};
    const reason = e.details?.find((d) => d.reason)?.reason ?? e.status;
    const detail = [reason, e.message].filter(Boolean).join(': ').slice(0, 160);
    return detail ? ` (${detail})` : '';
  } catch {
    return '';
  }
}

// Pensar pouco deixa a resposta mais rápida. Cada família aceita níveis diferentes.
function thinkingFor(model) {
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-2\.5-pro/.test(model)) return { thinkingBudget: 128 };
  if (/flash-lite|3\.6-flash/.test(model)) return { thinkingLevel: 'minimal' };
  return { thinkingLevel: 'low' };
}

async function callModel(audio, { apiKey, model, language, format, mimeType, prompt = SYSTEM_PROMPT, vocabulary = '', thinking = true }) {
  const schemaProps = { transcricao: { type: 'STRING' } };
  if (format) schemaProps.texto_final = { type: 'STRING' };
  const body = {
    system_instruction: { parts: [{ text: format ? instructionsFor(prompt) : LITERAL_INSTRUCTIONS }] },
    contents: [
      {
        role: 'user',
        parts: [{ inline_data: { mime_type: mimeType, data: audio.toString('base64') } }, { text: [languageHint(language), vocabulary].filter(Boolean).join('\n') }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: schemaProps, required: Object.keys(schemaProps) },
      ...(thinking ? { thinkingConfig: thinkingFor(model) } : {}),
    },
  };

  const res = await fetch(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(
      (res.status === 400 && /API key/i.test(text)) || res.status === 401 ? `Chave do Gemini inválida${googleReason(text)}`
      : res.status === 403 ? `A chave do Gemini não tem permissão para a Generative Language API${googleReason(text)}`
      : res.status === 429 ? 'Limite do Gemini atingido; tente em instantes'
      : `Gemini (${model}) respondeu ${res.status}: ${text.slice(0, 200)}`,
    );
    err.status = res.status;
    err.body = text;
    throw err;
  }
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Gemini (${model}) devolveu uma resposta fora do formato`);
  }
  const transcript = (parsed.transcricao ?? '').trim();
  const final = (format ? parsed.texto_final ?? '' : transcript).replace(/[‐‑]/g, '-').trim();
  // Tokens cobrados: entrada (áudio + instruções) e saída (texto + raciocínio).
  const u = data.usageMetadata ?? {};
  const usage = { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
  return { raw: transcript, text: final || transcript, usage };
}

// Devolve { text, raw, model }.
async function geminiAudioToText(audio, { apiKey, models, language, format, prompt, vocabulary, mimeType = 'audio/webm', log = () => {} }) {
  if (!apiKey) throw new Error('Falta a chave do Gemini nas configurações');
  let lastError;
  for (const model of models) {
    try {
      try {
        return { ...(await callModel(audio, { apiKey, model, language, format, mimeType, prompt, vocabulary })), model };
      } catch (err) {
        // Alguns modelos não aceitam a configuração de raciocínio: tenta de novo sem ela.
        if (err.status === 400 && /thinking/i.test(err.body ?? '')) {
          return { ...(await callModel(audio, { apiKey, model, language, format, mimeType, prompt, vocabulary, thinking: false })), model };
        }
        throw err;
      }
    } catch (err) {
      lastError = err;
      if (/inválida|permissão/.test(err.message)) break; // problema da chave: os outros modelos também vão falhar
      log(`Gemini ${model} falhou (${err.message}); tentando o próximo`);
    }
  }
  throw lastError;
}

// Lista os modelos que a chave pode usar para ditado. Também serve para validar a chave.
async function listGeminiModels(apiKey) {
  const ids = [];
  let pageToken = '';
  do {
    const url = `${API}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(`chave inválida ou sem acesso à Gemini API${googleReason(await res.text().catch(() => ''))}`);
    }
    if (!res.ok) throw new Error(`o Google respondeu ${res.status}`);
    const data = await res.json();
    for (const m of data.models ?? []) {
      const id = m.name.replace(/^models\//, '');
      if (/^gemini-/.test(id) && m.supportedGenerationMethods?.includes('generateContent') && !NOT_FOR_DICTATION.test(id)) ids.push(id);
    }
    pageToken = data.nextPageToken ?? '';
  } while (pageToken);
  return ids.sort();
}

module.exports = { geminiAudioToText, listGeminiModels };
