// Draws the app icon and the installer's side picture, and saves them in build/. Run with: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFS = `<defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3949c4"/><stop offset="1" stop-color="#111735"/></linearGradient>
    <linearGradient id="bolt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd24d"/><stop offset="1" stop-color="#ffab00"/></linearGradient>
  </defs>`;
const BILL = `<path d="M66 46h88l36 36v128a8 8 0 0 1-8 8H66a8 8 0 0 1-8-8V54a8 8 0 0 1 8-8z" fill="#f4f6ff"/>
  <path d="M154 46l36 36h-30a6 6 0 0 1-6-6z" fill="#bcc5f2"/>
  <g fill="#c3cbf3"><rect x="78" y="72" width="54" height="9" rx="4.5"/><rect x="78" y="92" width="34" height="9" rx="4.5"/></g>
  <path d="M146 92L88 166h34l-14 66 66-84h-36l18-56z" fill="url(#bolt)" stroke="#111735" stroke-width="9" stroke-linejoin="round" paint-order="stroke"/>`;

// Small sizes leave out the invoice lines, which would only blur.
const icon = (size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="${size}" height="${size}">
  ${DEFS}
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  ${size >= 40 ? BILL : '<path d="M150 30L62 142h50l-20 86 102-122h-54l22-76z" fill="url(#bolt)"/>'}
</svg>`;

const SIDE = { width: 164, height: 314 };
const side = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 164 314" width="164" height="314" font-family="Segoe UI, sans-serif">
  ${DEFS}
  <rect width="164" height="314" fill="url(#bg)"/>
  <path d="M150 30L62 142h50l-20 86 102-122h-54l22-76z" fill="#ffffff" opacity=".06" transform="translate(-6 96) scale(1.02)"/>
  <g transform="translate(2 10) scale(.36)">${BILL}</g>
  <text x="20" y="128" font-size="17" font-weight="600" fill="#ffffff">Static Power</text>
  <text x="20" y="149" font-size="17" font-weight="600" fill="#ffffff">System</text>
  <text x="20" y="170" font-size="12.5" fill="#c9d0f7">Billing Software</text>
  <rect x="20" y="183" width="30" height="3" rx="1.5" fill="#ffb81c"/>
  <text x="20" y="276" font-size="10.5" fill="#aab3e6">Invoices, accounts,</text>
  <text x="20" y="291" font-size="10.5" fill="#aab3e6">stock and GST</text>
</svg>`;

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

/** Draws an SVG and gives back a PNG file, or the plain pixels (red, green, blue, alpha). */
async function draw(svg, width, height, pixels = false) {
  const win = new BrowserWindow({ show: false, width: 600, height: 600, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const data = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('could not draw'));
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = ${width};
      c.height = ${height};
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, ${width}, ${height});
      if (!${pixels}) return resolve(c.toDataURL('image/png').split(',')[1]);
      let text = '';
      for (const byte of g.getImageData(0, 0, ${width}, ${height}).data) text += String.fromCharCode(byte);
      resolve(btoa(text));
    };
    img.src = 'data:image/svg+xml;base64,' + btoa(${JSON.stringify(svg)});
  })`);
  win.destroy();
  return Buffer.from(data, 'base64');
}

/** An ICO file is a short index followed by the PNG pictures. */
function makeIco(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let offset = head.length;
  pictures.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, at);
    head.writeUInt8(size >= 256 ? 0 : size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pictures.map((p) => p.png)]);
}

/** The installer only accepts plain 24-bit BMP pictures, which are stored from the bottom row up. */
function makeBmp(rgba, width, height) {
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height);
  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = 54 + (height - 1 - y) * row + x * 3;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
    }
  }
  return out;
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    const out = path.join(__dirname, '..', 'build');
    fs.mkdirSync(out, { recursive: true });
    const pictures = [];
    for (const size of SIZES) pictures.push({ size, png: await draw(icon(size), size, size) });
    fs.writeFileSync(path.join(out, 'icon.ico'), makeIco(pictures));
    fs.writeFileSync(path.join(out, 'icon.png'), await draw(icon(512), 512, 512));
    const bmp = makeBmp(await draw(side, SIDE.width, SIDE.height, true), SIDE.width, SIDE.height);
    for (const name of ['installerSidebar.bmp', 'uninstallerSidebar.bmp']) fs.writeFileSync(path.join(out, name), bmp);
    console.log('Saved the icon and installer pictures in build/');
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
