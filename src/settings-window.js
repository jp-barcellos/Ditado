// Janela de configurações e os pedidos (IPC) que ela faz ao processo main.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, clipboard, shell, dialog } = require('electron');
const dictionary = require('./dictionary');
const { smallIcon } = require('./icons');
const settings = require('./settings');
const history = require('./history');
const { audioToText } = require('./pipeline');
const { formatHotkey, hotkeyWarning, CAPS_TOKEN } = require('./hotkey');
const { listGeminiModels } = require('./gemini');
const { SYSTEM_PROMPT } = require('./format');

const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const NOT_FOR_TEXT = /whisper|guard|orpheus|tts|playai|distil|allam/i; // fala, moderação, árabe

let win = null;
let onboardingWin = null;
let onFinishOnboarding = () => {};

// Os únicos endereços que as janelas podem pedir para abrir no navegador.
const LINKS = {
  groqKeys: 'https://console.groq.com/keys',
  groqDataControls: 'https://console.groq.com/settings/data-controls',
  geminiKeys: 'https://aistudio.google.com/apikey',
  geminiTerms: 'https://ai.google.dev/gemini-api/terms',
};
// Formato das chaves de cada provedor (para reconhecer a chave copiada).
const KEY_PATTERNS = {
  groq: /^gsk_[A-Za-z0-9]{20,}$/,
  // "AQ." (chaves novas do AI Studio, desde 28/05/2026) ou "AIza" (antigas).
  gemini: /^(AQ\.[0-9A-Za-z_.-]{20,}|AIza[0-9A-Za-z_-]{30,})$/,
};
const isProvider = (p) => settings.PROVIDERS.includes(p);

// Atalhos prontos oferecidos na tela.
const HOTKEY_PRESETS = [
  ['ctrl', 'win'],
  [CAPS_TOKEN],
  ['ctrl', 'alt'],
];

function view(extra = {}) {
  const s = settings.publicView();
  return {
    settings: s,
    languages: settings.LANGUAGES,
    hotkeyLabels: formatHotkey(s.hotkey).split(' + '),
    hotkeyWarning: hotkeyWarning(s.hotkey),
    hotkeyNote: s.hotkey.includes(CAPS_TOKEN)
      ? 'Enquanto o Caps Lock for o atalho, ele não trava mais as maiúsculas: o app desfaz a troca a cada uso.'
      : null,
    presets: HOTKEY_PRESETS.map((tokens) => ({ tokens, label: formatHotkey(tokens) })),
    defaultPrompt: SYSTEM_PROMPT,
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    ...extra,
  };
}

async function fetchGroqModels(apiKey) {
  const res = await fetch(GROQ_MODELS_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) throw new Error('chave inválida');
  if (!res.ok) throw new Error(`a Groq respondeu ${res.status}`);
  const ids = (await res.json()).data.map((m) => m.id).sort();
  return {
    transcribe: ids.filter((id) => /whisper/i.test(id)),
    format: ids.filter((id) => !NOT_FOR_TEXT.test(id)),
  };
}

// Lista de modelos de cada provedor; também valida a chave.
async function fetchModels(provider, apiKey) {
  if (provider === 'gemini') return { gemini: await listGeminiModels(apiKey) };
  return fetchGroqModels(apiKey);
}

