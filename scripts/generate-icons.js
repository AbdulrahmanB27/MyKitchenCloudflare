import { createCanvas, loadImage } from 'canvas';
import fs from 'fs';
import path from 'path';

// Clean SVG string of the chef hat from logo.svg
const getChefHatSvg = (size, stroke = '#86B371', fill = '#243424') => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z" />
  <line x1="6" x2="18" y1="17" y2="17" />
</svg>
`;

async function drawIcon(size, options = {}) {
  const { isForeground = false, isRound = false } = options;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');

  if (!isForeground) {
    // Rich dark theme background matching the app's dark kitchen theme (#192019)
    ctx.fillStyle = '#192019';
    if (isRound) {
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(0, 0, size, size);
    }
  }

  // Safe zone for adaptive icon foreground is the inner 66% (scale 0.54)
  // For standard legacy icons, scale 0.60
  const iconScale = isForeground ? 0.54 : 0.60;
  const hatSize = Math.max(16, Math.round(size * iconScale));
  const hatOffset = Math.round((size - hatSize) / 2);

  const svgData = getChefHatSvg(hatSize, '#86B371', '#243424');
  const hatImg = await loadImage('data:image/svg+xml;base64,' + Buffer.from(svgData).toString('base64'));

  ctx.drawImage(hatImg, hatOffset, hatOffset, hatSize, hatSize);

  return canvas.toBuffer('image/png');
}

async function drawSplash(width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Solid dark kitchen background
  ctx.fillStyle = '#192019';
  ctx.fillRect(0, 0, width, height);

  // Logo centered at ~25% of shortest dimension
  const iconSize = Math.max(64, Math.round(Math.min(width, height) * 0.28));
  const iconX = Math.round((width - iconSize) / 2);
  const iconY = Math.round((height - iconSize) / 2);

  const svgData = getChefHatSvg(iconSize, '#86B371', '#243424');
  const hatImg = await loadImage('data:image/svg+xml;base64,' + Buffer.from(svgData).toString('base64'));

  ctx.drawImage(hatImg, iconX, iconY, iconSize, iconSize);

  return canvas.toBuffer('image/png');
}

async function main() {
  const androidResDir = path.join(process.cwd(), 'android', 'app', 'src', 'main', 'res');
  const publicDir = path.join(process.cwd(), 'public');

  const mipmaps = [
    { dir: 'mipmap-mdpi', size: 48, fgSize: 108 },
    { dir: 'mipmap-hdpi', size: 72, fgSize: 162 },
    { dir: 'mipmap-xhdpi', size: 96, fgSize: 216 },
    { dir: 'mipmap-xxhdpi', size: 144, fgSize: 324 },
    { dir: 'mipmap-xxxhdpi', size: 192, fgSize: 432 },
  ];

  console.log('Generating Android Mipmap Icons...');

  for (const { dir, size, fgSize } of mipmaps) {
    const targetDir = path.join(androidResDir, dir);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    // Standard ic_launcher
    fs.writeFileSync(path.join(targetDir, 'ic_launcher.png'), await drawIcon(size));
    // Round ic_launcher
    fs.writeFileSync(path.join(targetDir, 'ic_launcher_round.png'), await drawIcon(size, { isRound: true }));
    // Foreground ic_launcher (transparent background for adaptive icon)
    fs.writeFileSync(path.join(targetDir, 'ic_launcher_foreground.png'), await drawIcon(fgSize, { isForeground: true }));

    console.log(`Saved ${dir} (launcher: ${size}x${size}, fg: ${fgSize}x${fgSize})`);
  }

  console.log('Generating Splash Screens...');
  const splashes = [
    { path: path.join(androidResDir, 'drawable', 'splash.png'), w: 480, h: 800 },
    { path: path.join(androidResDir, 'drawable-port-mdpi', 'splash.png'), w: 320, h: 480 },
    { path: path.join(androidResDir, 'drawable-port-hdpi', 'splash.png'), w: 480, h: 800 },
    { path: path.join(androidResDir, 'drawable-port-xhdpi', 'splash.png'), w: 720, h: 1280 },
    { path: path.join(androidResDir, 'drawable-port-xxhdpi', 'splash.png'), w: 960, h: 1600 },
    { path: path.join(androidResDir, 'drawable-port-xxxhdpi', 'splash.png'), w: 1280, h: 1920 },
    { path: path.join(androidResDir, 'drawable-land-mdpi', 'splash.png'), w: 480, h: 320 },
    { path: path.join(androidResDir, 'drawable-land-hdpi', 'splash.png'), w: 800, h: 480 },
    { path: path.join(androidResDir, 'drawable-land-xhdpi', 'splash.png'), w: 1280, h: 720 },
    { path: path.join(androidResDir, 'drawable-land-xxhdpi', 'splash.png'), w: 1600, h: 960 },
    { path: path.join(androidResDir, 'drawable-land-xxxhdpi', 'splash.png'), w: 1920, h: 1280 },
  ];

  for (const s of splashes) {
    const parentDir = path.dirname(s.path);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    fs.writeFileSync(s.path, await drawSplash(s.w, s.h));
  }

  console.log('Generating Web PWA and App Icons...');

  // logo.png has transparent background for crisp web and masking use
  fs.writeFileSync(path.join(publicDir, 'logo.png'), await drawIcon(512, { isForeground: true }));
  fs.writeFileSync(path.join(publicDir, 'pwa-192.png'), await drawIcon(192));
  fs.writeFileSync(path.join(publicDir, 'pwa-512.png'), await drawIcon(512));
  fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), await drawIcon(180));

  console.log('All icons and splash screens generated successfully!');
}

main().catch(err => {
  console.error('Failed to generate assets:', err);
  process.exit(1);
});
