#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const command = args[0] || 'help';

if (command === 'scaffold') {
  const nodeRoot = resolve(required('--node-root'));
  const nodeId = required('--node-id');
  const manifestPath = resolve(required('--release-manifest'));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.status !== 'promoted') throw new Error('Only a promoted Overcard release can scaffold a node.');
  const packagePath = resolve(dirname(manifestPath), manifest.artifact);
  await verifyArtifact(manifest, packagePath);
  const packageJsonPath = resolve(nodeRoot, 'package.json');
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  packageJson.dependencies = { ...(packageJson.dependencies || {}), '@hapa/overcard': manifest.version };
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');
  await mkdir(resolve(nodeRoot, 'src', 'overcard'), { recursive: true });
  await writeFile(resolve(nodeRoot, 'src', 'overcard', 'canonicalAdapter.ts'), adapterTemplate(nodeId), { encoding: 'utf8', flag: 'wx' });
  await writeJson(resolve(nodeRoot, 'overcard-release.lock.json'), { schema: 'hapa.overcard-consumer-lock.v1', package: manifest.package, version: manifest.version, sha256: manifest.sha256, integrity: manifest.integrity, packaging: { specifier: manifest.version, sourceLinksAllowed: false } });
  await writeJson(resolve(nodeRoot, 'overcard-adapter.json'), { schema: 'hapa.overcard-node-adapter.v1', nodeId, protocol: 'hapa.overcard.v1', package: { name: manifest.package, version: manifest.version }, capabilities: { installed: true, running: false, trusted: false, compatible: true, authorized: false }, sourceOwner: 'hapa-overcard' });
  process.stdout.write(`${JSON.stringify({ ok: true, nodeRoot, nodeId, version: manifest.version, files: ['package.json', 'overcard-release.lock.json', 'overcard-adapter.json', 'src/overcard/canonicalAdapter.ts'] }, null, 2)}\n`);
} else if (command === 'verify-release') {
  const manifestPath = resolve(required('--release-manifest'));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await verifyArtifact(manifest, resolve(dirname(manifestPath), manifest.artifact));
  process.stdout.write(`${JSON.stringify({ ok: true, package: manifest.package, version: manifest.version, status: manifest.status, sha256: manifest.sha256 }, null, 2)}\n`);
} else {
  process.stdout.write('Usage:\n  hapa-overcard scaffold --node-root PATH --node-id ID --release-manifest PATH\n  hapa-overcard verify-release --release-manifest PATH\n');
}

function required(name) { const index = args.indexOf(name); if (index < 0 || !args[index + 1]) throw new Error(`${name} is required.`); return args[index + 1]; }
async function verifyArtifact(manifest, artifactPath) { const bytes = await readFile(artifactPath); const sha = createHash('sha256').update(bytes).digest('hex'); if (sha !== manifest.sha256) throw new Error(`${basename(artifactPath)} checksum mismatch.`); }
async function writeJson(path, value) { await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); }
function adapterTemplate(nodeId) { return `import { OvercardSyncAdapter } from '@hapa/overcard/react';\n\nexport const overcardAdapter = new OvercardSyncAdapter({\n  baseUrl: import.meta.env?.VITE_HAPA_OVERCARD_HOST_URL || 'http://127.0.0.1:8794',\n  actor: '${nodeId}',\n});\n` }