// onChange(settings) é chamado depois de qualquer alteração salva.
function registerSettingsIpc({ hotkey, onChange, onOnboardingDone = () => {}, log = () => {} }) {
  onFinishOnboarding = onOnboardingDone;
  let pendingRecord = null;

  ipcMain.handle('settings:get', () => view());

  ipcMain.handle('settings:update', (_e, partial) => {
    const s = settings.update(partial);
    if (partial.historyRetentionDays !== undefined) history.prune(s.historyRetentionDays);
    onChange(s);
    return view();
  });

  // Sem `provider`, vale para o provedor escolhido.
  ipcMain.handle('settings:setApiKey', async (_e, key, provider = settings.get().provider) => {
    if (!isProvider(provider)) return { ok: false, error: 'Provedor desconhecido.' };
    try {
      await fetchModels(provider, key);
    } catch (err) {
      return { ok: false, error: `Não foi possível validar a chave: ${err.message}.` };
    }
    settings.setApiKey(key, provider);
    onChange(settings.get());
    return { ok: true, state: view() };
  });

  ipcMain.handle('settings:clearApiKey', (_e, provider = settings.get().provider) => {
    if (isProvider(provider)) settings.setApiKey('', provider);
    onChange(settings.get());
    return view();
  });

  ipcMain.handle('models:list', async () => {
    const { provider } = settings.get();
    const key = settings.getApiKey(provider);
    if (!key) return { error: 'salve a chave primeiro' };
    try {
      return await fetchModels(provider, key);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('hotkey:record', () => {
    pendingRecord?.(null);
    hotkey.removeAllListeners('recorded');
    return new Promise((resolve) => {
      pendingRecord = resolve;
      hotkey.once('recorded', (tokens) => {
        pendingRecord = null;
        if (!tokens) return resolve(null); // Esc
        const isLoneModifier = tokens.length === 1 && ['ctrl', 'alt', 'shift', 'win'].includes(tokens[0]);
        if (isLoneModifier) {
          return resolve(view({ saved: false, hotkeyWarning: `${hotkeyWarning(tokens)} O atalho anterior foi mantido.` }));
        }
        const s = settings.update({ hotkey: tokens });
        onChange(s);
        resolve(view({ saved: true }));
      });
      hotkey.startRecording();
    });
  });

  ipcMain.handle('hotkey:cancelRecord', () => {
    hotkey.cancelRecording();
    hotkey.removeAllListeners('recorded');
    pendingRecord?.(null);
    pendingRecord = null;
  });

  ipcMain.handle('history:list', () => history.list());
  ipcMain.handle('history:clear', () => history.clear());
  ipcMain.handle('history:delete', (_e, id) => history.remove(id));
  // Devolve os bytes do áudio; a janela toca a partir de um blob em memória.
  ipcMain.handle('history:audio', (_e, name) => history.readAudio(name));

  // Refaz a transcrição de um ditado guardado (ex.: o que falhou) e copia o resultado.
  ipcMain.handle('history:retry', async (_e, id) => {
    const entry = history.find(id);
    const audio = entry && history.readAudio(entry.audio);
    if (!audio) return { ok: false, error: 'O áudio deste ditado não está mais guardado.' };
    try {
      const result = await audioToText(audio, { log });
      if (!result.text) return { ok: false, error: 'Nenhuma fala reconhecida no áudio.' };
      history.update(id, { ...result, error: undefined, retriedAt: new Date().toISOString() });
      clipboard.writeText(result.text);
      return { ok: true, text: result.text };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('clipboard:copy', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('app:openLink', (_e, name) => LINKS[name] && shell.openExternal(LINKS[name]));

  // Só devolve o conteúdo se for uma chave da Groq: o resto da área de transferência não sai do main.
  ipcMain.handle('onboarding:readKeyFromClipboard', () => {
    const text = clipboard.readText().trim();
    const pattern = KEY_PATTERNS[settings.get().provider];
    return pattern.test(text) ? text : null;
  });

  ipcMain.handle('onboarding:finish', () => {
    onChange(settings.update({ onboardingDone: true }));
    onboardingWin?.close();
    onFinishOnboarding();
  });

  ipcMain.handle('onboarding:open', () => openOnboardingWindow());

  // Dicionário: arquivo de texto para compartilhar a lista (ex.: a lista oficial da empresa).
  const FILE_FILTERS = [{ name: 'Dicionário do Ditado', extensions: ['txt'] }];

  ipcMain.handle('dictionary:export', async (e) => {
    const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Exportar dicionário',
      defaultPath: 'dicionario-ditado.txt',
      filters: FILE_FILTERS,
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, dictionary.toText(settings.get().dictionary), 'utf8');
    return { ok: true, count: settings.get().dictionary.length };
  });

  ipcMain.handle('dictionary:import', async (e) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Importar dicionário',
      filters: FILE_FILTERS,
      properties: ['openFile'],
    });
    if (canceled || !filePaths?.[0]) return { ok: false };
    const incoming = dictionary.parseText(fs.readFileSync(filePaths[0], 'utf8'));
    if (!incoming.length) return { ok: false, error: 'Nenhum termo encontrado no arquivo.' };
    const { dictionary: merged, added, updated } = dictionary.merge(settings.get().dictionary, incoming);
    onChange(settings.update({ dictionary: merged }));
    return { ok: true, added, updated, state: view() };
  });
}

function openSettingsWindow() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return win;
  }
  win = new BrowserWindow({
    width: 940,
    height: 680,
    minWidth: 720,
    minHeight: 480,
    title: 'Ditado — Configurações',
    icon: smallIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload-settings.js') },
  });
  win.loadFile(path.join(__dirname, 'settings', 'index.html'));
  win.once('ready-to-show', () => win.show());
  // Links externos abrem no navegador, nunca dentro do app.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  return win;
}

function openOnboardingWindow() {
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    onboardingWin.show();
    onboardingWin.focus();
    return onboardingWin;
  }
  onboardingWin = new BrowserWindow({
    width: 780,
    height: 640,
    minWidth: 640,
    minHeight: 560,
    title: 'Bem-vindo ao Ditado',
    icon: smallIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload-settings.js') },
  });
  onboardingWin.loadFile(path.join(__dirname, 'settings', 'onboarding.html'));
  onboardingWin.once('ready-to-show', () => onboardingWin.show());
  onboardingWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  onboardingWin.webContents.on('will-navigate', (e) => e.preventDefault());
  return onboardingWin;
}

function notifyHistoryChanged() {
  if (win && !win.isDestroyed()) win.webContents.send('history:changed');
}

module.exports = { registerSettingsIpc, openSettingsWindow, openOnboardingWindow, notifyHistoryChanged };
