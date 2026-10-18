// Dicionário pessoal: termos com grafia própria (nomes de sistemas, pessoas, siglas) e como
// costumam soar. Entra em três lugares:
//   1. na transcrição (Groq/Whisper): como contexto, para puxar a transcrição para esses termos;
//   2. na revisão por IA (Groq e Gemini): a IA troca pelo termo quando o contexto indicar;
//   3. troca forçada (opcional por termo): depois da IA, troca as variações pelo termo sempre.
//
// Cada entrada: { term: 'WhatsApp', hints: ['uatizap'], force: false }

const MAX_ENTRIES = 500;
const MAX_LEN = 100;
const MAX_HINTS = 10;
// O contexto do Whisper aceita só ~224 tokens; deixa folga para a frase de pontuação.
const TRANSCRIBE_HINT_MAX_CHARS = 500;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function isValidEntry(e) {
  return (
    e &&
    typeof e.term === 'string' &&
    clean(e.term).length > 0 &&
    e.term.length <= MAX_LEN &&
    Array.isArray(e.hints) &&
    e.hints.length <= MAX_HINTS &&
    e.hints.every((h) => typeof h === 'string' && h.length <= MAX_LEN) &&
    typeof e.force === 'boolean'
  );
}

function isValidDictionary(v) {
  return Array.isArray(v) && v.length <= MAX_ENTRIES && v.every(isValidEntry);
}

function normalizeEntry({ term, hints = [], force = false }) {
  return { term: clean(term), hints: [...new Set(hints.map(clean).filter(Boolean))].slice(0, MAX_HINTS), force: Boolean(force) };
}

// 1. Contexto para o Whisper: os termos, até caber no limite.
function transcribeHint(dictionary) {
  let text = '';
  for (const { term } of dictionary) {
    const next = text ? `${text}, ${term}` : term;
    if (next.length > TRANSCRIBE_HINT_MAX_CHARS) break;
    text = next;
  }
  return text ? `Termos que podem aparecer: ${text}.` : '';
}

// 2. Bloco para a IA de revisão. Vazio quando não há termos.
function formatContext(dictionary) {
  if (!dictionary.length) return '';
  const lines = dictionary.map(({ term, hints }) => (hints.length ? `- ${term} (pode soar como: ${hints.join(', ')})` : `- ${term}`));
  return [
    'Vocabulário do usuário. Quando o ditado se referir a um destes termos, escreva exatamente com esta grafia.',
    'Use só quando o contexto indicar que é o termo; não troque palavras comuns que tenham outro sentido na frase.',
    ...lines,
  ].join('\n');
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 3. Troca forçada: variações → termo, como palavra inteira, sem diferenciar maiúsculas.
function applyForced(text, dictionary) {
  let out = text;
  for (const { term, hints, force } of dictionary) {
    if (!force) continue;
    for (const hint of [...hints].sort((a, b) => b.length - a.length)) {
      const pattern = escapeRegex(hint).replace(/ /g, '\\s+');
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu'), term);
    }
  }
  return out;
}

// Arquivo de texto para compartilhar a lista (ex.: a lista oficial da empresa).
const FILE_HEADER = [
  '# Dicionário do Ditado',
  '# Uma linha por termo: Termo | como pode soar (separado por vírgula) | sempre',
  '# A terceira parte ("sempre") é opcional: liga a troca forçada.',
  '# Exemplo: WhatsApp | uatizap, zap zap',
];

function toText(dictionary) {
  const lines = dictionary.map(({ term, hints, force }) => [term, hints.join(', '), force ? 'sempre' : ''].filter((p, i) => i === 0 || p).join(' | '));
  return [...FILE_HEADER, ...lines].join('\r\n') + '\r\n';
}

function parseText(text) {
  const entries = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [term, hints = '', flag = ''] = line.split('|').map((p) => p.trim());
    const entry = normalizeEntry({ term, hints: hints ? hints.split(',') : [], force: /^sempre$/i.test(flag) });
    if (entry.term && entry.term.length <= MAX_LEN) entries.push(entry);
  }
  return entries;
}

// Junta listas: um termo que já existe (sem diferenciar maiúsculas) é atualizado, não duplicado.
function merge(current, incoming) {
  const result = current.map((e) => ({ ...e, hints: [...e.hints] }));
  let added = 0;
  let updated = 0;
  for (const entry of incoming) {
    const existing = result.find((e) => e.term.toLowerCase() === entry.term.toLowerCase());
    if (existing) {
      existing.hints = [...new Set([...existing.hints, ...entry.hints])].slice(0, MAX_HINTS);
      existing.force = existing.force || entry.force;
      updated++;
    } else if (result.length < MAX_ENTRIES) {
      result.push(entry);
      added++;
    }
  }
  return { dictionary: result, added, updated };
}

module.exports = { isValidDictionary, normalizeEntry, transcribeHint, formatContext, applyForced, toText, parseText, merge, MAX_ENTRIES };
