// Configurações do usuário em %APPDATA%\ditado\configuracoes.json.
// A chave da Groq é criptografada pelo Windows (safeStorage/DPAPI) e nunca vai para a interface.
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { isValidDictionary } = require('./dictionary');

const DEFAULTS = {
  onboardingDone: false, // assistente de primeira execução concluído
  hotkey: ['ctrl', 'win'],
  openAtLogin: true, // iniciar com o Windows (só vale no app instalado)
  doubleTapLock: true, // dois toques rápidos no atalho = mãos livres
  saveHistory: true, // guarda os ditados no histórico
  saveAudio: true, // guarda o áudio de cada ditado no histórico
  historyRetentionDays: 30, // apaga ditados mais antigos que isso (0 = nunca)
  language: 'pt',
  microphoneId: 'default',
  // Microfone pronto: 'off' (abre a cada ditado), 'recent' (fica aberto 2 min depois de cada ditado), 'always'.
  micWarm: 'recent',
  provider: 'groq', // 'groq' ou 'gemini'
  transcribeModels: ['whisper-large-v3-turbo', 'whisper-large-v3'],
  format: true,
  customPrompt: '', // instruções de revisão personalizadas ('' = usar as padrão)
  dictionary: [], // termos do usuário: { term, hints, force }
  formatModels: ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  // Gemini: cada modelo transcreve e formata numa chamada só (1 pedido por ditado).
  // Os Flash-Lite têm a maior cota gratuita (15/min, 500/dia); o Flash entra como reserva (20/dia).
  geminiModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'],
  encryptedApiKey: null, // chave da Groq
  encryptedGeminiKey: null,
};

const PROVIDERS = ['groq', 'gemini'];
const OLD_GEMINI_DEFAULT = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];
const KEY_FIELD = { groq: 'encryptedApiKey', gemini: 'encryptedGeminiKey' };

const LANGUAGES = [
  ['pt', 'Português'],
  ['en', 'Inglês'],
  ['es', 'Espanhol'],
  ['fr', 'Francês'],
  ['it', 'Italiano'],
  ['de', 'Alemão'],
  ['auto', 'Detectar automaticamente'],
];

const filePath = () => path.join(app.getPath('userData'), 'configuracoes.json');

let current = null;

function load() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
  } catch {
    // primeira execução ou arquivo corrompido: usa os padrões
  }
  // Quem já usava o app antes do assistente existir não precisa passar por ele.
  if (saved.onboardingDone === undefined && saved.encryptedApiKey) saved.onboardingDone = true;
  // A lista padrão antiga do Gemini usava um modelo com cota gratuita de só 20 pedidos/dia.
  if (JSON.stringify(saved.geminiModels) === JSON.stringify(OLD_GEMINI_DEFAULT)) delete saved.geminiModels;
  current = { ...DEFAULTS, ...saved };
  return current;
}

function save() {
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  const tmp = filePath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
  fs.renameSync(tmp, filePath());
}

function get() {
  return current ?? load();
}

const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length < 200);

// Regras de cada campo: valores inválidos vindos da janela são ignorados.
const VALIDATORS = {
  hotkey: (v) => isStringList(v) && v.length > 0 && v.length <= 4 && v.every((t) => /^(ctrl|alt|shift|win|key:\d+)$/.test(t)),
  doubleTapLock: (v) => typeof v === 'boolean',
  onboardingDone: (v) => typeof v === 'boolean',
  openAtLogin: (v) => typeof v === 'boolean',
  saveHistory: (v) => typeof v === 'boolean',
  saveAudio: (v) => typeof v === 'boolean',
  historyRetentionDays: (v) => Number.isInteger(v) && v >= 0 && v <= 3650,
  language: (v) => LANGUAGES.some(([code]) => code === v),
  microphoneId: (v) => typeof v === 'string' && v.length < 300,
  micWarm: (v) => ['off', 'recent', 'always'].includes(v),
  transcribeModels: (v) => isStringList(v) && v.length > 0,
  format: (v) => typeof v === 'boolean',
  customPrompt: (v) => typeof v === 'string' && v.length <= 10_000,
  dictionary: isValidDictionary,
  formatModels: isStringList,
  provider: (v) => PROVIDERS.includes(v),
  geminiModels: (v) => isStringList(v) && v.length > 0,
};

// Atualiza só os campos conhecidos e válidos (a chave tem sua própria função).
function update(partial) {
  const s = get();
  for (const [key, valid] of Object.entries(VALIDATORS)) {
    if (partial[key] !== undefined && valid(partial[key])) s[key] = partial[key];
  }
  save();
  return s;
}

// Cada provedor tem sua chave, criptografada pelo Windows. Sem `provider`, usa o escolhido.
function setApiKey(plain, provider = get().provider) {
  const s = get();
  s[KEY_FIELD[provider]] = plain ? safeStorage.encryptString(plain).toString('base64') : null;
  save();
}

function getApiKey(provider = get().provider) {
  const encrypted = get()[KEY_FIELD[provider]];
  if (!encrypted) return '';
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  } catch {
    return '';
  }
}

// O que as janelas podem ver: tudo, menos as chaves em si.
function publicView() {
  const { encryptedApiKey, encryptedGeminiKey, ...rest } = get();
  const keys = {};
  for (const provider of PROVIDERS) {
    const key = getApiKey(provider);
    keys[provider] = { set: Boolean(key), hint: key ? `…${key.slice(-4)}` : '' };
  }
  const active = keys[rest.provider];
  return { ...rest, keys, apiKeySet: active.set, apiKeyHint: active.hint };
}

module.exports = { load, get, update, setApiKey, getApiKey, publicView, LANGUAGES, DEFAULTS, PROVIDERS };
