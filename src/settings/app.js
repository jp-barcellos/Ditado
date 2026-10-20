// Janela de configurações. Toda alteração é salva na hora.
const api = window.ditado;
const $ = (id) => document.getElementById(id);

let state = null; // { settings, languages, hotkeyLabels, hotkeyWarning }
let available = { transcribe: [], format: [] };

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
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

async function save(partial) {
  state = await api.updateSettings(partial);
  render();
  toast('Salvo');
}

// ---------- navegação ----------

document.querySelectorAll('.nav').forEach((btn) => {
  btn.addEventListener('click', () => showPage(btn.dataset.page));
});

function showPage(page) {
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
  if (page === 'historico') loadHistory();
  if (page !== 'geral') stopMicTest();
}

// ---------- geral ----------

const kbd = (labels) => labels.flatMap((l, i) => [...(i ? [' + '] : []), el('kbd', { textContent: l })]);

// Instruções sempre de acordo com o atalho e as opções atuais.
function renderHowto() {
  const keys = () => kbd(state.hotkeyLabels);
  const items = [
    ['Segure ', ...keys(), ', fale e solte. O texto é colado onde o cursor estiver.'],
  ];
  if (state.settings.doubleTapLock) {
    items.push(['Mãos livres: dois toques rápidos em ', ...keys(), ' travam a gravação. Toque mais uma vez para terminar.']);
  }
  items.push([el('kbd', { textContent: 'Esc' }), ' durante a gravação cancela, sem colar nada.']);
  items.push(['Nomes de sistemas, pessoas ou siglas saindo errado? Adicione na aba Dicionário.']);
  items.push(['Gravações em silêncio ou muito curtas são ignoradas.']);
  $('howto-list').replaceChildren(...items.map((parts) => el('li', {}, ...parts)));
}

const sameTokens = (a, b) => a.length === b.length && a.every((t, i) => t === b[i]);

function renderHotkey() {
  $('hotkey-chips').replaceChildren(...state.hotkeyLabels.map((label) => el('span', { className: 'chip', textContent: label })));
  $('hotkey-presets').replaceChildren(
    ...state.presets.map((p) =>
      el('button', {
        className: `btn${sameTokens(p.tokens, state.settings.hotkey) ? ' selected' : ''}`,
        textContent: p.label,
        onclick: () => save({ hotkey: p.tokens }),
      }),
    ),
  );
  $('hotkey-note').textContent = state.hotkeyNote ?? '';
  $('hotkey-note').classList.toggle('hidden', !state.hotkeyNote);
  $('hotkey-warning').textContent = state.hotkeyWarning ?? '';
  $('hotkey-warning').classList.toggle('hidden', !state.hotkeyWarning);
  $('double-tap').checked = state.settings.doubleTapLock;
  $('open-at-login').checked = state.settings.openAtLogin;
  $('open-at-login').disabled = !state.isPackaged;
  if (!state.isPackaged) $('login-hint').textContent = 'Funciona no app instalado (não ao rodar com npm start).';
  $('version').textContent = `Versão ${state.version}`;
  renderHowto();
}

$('double-tap').addEventListener('change', (e) => save({ doubleTapLock: e.target.checked }));
$('open-at-login').addEventListener('change', (e) => save({ openAtLogin: e.target.checked }));

$('hotkey-change').addEventListener('click', async () => {
  const btn = $('hotkey-change');
  if (btn.dataset.recording) {
    await api.cancelHotkeyRecording();
    return;
  }
  btn.dataset.recording = '1';
  btn.textContent = 'Cancelar';
  $('hotkey-recording').classList.remove('hidden');
  const result = await api.recordHotkey();
  delete btn.dataset.recording;
  btn.textContent = 'Gravar outro';
  $('hotkey-recording').classList.add('hidden');
  if (result) {
    state = result;
    render();
    toast(result.saved ? 'Atalho salvo' : 'Atalho não alterado');
  }
});

