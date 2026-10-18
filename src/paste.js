// Cola o texto no app em foco: coloca na área de transferência, simula Ctrl+V
// e depois devolve o que o usuário tinha copiado antes.
// No Electron 44+ a API de clipboard é assíncrona e baseada em ClipboardItem.
const { clipboard, ClipboardItem } = require('electron');
const { uIOhook, UiohookKey: K } = require('uiohook-napi');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RAW = (format) => `electron application/osclipboard;format="${format}"`;
// Marca usada por gerenciadores de senha: não guardar no histórico do Win+V nem na nuvem.
const EXCLUDE_FROM_HISTORY = RAW('ExcludeClipboardContentFromMonitorProcessing');
// Formatos internos do OLE: não fazem sentido fora do app que os criou.
const SKIP_ON_RESTORE = new Set([RAW('DataObject'), RAW('Ole Private Data')]);

// Lê todos os formatos já agora: depois de sobrescrever, os dados originais somem.
// Inclui as marcas "não guardar no histórico", para uma senha copiada voltar protegida.
async function snapshotClipboard() {
  try {
    const items = await clipboard.read();
    return await Promise.all(
      items.map(async (item) => {
        const types = item.types.filter((t) => !SKIP_ON_RESTORE.has(t));
        const entries = await Promise.all(types.map(async (type) => [type, await item.getType(type).catch(() => null)]));
        return Object.fromEntries(entries.filter(([, data]) => data != null));
      }),
    );
  } catch {
    return [];
  }
}

async function restoreClipboard(snapshot) {
  const items = snapshot.filter((data) => Object.keys(data).length);
  if (items.length) await clipboard.write(items.map((data) => new ClipboardItem(data)));
  else clipboard.clear();
}

// O texto ditado também vai marcado: não polui o histórico do Win+V nem sobe para a nuvem.
async function writePrivateText(text) {
  await clipboard.write([new ClipboardItem({ 'text/plain': text, [EXCLUDE_FROM_HISTORY]: new Blob([new Uint8Array(4)]) })]);
}

async function pasteText(text) {
  const previous = await snapshotClipboard();
  await writePrivateText(text);
  await sleep(40);
  uIOhook.keyTap(K.V, [K.Ctrl]);
  // O app de destino lê a área de transferência de forma assíncrona; espera antes de restaurar.
  await sleep(400);
  if ((await clipboard.readText()) !== text) return; // o usuário copiou outra coisa nesse meio-tempo
  await restoreClipboard(previous).catch((err) => console.warn('não foi possível restaurar a área de transferência:', err.message));
}

// Só copia (quando não é seguro colar). Neste caso o texto fica disponível para o usuário.
async function copyText(text) {
  await clipboard.writeText(text);
}

module.exports = { pasteText, copyText, snapshotClipboard, restoreClipboard, writePrivateText, EXCLUDE_FROM_HISTORY };
