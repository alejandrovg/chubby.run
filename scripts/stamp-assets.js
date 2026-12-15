// Deploy-time cache busting: rewrites every local css/ and js/ reference in the
// site's root *.html files to carry a content hash (e.g. js/dashboard.js?v=1a2b3c4d).
// .htaccess lets browsers cache CSS/JS for a week, so without this a returning
// visitor keeps running yesterday's script against today's page. Run by the
// refresh workflow right before the FTP deploy; the stamped HTML is never committed.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSET_REF = /(src|href)="((?:css|js)\/[^"?#]+)(?:\?v=[^"]*)?"/g;
const hashes = new Map();
const hashOf = (rel) => {
  if (!hashes.has(rel)) {
    const file = join(ROOT, rel);
    hashes.set(rel, existsSync(file) ? createHash('md5').update(readFileSync(file)).digest('hex').slice(0, 8) : null);
  }
  return hashes.get(rel);
};

for (const name of readdirSync(ROOT).filter((f) => f.endsWith('.html'))) {
  const path = join(ROOT, name);
  const html = readFileSync(path, 'utf8');
  let count = 0;
  const out = html.replace(ASSET_REF, (match, attr, rel) => {
    const v = hashOf(rel);
    if (!v) return match;
    count++;
    return `${attr}="${rel}?v=${v}"`;
  });
  if (out !== html) writeFileSync(path, out);
  console.log(`[stamp] ${name}: ${count} asset reference${count === 1 ? '' : 's'}`);
}
