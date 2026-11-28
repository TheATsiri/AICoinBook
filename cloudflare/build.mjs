import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('./public/', import.meta.url);
const publicFiles = ['index.html', 'app.js'];
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.css')) publicFiles.push(entry.name);
}
await mkdir(output, { recursive: true });
const existing = await readdir(output);
if (existing.some(name => !publicFiles.includes(name) && name !== '_headers')) {
  throw new Error('Unexpected files in cloudflare/public. Use a clean output directory.');
}
await Promise.all(publicFiles.map(name => copyFile(new URL(name, root), new URL(name, output))));
await writeFile(new URL('_headers', output), `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
`);
