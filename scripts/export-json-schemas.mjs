import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { jsonSchemas } from '../src/core/contracts.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'schemas');
await mkdir(output, { recursive: true });

for (const [id, schema] of Object.entries(jsonSchemas)) {
  await writeFile(path.join(output, `${id}.json`), `${JSON.stringify(schema, null, 2)}\n`, 'utf8');
}

process.stdout.write(`Wrote ${Object.keys(jsonSchemas).length} canonical schemas to ${output}\n`);
