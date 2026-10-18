// Transcrição na nuvem pela API da Groq (compatível com a da OpenAI).
// Cada modelo da Groq tem seu próprio limite; se um bater no limite, tenta o próximo.
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

// Frases que o Whisper costuma "inventar" com áudio sem fala. Gravações em silêncio
// já são descartadas antes (pelo nível do microfone); isto pega o que sobra.
const HALLUCINATIONS = [/legendas? (pela|por) comunidade/i, /amara\.org/i, /^\.+$/];

// Um trecho bem pontuado como contexto faz o Whisper pontuar melhor a transcrição bruta.
const STYLE_PROMPT = {
  pt: 'Olá! Hoje eu vou ditar um texto, com vírgulas, pontos e letras maiúsculas nos lugares certos.',
  en: 'Hello! Today I will dictate some text, with commas, periods and capital letters in the right places.',
};

async function transcribeWithModel(audio, { apiKey, model, language, vocabulary = '' }) {
  const form = new FormData();
  form.append('file', new Blob([audio], { type: 'audio/webm' }), 'audio.webm');
  form.append('model', model);
  if (language !== 'auto') form.append('language', language); // sem idioma, o Whisper detecta sozinho
  form.append('response_format', 'json');
  form.append('temperature', '0');
  // Contexto para o Whisper: frase bem pontuada + termos do dicionário do usuário.
  const context = [STYLE_PROMPT[language], vocabulary].filter(Boolean).join(' ');
  if (context) form.append('prompt', context);

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(
      res.status === 401 ? 'Chave da Groq inválida'
      : res.status === 429 ? 'Limite da Groq atingido; tente em instantes'
      : `Groq respondeu ${res.status}: ${body.slice(0, 200)}`,
    );
    err.status = res.status;
    throw err;
  }
  const { text } = await res.json();
  const clean = (text ?? '').trim();
  return HALLUCINATIONS.some((re) => re.test(clean)) ? '' : clean;
}

// Devolve { text, model }.
async function transcribeGroq(audio, { apiKey, models, language, vocabulary, log = () => {} }) {
  if (!apiKey) throw new Error('Falta a GROQ_API_KEY no arquivo .env');
  let lastError;
  for (const model of models) {
    try {
      return { text: await transcribeWithModel(audio, { apiKey, model, language, vocabulary }), model };
    } catch (err) {
      lastError = err;
      if (err.status === 401) break; // chave errada: os outros modelos também vão falhar
      log(`transcrição com ${model} falhou (${err.message}); tentando o próximo`);
    }
  }
  throw lastError;
}

module.exports = { transcribeGroq };
