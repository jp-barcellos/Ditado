// Ícone pequeno (bandeja e janelas): a versão simples em 16, 24 e 32 px, uma por escala de tela.
// Um .ico carregado pelo Electron usaria só a imagem de 256 px reduzida, que fica borrada.
const path = require('node:path');
const { nativeImage } = require('electron');

const ASSETS = path.join(__dirname, '..', 'assets');

function smallIcon() {
  const image = nativeImage.createEmpty();
  for (const [size, scaleFactor] of [[16, 1], [24, 1.5], [32, 2]]) {
    const rep = nativeImage.createFromPath(path.join(ASSETS, `tray-${size}.png`));
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer: rep.toPNG() });
  }
  return image;
}

module.exports = { smallIcon };
