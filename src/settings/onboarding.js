// Assistente de primeira execução: chave da Groq, privacidade, microfone, atalho e teste.
const api = window.ditado;
const $ = (id) => document.getElementById(id);
const steps = [...document.querySelectorAll('.step')];
const PROVIDER_STEP = 1;
const KEY_STEP = 2;
const PRIVACY_STEP = 3;
const MIC_STEP = 4;
const TEST_STEP = 6;

const PROVIDERS = {
  groq: {
    name: 'Groq',
    of: 'da Groq',
    desc: 'Grátis para uso pessoal, com conta Google ou e-mail. Muito rápido.',
    prefixes: ['gsk_'],
  },
  gemini: {
    name: 'Google Gemini',
    of: 'do Gemini',
    desc: 'Para quem já tem uma chave do Gemini, por exemplo fornecida pela empresa, ou quer criar uma no Google AI Studio.',
    // Desde 28/05/2026 o Google AI Studio cria chaves "AQ."; chaves antigas começam com "AIza".
    prefixes: ['AQ.', 'AIza'],
  },
};
const provider = () => PROVIDERS[state.settings.provider];
const prefixText = () => provider().prefixes.join(' ou ');

let state = null;
let current = 0;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

let toastTimer;
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

const kbd = (labels) => labels.flatMap((l, i) => [...(i ? [' + '] : []), el('kbd', { textContent: l })]);

// ---------- navegação ----------

function go(index) {
  if (current === MIC_STEP) stopMeter();
  current = Math.max(0, Math.min(steps.length - 1, index));
  steps.forEach((s, i) => s.classList.toggle('active', i === current));
  $('dots').replaceChildren(
    ...steps.map((_, i) => el('li', { className: i < current ? 'done' : i === current ? 'current' : '', title: steps[i].dataset.title })),
  );
  $('step-label').textContent = `${current + 1} de ${steps.length} · ${steps[current].dataset.title}`;
  $('back').style.visibility = current === 0 ? 'hidden' : 'visible';
  updateNext();
  if (current === MIC_STEP) startMeter();
  if (current === TEST_STEP) setTimeout(() => $('test-area').focus(), 50);
  if (current === steps.length - 1) renderFinal();
}

function updateNext() {
  const next = $('next');
  next.disabled = false;
  if (current === 0) next.textContent = 'Começar';
  else if (current === KEY_STEP) {
    next.textContent = 'Continuar';
    next.disabled = !state.settings.apiKeySet;
  } else if (current === PRIVACY_STEP) next.textContent = state.settings.provider === 'groq' ? 'Já fiz / Pular' : 'Continuar';
  else if (current === TEST_STEP) next.textContent = $('test-area').value.trim() ? 'Continuar' : 'Pular teste';
  else if (current === steps.length - 1) next.textContent = 'Concluir';
  else next.textContent = 'Continuar';
}

$('back').addEventListener('click', () => go(current - 1));
$('next').addEventListener('click', async () => {
  if (current === steps.length - 1) {
    await api.finishOnboarding();
    return;
  }
  go(current + 1);
});

// ---------- chave ----------

document.querySelectorAll('[data-link]').forEach((b) => b.addEventListener('click', () => api.openLink(b.dataset.link)));

// ---------- serviço de IA ----------

function renderProvider() {
  const currentProvider = state.settings.provider;
  $('provider-choices').replaceChildren(
    ...Object.entries(PROVIDERS).map(([id, p]) =>
      el(
        'button',
        {
          className: `choice${id === currentProvider ? ' selected' : ''}`,
          onclick: async () => {
            state = await api.updateSettings({ provider: id });
            $('key-message').textContent = '';
            renderProvider();
          },
        },
        el('strong', { textContent: p.name }),
        el('span', { textContent: p.desc }),
      ),
    ),
  );
  document.querySelectorAll('[data-provider]').forEach((node) => node.classList.toggle('hidden', node.dataset.provider !== currentProvider));
  $('key-input').placeholder = provider().prefixes.map((p) => `${p}...`).join(' ou ');
  if (state.settings.apiKeySet) {
    $('key-message').replaceChildren(el('span', { className: 'success', textContent: `✓ Chave ${provider().of} já salva (${state.settings.apiKeyHint}).` }));
  }
  updateNext();
}

$('key-paste').addEventListener('click', async () => {
  const key = await api.readKeyFromClipboard();
  if (key) {
    $('key-input').value = key;
    $('key-save').click();
  } else {
    $('key-message').textContent = `A área de transferência não tem uma chave ${provider().of} (começando com ${prefixText()}). Copie a chave e tente de novo.`;
  }
});

