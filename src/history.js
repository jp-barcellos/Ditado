// Histórico de ditados: %APPDATA%\ditado\historico.jsonl (uma linha JSON por ditado)
// e o áudio de cada um em %APPDATA%\ditado\audio\<id>.webm.
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const MAX_ENTRIES = 1000;
const AUDIO_NAME = /^[\w-]+\.webm$/; // nome seguro: impede ler arquivos fora da pasta de áudio

const dir = () => app.getPath('userData');
const historyFile = () => path.join(dir(), 'historico.jsonl');
const audioDir = () => path.join(dir(), 'audio');

function newId() {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`;
}

// Entradas antigas não tinham id; usa a data como identificador.
const idOf = (entry) => entry.id ?? entry.at;

function readAll() {
  if (!fs.existsSync(historyFile())) return [];
  return fs
    .readFileSync(historyFile(), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function writeAll(entries) {
  const tmp = historyFile() + '.tmp';
  fs.writeFileSync(tmp, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''));
  fs.renameSync(tmp, historyFile());
}

// Mais recentes primeiro.
function list() {
  return readAll().reverse().slice(0, MAX_ENTRIES).map((e) => ({ ...e, id: idOf(e) }));
}

function saveAudio(id, buffer) {
  fs.mkdirSync(audioDir(), { recursive: true });
  const name = `${id}.webm`;
  fs.writeFileSync(path.join(audioDir(), name), buffer);
  return name;
}

function readAudio(name) {
  if (!AUDIO_NAME.test(name ?? '')) return null;
  const file = path.join(audioDir(), name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

function add(entry) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.appendFileSync(historyFile(), JSON.stringify(entry) + '\n');
}

function update(id, changes) {
  const entries = readAll();
  const entry = entries.find((e) => idOf(e) === id);
  if (!entry) return null;
  Object.assign(entry, changes);
  writeAll(entries);
  return { ...entry, id: idOf(entry) };
}

function remove(id) {
  const entries = readAll();
  const entry = entries.find((e) => idOf(e) === id);
  if (!entry) return;
  writeAll(entries.filter((e) => e !== entry));
  if (entry.audio && AUDIO_NAME.test(entry.audio)) fs.rmSync(path.join(audioDir(), entry.audio), { force: true });
}

function clear() {
  fs.rmSync(historyFile(), { force: true });
  fs.rmSync(audioDir(), { recursive: true, force: true });
}

// Apaga ditados (e áudios) com mais de `days` dias, e áudios que ficaram sem ditado.
function prune(days) {
  if (days > 0) {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const entries = readAll();
    const keep = entries.filter((e) => Date.parse(e.at) >= cutoff);
    if (keep.length !== entries.length) writeAll(keep);
  }
  if (!fs.existsSync(audioDir())) return;
  const referenced = new Set(readAll().map((e) => e.audio).filter(Boolean));
  const recent = Date.now() - 10 * 60 * 1000; // áudio de um ditado ainda em transcrição
  for (const name of fs.readdirSync(audioDir())) {
    const file = path.join(audioDir(), name);
    if (AUDIO_NAME.test(name) && !referenced.has(name) && fs.statSync(file).mtimeMs < recent) fs.rmSync(file, { force: true });
  }
}

function find(id) {
  const entry = readAll().find((e) => idOf(e) === id);
  return entry ? { ...entry, id: idOf(entry) } : null;
}

module.exports = { newId, list, add, update, remove, clear, prune, find, saveAudio, readAudio };
