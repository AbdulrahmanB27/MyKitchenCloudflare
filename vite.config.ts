import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Not needed offline: files for the server and artwork the app doesn't show
const NOT_OFFLINE = /^(sw\.js|server\.cjs|logo-original\.png|logo-pwa\.png|og-image\.\w+|_.*|.*\.map)$/;

// Writes the offline file (sw.js) with a list of everything that was built
const offlineFile = (): Plugin => ({
  name: 'offline-file',
  apply: 'build',
  writeBundle({ dir }) {
    const files = readdirSync(dir!, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => relative(dir!, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter(file => !NOT_OFFLINE.test(file))
      .sort();
    const version = createHash('sha256');
    for (const file of files) version.update(file).update(readFileSync(join(dir!, file)));
    // The server answers /index.html with a redirect, which can't be used as a page
    const addresses = files.map(file => file === 'index.html' ? '/' : `/${file}`);
    writeFileSync(join(dir!, 'sw.js'), readFileSync('pwa/sw.js', 'utf8')
      .replace("'__VERSION__'", JSON.stringify(version.digest('hex').slice(0, 12)))
      .replace('__FILES__', JSON.stringify(addresses, null, 2)));
  }
});

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), offlineFile()],
  optimizeDeps: {
    include: ['framer-motion', 'react', 'react-dom'],
  },
  // "npm run dev" runs the app and its server together (see server.ts).
  // With "npm run vite" for the app alone, run "npx wrangler dev" beside it for the server.
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:8787'
    }
  }
});