$('language').addEventListener('change', (e) => save({ language: e.target.value }));
$('mic-warm').addEventListener('change', (e) => save({ micWarm: e.target.value }));
$('microphone').addEventListener('change', (e) => {
  save({ microphoneId: e.target.value });
  if (micStream) startMicTest();
});

async function loadMicrophones() {
  let devices = await navigator.mediaDevices.enumerateDevices();
  // Sem permissão ativa os nomes vêm vazios; abrir o microfone uma vez libera os nomes.
  if (devices.some((d) => d.kind === 'audioinput' && !d.label)) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      // sem microfone: mostra só o padrão
    }
  }
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const select = $('microphone');
  select.replaceChildren(
    el('option', { value: 'default', textContent: 'Padrão do Windows' }),
    ...mics.map((d) => el('option', { value: d.deviceId, textContent: d.label || 'Microfone' })),
  );
  const saved = state.settings.microphoneId;
  select.value = [...select.options].some((o) => o.value === saved) ? saved : 'default';
}

let micStream = null;
let micCtx = null;
let micTimer = null;

async function startMicTest() {
  stopMicTest();
  const id = $('microphone').value;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: id === 'default' ? true : { deviceId: { exact: id } },
    });
  } catch (err) {
    toast(`Não foi possível abrir o microfone: ${err.message}`);
    return;
  }
  micCtx = new AudioContext();
  const analyser = micCtx.createAnalyser();
  analyser.fftSize = 512;
  micCtx.createMediaStreamSource(micStream).connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  $('mic-meter').classList.remove('hidden');
  $('mic-test').textContent = 'Parar';
  micTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    $('mic-meter-bar').style.width = `${Math.min(100, Math.sqrt(sum / data.length) * 600)}%`;
  }, 60);
}

function stopMicTest() {
  clearInterval(micTimer);
  micCtx?.close();
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = micCtx = null;
  $('mic-meter').classList.add('hidden');
  $('mic-test').textContent = 'Testar';
}

$('mic-test').addEventListener('click', () => (micStream ? stopMicTest() : startMicTest()));

// ---------- provedor, chave e modelos ----------

const PROVIDERS = {
  groq: { name: 'Groq', of: 'da Groq', desc: 'Grátis para uso pessoal. Whisper para transcrever e outro modelo para revisar.', placeholder: 'gsk_...' },
  gemini: { name: 'Google Gemini', of: 'do Gemini', desc: 'Use a chave da sua empresa ou do Google AI Studio. Um modelo faz tudo.', placeholder: 'AQ... ou AIza...' },
};
const providerOf = () => PROVIDERS[state.settings.provider].of;

function renderProvider() {
  const current = state.settings.provider;
  $('provider-choices').replaceChildren(
    ...Object.entries(PROVIDERS).map(([id, p]) =>
      el(
        'button',
        {
          className: `choice${id === current ? ' selected' : ''}`,
          onclick: async () => {
            if (id === current) return;
            available = {};
            await save({ provider: id });
            if (state.settings.apiKeySet) loadModels();
          },
        },
        el('strong', { textContent: p.name }),
        el('span', { textContent: `${p.desc}${state.settings.keys[id].set ? ' · chave salva' : ''}` }),
      ),
    ),
  );
  // Mostra só o que vale para o provedor escolhido.
  document.querySelectorAll('[data-provider]').forEach((node) => node.classList.toggle('hidden', node.dataset.provider !== current));
  $('key-title').textContent = `Chave ${providerOf()}`;
  $('key-input').placeholder = PROVIDERS[current].placeholder;
}

function renderKey() {
  const { apiKeySet, apiKeyHint } = state.settings;
  const status = $('key-status');
  if (apiKeySet) {
    status.replaceChildren(
      el('span', { className: 'chip', textContent: `Salva ${apiKeyHint}` }),
      el('button', { className: 'btn', textContent: 'Trocar', onclick: () => showKeyForm(true) }),
      el('button', { className: 'btn danger', textContent: 'Remover', onclick: removeKey }),
    );
    if (!$('key-input').value) showKeyForm(false);
  } else {
    status.replaceChildren(el('span', { className: 'chip', textContent: 'Nenhuma chave' }));
    showKeyForm(true);
  }
}

