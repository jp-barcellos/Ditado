// Atalho global, configurável.
// O atalho é uma lista de "tokens": 'ctrl', 'win', 'alt', 'shift' (qualquer lado) ou
// 'key:<código>' para uma tecla específica. Ex.: ['ctrl', 'win'] ou ['key:58'] (Caps Lock).
//
// Gestos:
//   segurar → grava enquanto estiver pressionado (emite 'start' e, ao soltar, 'stop')
//   dois toques rápidos → trava a gravação, mãos livres ('start', depois 'lock');
//                         o próximo toque encerra ('stop')
//   Esc durante a gravação → 'cancel'
//
// O uiohook só observa o teclado; não bloqueia as teclas para os outros apps.
const { EventEmitter } = require('node:events');
const { uIOhook, UiohookKey: K } = require('uiohook-napi');

const TAP_MS = 300; // soltar antes disso conta como toque, não como "segurar"
const DOUBLE_TAP_MS = 350; // tempo para o segundo toque

const MODIFIER_TOKENS = {
  ctrl: new Set([K.Ctrl, K.CtrlRight]),
  alt: new Set([K.Alt, K.AltRight]),
  shift: new Set([K.Shift, K.ShiftRight]),
  win: new Set([K.Meta, K.MetaRight]),
};
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'win'];
const ALL_MODIFIERS = new Set(Object.values(MODIFIER_TOKENS).flatMap((s) => [...s]));
const CAPS_TOKEN = `key:${K.CapsLock}`;

const KEY_NAMES = Object.fromEntries(Object.entries(K).map(([name, code]) => [code, name]));
const LABELS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win', [CAPS_TOKEN]: 'Caps Lock', [`key:${K.Space}`]: 'Espaço' };

function tokenFor(code) {
  for (const [token, codes] of Object.entries(MODIFIER_TOKENS)) if (codes.has(code)) return token;
  return `key:${code}`;
}

function tokenLabel(token) {
  if (LABELS[token]) return LABELS[token];
  const code = Number(token.slice(4));
  return KEY_NAMES[code] ?? `Tecla ${code}`;
}

const formatHotkey = (tokens) => tokens.map(tokenLabel).join(' + ');

function sortTokens(tokens) {
  const mods = MODIFIER_ORDER.filter((m) => tokens.includes(m));
  return [...mods, ...tokens.filter((t) => !MODIFIER_TOKENS[t])];
}

// Teclas que podem ser atalho sem atrapalhar a digitação.
function isDedicatedKey(token) {
  return token === CAPS_TOKEN || /^F(1[3-9]|2[0-4])$/.test(KEY_NAMES[Number(token.slice(4))] ?? '');
}

// Aviso sobre atalhos problemáticos (null = sem problema).
function hotkeyWarning(tokens) {
  if (!tokens?.length) return 'Escolha pelo menos uma tecla.';
  if (tokens.length === 1 && MODIFIER_TOKENS[tokens[0]]) {
    return 'Uma tecla modificadora sozinha dispara o tempo todo. Combine com outra tecla.';
  }
  if (tokens.some((t) => !MODIFIER_TOKENS[t] && !isDedicatedKey(t))) {
    return 'Teclas comuns (letras, espaço…) também chegam ao app em foco. Prefira Caps Lock ou só modificadoras, como Ctrl + Win.';
  }
  return null;
}

class Hotkey extends EventEmitter {
  // onActivate: chamado a cada vez que o atalho é pressionado (para evitar o menu Iniciar).
  // onRestoreCaps: chamado quando é preciso desfazer a troca de maiúsculas do Caps Lock.
  constructor({ tokens = ['ctrl', 'win'], doubleTapLock = true, onActivate, onRestoreCaps } = {}) {
    super();
    this.pressed = new Set();
    this.recording = null; // tokens coletados enquanto o usuário grava um novo atalho
    this.onActivate = onActivate;
    this.onRestoreCaps = onRestoreCaps;
    this.doubleTapLock = doubleTapLock;
    this.capsPresses = 0;
    this.ignoreCaps = 0;
    this.setTokens(tokens);
  }

  // idle | holding | tapWait | lockPress | locked | stopPress | suppressed
  setState(next) {
    this.state = next;
    clearTimeout(this.tapTimer);
  }

  setTokens(tokens) {
    this.tokens = sortTokens(tokens);
    this.setState('idle');
  }

  setDoubleTapLock(enabled) {
    this.doubleTapLock = enabled;
  }

  get busy() {
    return this.state !== 'idle';
  }

  // Volta ao repouso (ex.: gravação encerrada por tempo máximo).
  reset() {
    this.setState(this.tokens.some((t) => this.isHeld(t)) ? 'suppressed' : 'idle');
  }

  start() {
    uIOhook.on('keydown', (e) => this.onDown(e.keycode));
    uIOhook.on('keyup', (e) => this.onUp(e.keycode));
    uIOhook.start();
  }

