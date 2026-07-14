import { cp, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
await mkdir(new URL('dist/styles/', root), { recursive: true });
await mkdir(new URL('dist/schemas/', root), { recursive: true });
await cp(new URL('src/styles/overcard.css', root), new URL('dist/styles/overcard.css', root));
await cp(new URL('schemas/', root), new URL('dist/schemas/', root), { recursive: true });