function showKeyForm(show) {
  $('key-form').classList.toggle('hidden', !show);
  $('key-cancel').classList.toggle('hidden', !state.settings.apiKeySet);
  if (show && $('page-ia').classList.contains('active')) $('key-input').focus();
}

async function removeKey() {
  if (!confirm(`Remover a chave ${providerOf()}? O ditado para de funcionar até você salvar outra.`)) return;
  state = await api.clearApiKey();
  render();
}

$('key-save').addEventListener('click', async () => {
  const key = $('key-input').value.trim();
  if (!key) return;
  $('key-message').textContent = 'Verificando a chave…';
  const result = await api.setApiKey(key);
  if (!result.ok) {
    $('key-message').textContent = result.error;
    return;
  }
  $('key-input').value = '';
  $('key-message').textContent = 'Chave válida e salva.';
  state = result.state;
  showKeyForm(false);
  render();
  loadModels();
});
$('key-input').addEventListener('keydown', (e) => e.key === 'Enter' && $('key-save').click());
$('key-cancel').addEventListener('click', () => {
  $('key-input').value = '';
  showKeyForm(false);
});
document.querySelectorAll('[data-link]').forEach((a) =>
  a.addEventListener('click', (e) => {
    e.preventDefault();
    api.openLink(a.dataset.link);
  }),
);
document.querySelectorAll('.open-onboarding').forEach((b) => b.addEventListener('click', () => api.openOnboarding()));

// Lista ordenada: os ativos na ordem salva, depois os disponíveis desativados.
function renderModelList(listId, field, availableIds, { required }) {
  availableIds ??= [];
  const enabled = state.settings[field];
  const rest = availableIds.filter((id) => !enabled.includes(id));
  const items = [...enabled.map((id) => ({ id, on: true })), ...rest.map((id) => ({ id, on: false }))];

  const commit = (next) => {
    const ids = next.filter((i) => i.on).map((i) => i.id);
    if (required && !ids.length) {
      toast('Deixe pelo menos um modelo ativo');
      render();
      return;
    }
    save({ [field]: ids });
  };

  $(listId).replaceChildren(
    ...items.map((item, i) => {
      const box = el('input', { type: 'checkbox', checked: item.on });
      box.addEventListener('change', () => {
        items[i] = { ...item, on: box.checked };
        commit(items);
      });
      const move = (delta) => {
        const j = i + delta;
        if (j < 0 || j >= items.length) return;
        [items[i], items[j]] = [items[j], items[i]];
        commit(items);
      };
      const notAvailable = availableIds.length && !availableIds.includes(item.id);
      return el(
        'li',
        { className: item.on ? '' : 'disabled' },
        el('span', { className: 'order', textContent: item.on ? `${enabled.indexOf(item.id) + 1}.` : '' }),
        box,
        el('span', { className: 'name', textContent: item.id }),
        el('span', { className: 'tag', textContent: notAvailable ? 'indisponível na sua conta' : '' }),
        el('button', { className: 'btn small', textContent: '↑', title: 'Subir', disabled: !item.on || i === 0, onclick: () => move(-1) }),
        el('button', { className: 'btn small', textContent: '↓', title: 'Descer', disabled: !item.on || !items[i + 1]?.on, onclick: () => move(1) }),
      );
    }),
  );
}

async function loadModels() {
  $('models-message').textContent = '';
  const result = await api.listModels();
  if (result.error) {
    $('models-message').textContent = `Não foi possível buscar a lista de modelos: ${result.error}`;
    return;
  }
  available = result;
  render();
}
document.querySelectorAll('.models-reload').forEach((b) => b.addEventListener('click', loadModels));
$('format').addEventListener('change', (e) => save({ format: e.target.checked }));

