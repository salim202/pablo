// Builds everything into dist/:
//   pablo.html     hot-seat table, one self-contained file, double-click to play
//   artifact.html  body-only fragment of the hot-seat table (for publishing as a claude.ai artifact)
//   online.html    online client, served by the server at /
//   server.cjs     the whole server in one file: node dist/server.cjs
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

mkdirSync('dist', { recursive: true });

const css = readFileSync('src/ui/styles.css', 'utf8');
const fonts =
  '<link rel="preconnect" href="https://fonts.googleapis.com">' +
  '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Abril+Fatface&family=Figtree:wght@400;600;700&display=swap">';

async function bundleClient(entry) {
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    write: false,
    logLevel: 'warning',
  });
  return out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
}

function fullPage(title, js) {
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n${fonts}\n<style>html,body{margin:0}${css}</style>\n</head>\n<body>\n<div id="root"></div>\n<script>${js}</script>\n</body>\n</html>\n`;
}

const hotseatJs = await bundleClient('src/ui/main.tsx');
writeFileSync('dist/artifact.html', `<title>PABLO</title>\n${fonts}\n<style>${css}</style>\n<div id="root"></div>\n<script>${hotseatJs}</script>\n`);
writeFileSync('dist/pablo.html', fullPage('PABLO', hotseatJs));

// The online client (v2): its own stylesheet. The two fonts are small, so they are embedded: the page then
// looks the same offline, on a phone, and inside the Android app.
const font = (pkg, file) => readFileSync(`node_modules/@fontsource-variable/${pkg}/files/${file}`).toString('base64');
const v2fonts = `@font-face{font-family:'Fraunces';font-style:normal;font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,${font('fraunces', 'fraunces-latin-wght-normal.woff2')}) format('woff2')}
@font-face{font-family:'Figtree';font-style:normal;font-weight:300 900;font-display:swap;src:url(data:font/woff2;base64,${font('figtree', 'figtree-latin-wght-normal.woff2')}) format('woff2')}`;
const v2css = v2fonts + readFileSync('src/ui/v2/v2.css', 'utf8');
const onlineJs = await bundleClient('src/ui/v2/entry.tsx');
const onlineHead = '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="theme-color" content="#08191c">\n<meta name="mobile-web-app-capable" content="yes">\n<link rel="manifest" href="/manifest.webmanifest">\n<link rel="icon" href="/icon-192.png">\n<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-title" content="Pablo">\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">';
/** `pre` goes before the app script (the Android build puts its config there). */
const onlinePage = (pre = '', head = onlineHead) =>
  `<!doctype html>\n<html lang="en">\n<head>\n${head}\n<title>Pablo (Beta)</title>\n<style>${v2css}</style>\n</head>\n<body>\n<div id="root"></div>\n${pre}<script>${onlineJs}</script>\n</body>\n</html>\n`;
writeFileSync('dist/online.html', onlinePage());
// web-app manifest + icons (served by the server next to the page)
copyFileSync('assets/icon-192.png', 'dist/icon-192.png');
copyFileSync('assets/icon-512.png', 'dist/icon-512.png');
copyFileSync('assets/apple-touch-icon.png', 'dist/apple-touch-icon.png');
mkdirSync('dist/art', { recursive: true });
for (const f of readdirSync('assets/art')) copyFileSync(`assets/art/${f}`, `dist/art/${f}`);
writeFileSync(
  'dist/manifest.webmanifest',
  JSON.stringify({
    name: 'Pablo Beta',
    short_name: 'Pablo',
    description: 'The card game of memory and fast hands',
    start_url: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#08191c',
    theme_color: '#08191c',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  }),
);

// The Android app's web folder (www/): the same pages, loaded from the phone. PABLO_SERVER bakes in a default
// server address; players can still change it in the app.
mkdirSync('www', { recursive: true });
const appHead = onlineHead.replace('<link rel="manifest" href="/manifest.webmanifest">\n', '').replace('/icon-192.png', 'icon-192.png');
writeFileSync('www/config.js', `window.PABLO_APP = { server: ${JSON.stringify(process.env.PABLO_SERVER ?? '')} };\n`);
writeFileSync('www/index.html', onlinePage('<script src="config.js"></script>\n', appHead));
copyFileSync('dist/pablo.html', 'www/pablo.html');
copyFileSync('assets/icon-192.png', 'www/icon-192.png');
mkdirSync('www/art', { recursive: true });
for (const f of readdirSync('assets/art')) copyFileSync(`assets/art/${f}`, `www/art/${f}`);

await build({
  entryPoints: ['src/server/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/server.cjs',
  // optional native speed-ups for ws; it falls back to plain JS without them
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});

console.log('built dist/pablo.html, dist/artifact.html, dist/online.html, dist/server.cjs');
