import { randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const OPAQUE_RENDERER_CREDENTIAL_FILE = '.opaque-renderer-credential';
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function opaqueRendererCredentialPath(dataRoot: string) {
  return join(dataRoot, OPAQUE_RENDERER_CREDENTIAL_FILE);
}

/**
 * Creates one data-root-scoped credential without replacing a concurrently
 * created winner. The value is intentionally returned only to host supervisors;
 * it is never persisted in discovery or renderer-origin metadata.
 */
export async function ensureOpaqueRendererCredential(dataRoot: string): Promise<string> {
  await mkdir(dataRoot, { recursive: true });
  const path = opaqueRendererCredentialPath(dataRoot);
  const candidate = randomBytes(32).toString('base64url');
  try {
    await writeFile(path, `${candidate}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const credential = await readCredentialFile(path, { required: true, repairPermissions: true });
  if (!credential) throw new Error('Opaque-renderer credential was not persisted.');
  return credential;
}

export async function readOpaqueRendererCredential(
  dataRoot: string,
  options: { required?: boolean } = {},
): Promise<string | null> {
  return readCredentialFile(opaqueRendererCredentialPath(dataRoot), options);
}

async function readCredentialFile(
  path: string,
  options: { required?: boolean; repairPermissions?: boolean } = {},
): Promise<string | null> {
  try {
    const pathDetails = await lstat(path);
    if (pathDetails.isSymbolicLink() || !pathDetails.isFile()) {
      throw new Error('Opaque-renderer credential path must be a regular file, not a symlink.');
    }
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const details = await handle.stat();
      if (!details.isFile()) throw new Error('Opaque-renderer credential path is not a regular file.');
      if (typeof process.getuid === 'function' && details.uid !== process.getuid()) {
        throw new Error('Opaque-renderer credential file is not owned by the current user.');
      }
      if ((details.mode & 0o777) !== 0o600) {
        if (!options.repairPermissions) throw new Error('Opaque-renderer credential file permissions must be 0600.');
        await handle.chmod(0o600);
        const repaired = await handle.stat();
        if ((repaired.mode & 0o777) !== 0o600) throw new Error('Opaque-renderer credential permissions could not be restricted to 0600.');
      }
      const value = (await handle.readFile('utf8')).trim();
      if (!CREDENTIAL_PATTERN.test(value)) throw new Error('Invalid opaque-renderer credential file.');
      return value;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !options.required) return null;
    throw error;
  }
}

export async function authorizeOpaqueRendererRequest(dataRoot: string, authorization?: string) {
  const expected = await readOpaqueRendererCredential(dataRoot);
  if (!expected || typeof authorization !== 'string') return false;
  const prefix = 'Bearer ';
  if (!authorization.startsWith(prefix)) return false;
  const actual = authorization.slice(prefix.length);
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}
