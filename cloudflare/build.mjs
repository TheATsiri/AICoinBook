import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('./public/', import.meta.url);
const publicFiles = [
  'index.html', 'app.js', 'legal.html', 'language.js', 'translations-en.js', 'catalog-en.js',
  'demo.html', 'demo-syracuse-front.webp', 'demo-syracuse-back.webp',
  'demo-lysimachus-front.webp', 'demo-lysimachus-back.webp',
  'demo-antiochus-front.webp', 'demo-antiochus-back.webp',
];
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.css')) publicFiles.push(entry.name);
}
await mkdir(output, { recursive: true });
const existing = await readdir(output);
if (existing.some(name => !publicFiles.includes(name) && !['_headers', '_routes.json'].includes(name))) {
  throw new Error('Unexpected files in cloudflare/public. Use a clean output directory.');
}
await Promise.all(publicFiles.map(name => copyFile(new URL(name, root), new URL(name, output))));
await writeFile(new URL('_headers', output), `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
`);
await writeFile(new URL('_routes.json', output), JSON.stringify({
  version: 1, include: ['/api/*', '/media/*'], exclude: [],
}, null, 2) + '\n');
