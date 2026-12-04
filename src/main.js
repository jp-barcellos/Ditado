// Processo principal: liga atalho → gravação → transcrição → formatação → colar.
const path = require('node:path');
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, session } = require('electron');
const { Hotkey, formatHotkey } = require('./hotkey');
const { audioToText } = require('./pipeline');
const { pasteText, copyText } = require('./paste');
const settings = require('./settings');
const history = require('./history');
const { WinHelper } = require('./winhelper');
const { smallIcon } = require('./icons');
const { registerSettingsIpc, openSettingsWindow, openOnboardingWindow, notifyHistoryChanged } = require('./settings-window');

const MIN_DURATION_MS = 350; // gravações mais curtas são ignoradas
const MIN_PEAK_LEVEL = 0.04; // abaixo disso a gravação é considerada silêncio
const MAX_RECORDING_MS = 10 * 60 * 1000; // modo mãos livres esquecido ligado
// Aberto pelo Windows ao ligar o computador: fica só na bandeja. Aberto pela pessoa
// (atalho, Menu Iniciar, fim da instalação): mostra a janela.
const AUTOSTART_ARG = '--autostart';
const launchedAtLogin = process.argv.includes(AUTOSTART_ARG);
// Escrito explicitamente para não depender dos padrões do Electron.
const SECURE_WEB_PREFS = { contextIsolation: true, sandbox: true, nodeIntegration: false };

let tray = null;
let recorderWin = null;
let overlayWin = null;
const winHelper = new WinHelper();
const hotkey = new Hotkey({
  // Win solto depois de um atalho abriria o menu Iniciar; o helper injeta uma tecla neutra.
  onActivate: (hk) => (hk.recording || hk.tokens.includes('win')) && winHelper.maskStartMenu(),
  // Caps Lock como atalho: desfaz a troca de maiúsculas.
  onRestoreCaps: () => winHelper.toggleCapsLock(),
});

// idle → listening (→ locked) → transcribing → idle
let state = 'idle';
let errorTimer = null;
let maxTimer = null;
let startWindow = null; // janela em foco quando a gravação começou
let locked = false; // modo mãos livres ativo na gravação atual

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

const hotkeyLabel = () => formatHotkey(settings.get().hotkey);

// ---------- janelas ----------