// ---------- instruções (prompt) ----------

const promptInUse = () => state.settings.customPrompt.trim() || state.defaultPrompt;

function renderPrompt() {
  const custom = Boolean(state.settings.customPrompt.trim());
  $('prompt-status').textContent = custom ? 'Personalizado' : 'Padrão';
  // Não sobrescreve o que o usuário está editando.
  if (document.activeElement !== $('prompt-text')) $('prompt-text').value = promptInUse();
  $('prompt-reset').disabled = !custom;
}

$('prompt-save').addEventListener('click', async () => {
  const text = $('prompt-text').value.trim();
  if (!text) {
    toast('As instruções não podem ficar vazias. Use "Restaurar padrão".');
    return;
  }
  // Igual ao padrão: guarda vazio, para seguir as melhorias futuras do padrão.
  await save({ customPrompt: text === state.defaultPrompt.trim() ? '' : text });
  $('prompt-text').blur();
  renderPrompt();
});
$('prompt-reset').addEventListener('click', async () => {
  if (!confirm('Voltar às instruções padrão? As suas alterações serão perdidas.')) return;
  await save({ customPrompt: '' });
  $('prompt-text').value = state.defaultPrompt;
  renderPrompt();
});

// ---------- dicionário ----------

let editingIndex = null; // termo sendo editado, ou null ao adicionar

const parseHints = (text) => [...new Set(text.split(',').map((h) => h.trim()).filter(Boolean))].slice(0, 10);

function resetDictForm() {
  editingIndex = null;
  $('dict-term').value = '';
  $('dict-hints').value = '';
  $('dict-force').checked = false;
  $('dict-form-title').textContent = 'Adicionar termo';
  $('dict-save').textContent = 'Adicionar';
  $('dict-cancel').classList.add('hidden');
  if (state) renderDictionary();
}

function editEntry(entry, index) {
  editingIndex = index;
  $('dict-term').value = entry.term;
  $('dict-hints').value = entry.hints.join(', ');
  $('dict-force').checked = entry.force;
  $('dict-form-title').textContent = `Editar "${entry.term}"`;
  $('dict-save').textContent = 'Salvar';
  $('dict-cancel').classList.remove('hidden');
  renderDictionary();
  $('dict-term').focus();
}

async function removeEntry(index) {
  const next = state.settings.dictionary.filter((_, i) => i !== index);
  if (editingIndex === index) resetDictForm();
  else if (editingIndex !== null && editingIndex > index) editingIndex--;
  await save({ dictionary: next });
}

// Tabela com os termos já cadastrados, em ordem alfabética, com busca.
function renderDictionary() {
  const list = state.settings.dictionary;
  const q = $('dict-search').value.trim().toLowerCase();
  const rows = list
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => !q || `${entry.term} ${entry.hints.join(' ')}`.toLowerCase().includes(q))
    .sort((a, b) => a.entry.term.localeCompare(b.entry.term, 'pt-BR'));

  $('dict-count').textContent = `Termos cadastrados (${list.length})`;
  $('dict-list').replaceChildren(
    ...rows.map(({ entry, index }) =>
      el(
        'tr',
        { className: index === editingIndex ? 'editing' : '' },
        el('td', { className: 'term', textContent: entry.term }),
        el('td', { className: 'hints', textContent: entry.hints.join(', ') || '—' }),
        el('td', { className: 'force', textContent: entry.force ? 'Sim' : '—' }),
        el(
          'td',
          { className: 'actions' },
          el('button', { className: 'btn small', textContent: 'Editar', onclick: () => editEntry(entry, index) }),
          el('button', { className: 'btn small danger', textContent: 'Remover', onclick: () => removeEntry(index) }),
        ),
      ),
    ),
  );
  const empty = !rows.length;
  document.querySelector('.dict-table').classList.toggle('hidden', empty);
  $('dict-empty').classList.toggle('hidden', !empty);
  $('dict-empty').textContent = list.length ? 'Nenhum termo encontrado.' : 'Nenhum termo ainda. Adicione acima ou importe uma lista.';
}