$('key-save').addEventListener('click', async () => {
  const key = $('key-input').value.trim();
  if (!key) return;
  if (!provider().prefixes.some((p) => key.startsWith(p))) {
    $('key-message').textContent = `Essa não parece uma chave ${provider().of}: ela começa com ${prefixText()}.`;
    return;
  }
  $('key-message').textContent = `Verificando a chave ${provider().of}…`;
  const result = await api.setApiKey(key);
  if (!result.ok) {
    $('key-message').textContent = `${result.error} Confira se copiou a chave inteira.`;
    return;
  }
  state = result.state;
  $('key-input').value = '';
  $('key-message').replaceChildren(el('span', { className: 'success', textContent: '✓ Chave válida e salva.' }));
  updateNext();
});
$('key-input').addEventListener('keydown', (e) => e.key === 'Enter' && $('key-save').click());

// ---------- microfone ----------

let micStream = null;
let micCtx = null;
let micTimer = null;

async function loadMicrophones() {
  const select = $('microphone');
  let devices = await navigator.mediaDevices.enumerateDevices();
  if (devices.some((d) => d.kind === 'audioinput' && !d.label)) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      // sem microfone: o aviso aparece ao testar
    }
  }
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  select.replaceChildren(
    el('option', { value: 'default', textContent: 'Padrão do Windows' }),
    ...mics.map((d) => el('option', { value: d.deviceId, textContent: d.label || 'Microfone' })),
  );
  select.value = [...select.options].some((o) => o.value === state.settings.microphoneId) ? state.settings.microphoneId : 'default';
}

async function startMeter() {
  stopMeter();
  const id = $('microphone').value || 'default';
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: id === 'default' ? true : { deviceId: { exact: id } } });
  } catch (err) {
    $('mic-message').textContent = `Não foi possível abrir o microfone (${err.message}). Confira em Configurações do Windows → Privacidade → Microfone.`;
    return;
  }
  $('mic-message').textContent = '';
  micCtx = new AudioContext();
  const analyser = micCtx.createAnalyser();
  analyser.fftSize = 512;
  micCtx.createMediaStreamSource(micStream).connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  micTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    $('mic-meter-bar').style.width = `${Math.min(100, Math.sqrt(sum / data.length) * 600)}%`;
  }, 60);
}

function stopMeter() {
  clearInterval(micTimer);
  micCtx?.close();
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = micCtx = null;
  $('mic-meter-bar').style.width = '0';
}

$('microphone').addEventListener('change', async (e) => {
  state = await api.updateSettings({ microphoneId: e.target.value });
  startMeter();
});

// ---------- atalho ----------

const PRESET_INFO = {
  'Ctrl + Win': 'Segure as duas teclas do canto inferior esquerdo.',
  'Caps Lock': 'Uma tecla só. Ela deixa de travar maiúsculas.',
  'Ctrl + Alt': 'Alternativa se as outras não forem confortáveis.',
};
const same = (a, b) => a.length === b.length && a.every((t, i) => t === b[i]);

function renderPresets() {
  $('presets').replaceChildren(
    ...state.presets.map((p) =>
      el(
        'button',
        {
          className: `choice${same(p.tokens, state.settings.hotkey) ? ' selected' : ''}`,
          onclick: async () => {
            state = await api.updateSettings({ hotkey: p.tokens });
            renderPresets();
          },
        },
        el('strong', { textContent: p.label }),
        el('span', { textContent: PRESET_INFO[p.label] ?? '' }),
      ),
    ),
  );
  $('double-tap').checked = state.settings.doubleTapLock;
  $('test-keys').replaceChildren(...kbd(state.hotkeyLabels));
}

$('double-tap').addEventListener('change', async (e) => {
  state = await api.updateSettings({ doubleTapLock: e.target.checked });
});

// ---------- teste ----------

$('test-area').addEventListener('input', () => {
  if ($('test-area').value.trim()) {
    $('test-message').replaceChildren(el('span', { className: 'success', textContent: '✓ Funcionou! O texto foi colado aqui.' }));
  }
  updateNext();
});

// ---------- final ----------

function renderFinal() {
  const keys = () => kbd(state.hotkeyLabels);
  const items = [['Segure ', ...keys(), ', fale e solte para ditar em qualquer app.']];
  if (state.settings.doubleTapLock) items.push(['Dois toques em ', ...keys(), ' para falar sem segurar; mais um toque termina.']);
  items.push([el('kbd', { textContent: 'Esc' }), ' durante a gravação cancela.']);
  $('final-howto').replaceChildren(...items.map((parts) => el('li', {}, ...parts)));
  $('open-at-login').checked = state.settings.openAtLogin;
  $('open-at-login').disabled = !state.isPackaged;
}

$('open-at-login').addEventListener('change', async (e) => {
  state = await api.updateSettings({ openAtLogin: e.target.checked });
});

// ---------- início ----------

(async () => {
  state = await api.getSettings();
  renderProvider();
  renderPresets();
  await loadMicrophones();
  go(0);
})();
