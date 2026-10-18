// Áudio → texto final: transcrição e, se ligada, formatação por IA.
// Usado pelo ditado ao vivo e pelo "Tentar de novo" do histórico.
const settings = require('./settings');
const { transcribeGroq } = require('./transcribe');
const { formatText, SYSTEM_PROMPT } = require('./format');
const { geminiAudioToText } = require('./gemini');
const dictionary = require('./dictionary');

// Por privacidade, o terminal mostra só o tamanho do texto. DITADO_LOG_TEXT=1 mostra o texto (depuração).
const describe = (text) => (process.env.DITADO_LOG_TEXT === '1' ? JSON.stringify(text) : `${text.length} caracteres`);

async function audioToText(audio, { log = () => {} } = {}) {
  const config = settings.get();
  const apiKey = settings.getApiKey();
  const t0 = Date.now();
  // Instruções de revisão: as do usuário, se ele personalizou; senão, as padrão.
  const prompt = config.customPrompt.trim() || SYSTEM_PROMPT;
  const vocabulary = dictionary.formatContext(config.dictionary);
  // Troca forçada (termos marcados "sempre"), aplicada por último.
  const finalize = (text) => dictionary.applyForced(text, config.dictionary);

  if (config.provider === 'gemini') {
    const r = await geminiAudioToText(audio, { apiKey, models: config.geminiModels, language: config.language, format: config.format, prompt, vocabulary, log });
    log(`Gemini em ${Date.now() - t0} ms (${r.model}): ${describe(r.text)}`);
    return {
      text: finalize(r.text),
      raw: r.raw,
      transcribeModel: r.model,
      formatModel: config.format ? r.model : null,
      usage: r.usage,
      latencyMs: Date.now() - t0,
    };
  }

  const raw = await transcribeGroq(audio, {
    apiKey,
    models: config.transcribeModels,
    language: config.language,
    vocabulary: dictionary.transcribeHint(config.dictionary),
    log,
  });
  const t1 = Date.now();
  log(`transcrito em ${t1 - t0} ms (${raw.model}): ${describe(raw.text)}`);

  let final = { text: raw.text, model: null, usage: null };
  if (raw.text && config.format) {
    final = await formatText(raw.text, { apiKey, models: config.formatModels, language: config.language, prompt, vocabulary, log });
    log(`formatado em ${Date.now() - t1} ms (${final.model ?? 'sem formatação'}): ${describe(final.text)}`);
  }
  return {
    text: finalize(final.text),
    raw: raw.text,
    transcribeModel: raw.model,
    formatModel: final.model,
    // Groq: a transcrição é cobrada por tempo de áudio; os tokens são os da formatação.
    usage: final.usage,
    latencyMs: Date.now() - t0,
  };
}

module.exports = { audioToText };