$('dict-search').addEventListener('input', renderDictionary);

$('dict-save').addEventListener('click', async () => {
  const term = $('dict-term').value.replace(/\s+/g, ' ').trim();
  if (!term) {
    toast('Escreva o termo como ele deve aparecer');
    return;
  }
  const hints = parseHints($('dict-hints').value);
  const force = $('dict-force').checked;
  if (force && !hints.length) {
    toast('"Sempre trocar" precisa de pelo menos uma variação');
    return;
  }
  const list = [...state.settings.dictionary];
  const duplicate = list.findIndex((e, i) => i !== editingIndex && e.term.toLowerCase() === term.toLowerCase());
  if (duplicate >= 0) {
    toast(`"${list[duplicate].term}" já está no dicionário`);
    return;
  }
  const entry = { term, hints, force };
  if (editingIndex === null) list.push(entry);
  else list[editingIndex] = entry;
  await save({ dictionary: list });
  resetDictForm();
});
['dict-term', 'dict-hints'].forEach((id) => $(id).addEventListener('keydown', (e) => e.key === 'Enter' && $('dict-save').click()));
$('dict-cancel').addEventListener('click', resetDictForm);

$('dict-export').addEventListener('click', async () => {
  if (!state.settings.dictionary.length) {
    toast('O dicionário está vazio');
    return;
  }
  const r = await api.exportDictionary();
  if (r.ok) toast(`${r.count} termo(s) exportado(s)`);
});
$('dict-import').addEventListener('click', async () => {
  const r = await api.importDictionary();
  if (r.error) toast(r.error);
  if (!r.ok) return;
  state = r.state;
  render();
  toast(`${r.added} termo(s) novo(s), ${r.updated} atualizado(s)`);
});

// ---------- histórico ----------

let history = [];

async function loadHistory() {
  history = await api.listHistory();
  renderHistory();
}

let audioUrls = [];

async function playAudio(h, container, button) {
  const existing = container.querySelector('audio');
  if (existing) {
    existing.paused ? existing.play() : existing.pause();
    return;
  }
  button.disabled = true;
  const bytes = await api.historyAudio(h.audio);
  button.disabled = false;
  if (!bytes) {
    toast('O áudio deste ditado não está mais guardado');
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }));
  audioUrls.push(url);
  const player = el('audio', { controls: true, src: url });
  container.append(player);
  player.play();
}

