// Gera os ícones a partir de build/icon.svg (detalhado) e build/icon-small.svg (simples).
// Uso: npm run icons
//
// - build/icon.ico: um arquivo com todos os tamanhos (exe, instalador, atalhos). De 16 a 32 px usa a versão
//   simples (legível na bandeja e na barra de tarefas); de 48 px para cima, a detalhada.
// - build/icon.png (512 px) e assets/icon.png (256 px): versão detalhada, para o instalador e as telas.
// - assets/tray-16/24/32.png: versão simples para a bandeja e o ícone das janelas.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const root = path.join(__dirname, '..');
const big = fs.readFileSync(path.join(root, 'build', 'icon.svg'), 'utf8');
const small = fs.readFileSync(path.join(root, 'build', 'icon-small.svg'), 'utf8');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// Formato .ico com imagens PNG dentro: cabeçalho, uma entrada por tamanho, depois os PNGs.
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // tipo: ícone
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); // 0 significa 256
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // planos
    e.writeUInt16LE(32, 6); // bits por pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<html><body></body></html>');
  // Desenha o SVG num canvas dentro da página e devolve o PNG.
  const render = async (svg, size) => {
    const dataUrl = await win.webContents.executeJavaScript(`
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = c.height = ${size};
          const ctx = c.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, ${size}, ${size});
          resolve(c.toDataURL('image/png'));
        };
        img.onerror = () => reject(new Error('SVG inválido'));
        img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
      })`);
    return Buffer.from(dataUrl.split(',')[1], 'base64');
  };

  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await render(size <= 32 ? small : big, size) });
  const ico = buildIco(images);
  const outputs = {
    'build/icon.ico': ico,
    'build/icon.png': await render(big, 512),
    'assets/icon.png': await render(big, 256),
    // Bandeja e janelas: versão simples, um arquivo por escala de tela (100%, 150%, 200%).
    'assets/tray-16.png': await render(small, 16),
    'assets/tray-24.png': await render(small, 24),
    'assets/tray-32.png': await render(small, 32),
  };
  for (const [rel, data] of Object.entries(outputs)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    console.log(`${rel} (${Math.round(data.length / 1024)} KB)`);
  }
  fs.rmSync(path.join(root, 'assets', 'tray.png'), { force: true }); // nome antigo
  app.quit();
});