  stop() {
    uIOhook.stop();
  }

  isHeld(token) {
    const codes = MODIFIER_TOKENS[token] ?? [Number(token.slice(4))];
    for (const c of codes) if (this.pressed.has(c)) return true;
    return false;
  }

  comboHeld() {
    return this.tokens.length > 0 && this.tokens.every((t) => this.isHeld(t));
  }

  // Grava um novo atalho: junta o que for pressionado até essas teclas serem soltas.
  // Emite 'recorded' com os tokens, ou null se o usuário apertar Esc sozinho.
  startRecording() {
    this.setState('idle');
    this.recording = new Set();
  }

  cancelRecording() {
    this.recording = null;
  }

  // O toque de Caps Lock que nós mesmos injetamos também chega aqui; descarta.
  isInjectedCaps(code) {
    if (code !== K.CapsLock || this.ignoreCaps === 0) return false;
    this.ignoreCaps--;
    return true;
  }

  onDown(code) {
    if (this.isInjectedCaps(code)) return;
    if (this.pressed.has(code)) return; // repetição automática da tecla
    this.pressed.add(code);

    if (this.recording) {
      if (code === K.Escape && this.recording.size === 0) {
        this.recording = null;
        this.emit('recorded', null);
      } else {
        this.recording.add(tokenFor(code));
        if (tokenFor(code) === 'win') this.onActivate?.(this); // evita o menu Iniciar aqui também
      }
      return;
    }

    if (code === K.Escape && ['holding', 'tapWait', 'lockPress', 'locked'].includes(this.state)) {
      this.setState(this.comboHeld() ? 'suppressed' : 'idle');
      this.emit('cancel');
      this.finishGesture();
      return;
    }

    if (code === K.CapsLock && this.tokens.includes(CAPS_TOKEN)) this.capsPresses++;
    if (!this.tokens.includes(tokenFor(code)) || !this.comboHeld()) return;

    if (this.state === 'idle') {
      this.onActivate?.(this);
      this.pressedAt = Date.now();
      this.setState('holding');
      this.emit('start');
    } else if (this.state === 'tapWait') {
      this.onActivate?.(this);
      this.setState('lockPress');
      this.emit('lock');
    } else if (this.state === 'locked') {
      this.onActivate?.(this);
      this.setState('stopPress');
      this.emit('stop');
    }
  }

  onUp(code) {
    if (this.isInjectedCaps(code)) return;
    this.pressed.delete(code);

    if (this.recording?.size && [...this.recording].every((t) => !this.isHeld(t))) {
      const tokens = sortTokens([...this.recording]);
      this.recording = null;
      this.emit('recorded', tokens);
    }

    if (this.tokens.includes(tokenFor(code))) {
      if (this.state === 'holding') {
        if (this.doubleTapLock && Date.now() - this.pressedAt < TAP_MS) {
          // Pode ser o primeiro de dois toques: espera um pouco antes de decidir.
          this.setState('tapWait');
          this.tapTimer = setTimeout(() => {
            this.setState('idle');
            this.emit('cancel'); // um toque só, curto demais para ser fala
            this.finishGesture();
          }, DOUBLE_TAP_MS);
        } else {
          this.setState('idle');
          this.emit('stop');
        }
      } else if (this.state === 'lockPress') {
        this.setState('locked');
      } else if (this.state === 'stopPress' || this.state === 'suppressed') {
        this.setState('idle');
      }
    }
    if (this.state === 'idle') this.finishGesture();

    if (this.waiters && !this.anyModifierHeld()) {
      this.waiters.forEach((resolve) => resolve());
      this.waiters = null;
    }
  }

  // Cada aperto do Caps Lock troca maiúsculas/minúsculas no Windows. No fim do gesto,
  // se a troca ficou "ímpar", pede um toque extra para voltar ao estado de antes.
  finishGesture() {
    if (this.pressed.has(K.CapsLock)) return;
    if (this.capsPresses % 2 === 1) {
      this.ignoreCaps = 2;
      setTimeout(() => (this.ignoreCaps = 0), 1000);
      this.onRestoreCaps?.();
    }
    this.capsPresses = 0;
  }

  anyModifierHeld() {
    for (const c of ALL_MODIFIERS) if (this.pressed.has(c)) return true;
    return false;
  }

  // Resolve quando nenhuma tecla modificadora estiver pressionada, para o Ctrl+V
  // simulado não virar Win+Ctrl+V. Desiste após timeoutMs.
  waitForModifiersReleased(timeoutMs = 2000) {
    if (!this.anyModifierHeld()) return Promise.resolve();
    return new Promise((resolve) => {
      (this.waiters ??= []).push(resolve);
      setTimeout(() => {
        this.pressed.clear();
        resolve();
      }, timeoutMs);
    });
  }
}

module.exports = { Hotkey, formatHotkey, hotkeyWarning, CAPS_TOKEN, TAP_MS, DOUBLE_TAP_MS };
