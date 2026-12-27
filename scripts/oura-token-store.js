// Encrypted Oura token store for GitHub Actions.
//
// GitHub's Oura sign-in (its own Oura app, separate from the Mac's MCP server)
// lives in .github/oura-token.enc, encrypted with AES-256-GCM. The key is the
// OURA_TOKEN_KEY repository secret, so the committed file is unreadable without
// it. Oura refresh tokens are single-use: every refresh rewrites this file and
// the workflow commits it, so the next run starts from the newest token.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TOKEN_FILE = process.env.OURA_TOKEN_FILE || join(ROOT, '.github', 'oura-token.enc');

function keyFrom(b64) {
  const key = Buffer.from(b64 || '', 'base64');
  if (key.length !== 32) throw new Error('OURA_TOKEN_KEY must be 32 random bytes, base64-encoded (run npm run oura-authorize).');
  return key;
}

export const newKey = () => randomBytes(32).toString('base64');

export function saveEncrypted(tokens, keyB64, file = TOKEN_FILE) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(keyB64), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  const body = JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, body + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

export function loadEncrypted(keyB64, file = TOKEN_FILE) {
  if (!existsSync(file)) throw new Error(`No GitHub Oura sign-in at ${file}. Run npm run oura-authorize.`);
  const { iv, tag, data } = JSON.parse(readFileSync(file, 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(keyB64), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}