function createRecorderWindow() {
  recorderWin = new BrowserWindow({
    show: false,
    webPreferences: { ...SECURE_WEB_PREFS, preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  recorderWin.loadFile(path.join(__dirname, 'recorder.html'));
  // O modo "microfone pronto" só pode ser aplicado depois que a página do gravador carregou.
  recorderWin.webContents.on('did-finish-load', () => {
    const s = settings.get();
    recorderWin.webContents.send('recorder:command', { cmd: 'warm', mode: s.micWarm, deviceId: s.microphoneId });
  });
}

// Embaixo, no centro da tela principal.
function overlayBounds() {
  const width = 380;
  const height = 64;
  const { workArea } = screen.getPrimaryDisplay();
  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + workArea.height - height - 24,
  };
}

function createOverlayWindow() {
  overlayWin = new BrowserWindow({
    ...overlayBounds(),
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false, // nunca rouba o foco do app onde o texto vai ser colado
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { ...SECURE_WEB_PREFS, preload: path.join(__dirname, 'preload.js') },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setIgnoreMouseEvents(true);
  // Se o processo da página cair, a janela fica transparente (invisível) até ser recarregada.
  overlayWin.webContents.on('render-process-gone', (_e, { reason }) => {
    if (overlayWin.isDestroyed()) return; // app fechando
    log('a barra flutuante caiu, recarregando:', reason);
    overlayWin.webContents.reload();
  });
  overlayWin.loadFile(path.join(__dirname, 'overlay.html'));
}

function setOverlay(next, message) {
  clearTimeout(errorTimer);
  if (next === 'hidden') {
    overlayWin.webContents.send('overlay:state', { state: 'hidden' });
    setTimeout(() => state === 'idle' && overlayWin.hide(), 150);
    return;
  }
  // Recalcula sempre: a tela pode ter mudado (monitor desconectado, resolução, escala).
  overlayWin.setBounds(overlayBounds());
  overlayWin.showInactive();
  overlayWin.webContents.send('overlay:state', { state: next, message });
  if (next === 'error' || next === 'info') errorTimer = setTimeout(() => setOverlay('hidden'), 3500);
}

function createTray() {
  tray = new Tray(smallIcon());
  tray.on('click', () => openSettingsWindow());
  updateTray();
}

// O menu mostra o atalho atual, então é refeito sempre que as configurações mudam.
function updateTray() {
  const label = hotkeyLabel();
  const { doubleTapLock } = settings.get();
  tray.setToolTip(`Ditado — segure ${label} para falar`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Segure ${label} para falar`, enabled: false },
      ...(doubleTapLock ? [{ label: `Dois toques em ${label}: mãos livres`, enabled: false }] : []),
      { label: 'Esc durante a gravação cancela', enabled: false },
      { type: 'separator' },
      { label: 'Configurações…', click: () => openSettingsWindow() },
      { label: 'Assistente de configuração…', click: () => openOnboardingWindow() },
      { type: 'separator' },
      { label: 'Sair', click: () => app.quit() },
    ]),
  );
}

function applySettings(s) {
  recorderWin?.webContents.send('recorder:command', { cmd: 'warm', mode: s.micWarm, deviceId: s.microphoneId });
  hotkey.setTokens(s.hotkey);
  hotkey.setDoubleTapLock(s.doubleTapLock);
  // Só no app instalado: rodando com "npm start", registraria o electron.exe de desenvolvimento.
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: s.openAtLogin, args: [AUTOSTART_ARG] });
  updateTray();
}

// ---------- fluxo do ditado ----------

function onHotkeyStart() {
  if (state !== 'idle') return;
  state = 'listening';
  log('gravando');
  recorderWin.webContents.send('recorder:command', { cmd: 'start', deviceId: settings.get().microphoneId });
  // "Ouvindo…" só quando o microfone entregar o primeiro áudio (evento recorder:ready).
  setOverlay('opening');
  locked = false;
  startWindow = null;
  winHelper.foregroundWindow().then((hwnd) => (startWindow = hwnd));
  maxTimer = setTimeout(() => {
    log('tempo máximo de gravação atingido');
    hotkey.reset();
    onHotkeyStop();
  }, MAX_RECORDING_MS);
}

function onHotkeyLock() {
  if (state !== 'listening') return;
  log('mãos livres: gravação travada');
  locked = true;
  setOverlay('locked', `Mãos livres · toque em ${hotkeyLabel()} para terminar`);
}

function onHotkeyStop() {
  if (state !== 'listening') return;
  clearTimeout(maxTimer);
  state = 'transcribing';
  recorderWin.webContents.send('recorder:command', { cmd: 'stop' });
  setOverlay('transcribing');
}

function onHotkeyCancel() {
  if (state !== 'listening') return;
  clearTimeout(maxTimer);
  state = 'idle';
  log('cancelado');
  recorderWin.webContents.send('recorder:command', { cmd: 'cancel' });
  setOverlay('hidden');
}

async function onAudio(_e, buffer, durationMs, peakLevel) {
  if (state !== 'transcribing') return;
  if (!buffer || durationMs < MIN_DURATION_MS || peakLevel < MIN_PEAK_LEVEL) {
    log(`ignorado (duração ${durationMs} ms, nível ${peakLevel?.toFixed(3)})`);
    return finish();
  }

  const audio = Buffer.from(buffer);
  const id = history.newId();
  const entry = { id, at: new Date().toISOString(), durationMs };
  const { saveHistory, saveAudio } = settings.get();
  if (saveHistory && saveAudio) {
    try {
      entry.audio = history.saveAudio(id, audio);
    } catch (err) {
      log('não foi possível salvar o áudio:', err.message);
    }
  }

  try {
    const result = await audioToText(audio, { log });
    // Quebra de linha no fim colada num terminal executaria o texto como comando.
    result.text = result.text.replace(/\s+$/, '');
    if (!result.text) return finish();
    await hotkey.waitForModifiersReleased();

    // Se o usuário trocou de janela enquanto a transcrição rodava, não cola no lugar errado.
    const nowWindow = await winHelper.foregroundWindow();
    if (startWindow && nowWindow && startWindow !== nowWindow) {
      await copyText(result.text);
      log('a janela em foco mudou: texto copiado em vez de colado');
      state = 'idle';
      setOverlay('info', 'A janela mudou: texto copiado. Use Ctrl+V para colar.');
    } else {
      await pasteText(result.text);
      finish();
    }
    if (saveHistory) history.add({ ...entry, ...result });
  } catch (err) {
    log('erro:', err.message);
    // Guarda a tentativa com o áudio, para dar para ouvir e tentar de novo pelo histórico.
    if (saveHistory && entry.audio) history.add({ ...entry, text: '', error: err.message });
    state = 'idle';
    setOverlay('error', err.message);
  } finally {
    notifyHistoryChanged();
  }
}

function finish() {
  state = 'idle';
  setOverlay('hidden');
}

// ---------- inicialização ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => (settings.get().onboardingDone ? openSettingsWindow() : openOnboardingWindow()));

  app.whenReady().then(() => {
    app.setAppUserModelId('local.ditado');
    settings.load();

    // Só as nossas páginas locais podem usar o microfone.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(permission === 'media' && wc.getURL().startsWith('file://'));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => permission === 'media' && origin.startsWith('file://'));

    createRecorderWindow();
    createOverlayWindow();
    createTray();

    ipcMain.on('recorder:audio', onAudio);
    ipcMain.on('recorder:level', (_e, level) => overlayWin.webContents.send('overlay:level', level));
    ipcMain.on('recorder:ready', (_e, { readyMs, warm, signal }) => {
      log(`microfone pronto em ${readyMs} ms${warm ? ' (já estava aberto)' : ''}${signal ? '' : ' (sem sinal ainda)'}`);
      if (state === 'listening' && !locked) setOverlay('listening');
    });
    ipcMain.on('recorder:error', (_e, message) => {
      log('erro do gravador:', message);
      clearTimeout(maxTimer);
      hotkey.reset();
      state = 'idle';
      setOverlay('error', message);
    });

    hotkey.on('start', onHotkeyStart);
    hotkey.on('lock', onHotkeyLock);
    hotkey.on('stop', onHotkeyStop);
    hotkey.on('cancel', onHotkeyCancel);
    registerSettingsIpc({ hotkey, onChange: applySettings, log, onOnboardingDone: () => log('assistente concluído') });
    // Limpeza do histórico ao abrir e a cada 6 horas.
    const pruneHistory = () => {
      try {
        history.prune(settings.get().historyRetentionDays);
      } catch (err) {
        log('limpeza do histórico falhou:', err.message);
      }
    };
    pruneHistory();
    setInterval(pruneHistory, 6 * 60 * 60 * 1000);
    applySettings(settings.get());
    winHelper.start();
    hotkey.start();

    if (!settings.get().onboardingDone) {
      log('primeira execução: abrindo o assistente');
      openOnboardingWindow();
    } else if (!settings.getApiKey()) {
      log('falta a chave da Groq: abrindo as configurações');
      openSettingsWindow();
    } else {
      log(`pronto: segure ${hotkeyLabel()} para falar`);
      if (!launchedAtLogin) openSettingsWindow();
    }
  });

  // App de bandeja: fechar janelas não encerra o app.
  app.on('window-all-closed', () => {});
  app.on('will-quit', () => {
    hotkey.stop();
    winHelper.stop();
  });
}