function renderHistory() {
  audioUrls.forEach((u) => URL.revokeObjectURL(u));
  audioUrls = [];
  const q = $('history-search').value.trim().toLowerCase();
  const items = q ? history.filter((h) => `${h.text} ${h.raw ?? ''} ${h.error ?? ''}`.toLowerCase().includes(q)) : history;
  const list = $('history-list');
  if (!items.length) {
    list.replaceChildren(el('div', { className: 'empty', textContent: q ? 'Nada encontrado.' : 'Nenhum ditado ainda.' }));
    return;
  }
  list.replaceChildren(
    ...items.map((h) => {
      const failed = Boolean(h.error) && !h.text;
      const raw = el('div', { className: 'raw hidden', textContent: `Transcrição bruta: ${h.raw ?? h.text}` });
      const player = el('div');
      const when = new Date(h.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      const secs = h.durationMs ? ` · ${Math.round(h.durationMs / 1000)} s de fala` : '';
      const fmt = (n) => n.toLocaleString('pt-BR');
      const tokens = h.usage ? ` · ${fmt(h.usage.input + h.usage.output)} tokens` : '';
      const tokensTitle = h.usage
        ? `Entrada: ${fmt(h.usage.input)} tokens (áudio + instruções) · Saída: ${fmt(h.usage.output)} tokens · Modelo: ${h.formatModel ?? h.transcribeModel}`
        : '';

      const actions = [];
      if (h.audio) {
        const btn = el('button', { className: 'btn small', textContent: 'Ouvir' });
        btn.onclick = () => playAudio(h, player, btn);
        actions.push(btn);
      }
      if (h.audio && failed) {
        const retry = el('button', { className: 'btn small', textContent: 'Tentar de novo' });
        retry.onclick = async () => {
          retry.disabled = true;
          retry.textContent = 'Transcrevendo…';
          const r = await api.retryHistoryEntry(h.id);
          if (r.ok) toast('Pronto: texto copiado para a área de transferência');
          else toast(r.error);
          loadHistory();
        };
        actions.push(retry);
      }
      if (h.raw && h.raw !== h.text) {
        actions.push(el('button', { className: 'btn small', textContent: 'Ver bruto', onclick: () => raw.classList.toggle('hidden') }));
      }
      if (h.text) {
        actions.push(
          el('button', {
            className: 'btn small',
            textContent: 'Copiar',
            onclick: async () => {
              await api.copy(h.text);
              toast('Copiado');
            },
          }),
        );
      }
      actions.push(
        el('button', {
          className: 'btn small danger',
          textContent: 'Apagar',
          title: 'Apagar este ditado e o áudio',
          onclick: async () => {
            await api.deleteHistoryEntry(h.id);
            loadHistory();
          },
        }),
      );

      return el(
        'div',
        { className: `entry${failed ? ' failed' : ''}` },
        el('div', { className: 'meta' }, el('span', { textContent: `${when}${secs}${tokens}`, title: tokensTitle }), el('span', { className: 'actions' }, ...actions)),
        failed
          ? el('div', { className: 'error', textContent: `Não foi transcrito: ${h.error}` })
          : el('div', { className: 'text', textContent: h.text }),
        raw,
        player,
      );
    }),
  );
}

$('save-audio').addEventListener('change', (e) => save({ saveAudio: e.target.checked }));
$('save-history').addEventListener('change', async (e) => {
  if (!e.target.checked && history.length && confirm('Também apagar os ditados já guardados?')) {
    await api.clearHistory();
    loadHistory();
  }
  save({ saveHistory: e.target.checked });
});
$('retention').addEventListener('change', async (e) => {
  await save({ historyRetentionDays: Number(e.target.value) });
  loadHistory();
});

$('history-search').addEventListener('input', renderHistory);
$('history-clear').addEventListener('click', async () => {
  if (!history.length || !confirm('Apagar todo o histórico de ditados? Isso não pode ser desfeito.')) return;
  await api.clearHistory();
  loadHistory();
});
api.onHistoryChanged(() => {
  if ($('page-historico').classList.contains('active')) loadHistory();
});

// ---------- inicialização ----------

function render() {
  renderHotkey();
  const lang = $('language');
  if (!lang.options.length) {
    lang.replaceChildren(...state.languages.map(([value, label]) => el('option', { value, textContent: label })));
  }
  lang.value = state.settings.language;
  $('mic-warm').value = state.settings.micWarm;
  renderProvider();
  renderKey();
  $('format').checked = state.settings.format;
  $('save-audio').checked = state.settings.saveAudio;
  $('save-history').checked = state.settings.saveHistory;
  $('history-options').classList.toggle('hidden', !state.settings.saveHistory);
  $('retention').value = String(state.settings.historyRetentionDays);
  renderModelList('transcribe-models', 'transcribeModels', available.transcribe, { required: true });
  renderModelList('format-models', 'formatModels', available.format, { required: false });
  renderModelList('gemini-models', 'geminiModels', available.gemini, { required: true });
  renderPrompt();
  renderDictionary();
  $('prompt-card').classList.toggle('hidden', !state.settings.format);
  $('format-models').classList.toggle('hidden', !state.settings.format || state.settings.provider !== 'groq');
}

(async () => {
  state = await api.getSettings();
  render();
  loadMicrophones();
  if (state.settings.apiKeySet) loadModels();
  else showPage('ia');
})();
