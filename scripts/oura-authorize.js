// One-time sign-in for GitHub's Oura sync. Run on your Mac: npm run oura-authorize
//
// Uses a SEPARATE Oura app (not the one your Claude/MCP connector uses), because
// Oura refresh tokens are single-use and two copies would knock each other out.
// It opens Oura's consent page, catches the redirect on localhost:3001, saves the
// token pair encrypted in .github/oura-token.enc, then walks you through adding
// three repository secrets by copying each value to the clipboard (never printed).
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { existsSync } from 'node:fs';
import { saveEncrypted, newKey, TOKEN_FILE } from './oura-token-store.js';

const PORT = 3001;
const REDIRECT_URI = `http://localhost:${PORT}/callback`;
// Only what scripts/fetch-oura.js reads: sleep/readiness/activity (daily), stress &
// resilience (stress), SpO2 (spo2), cardiovascular age & VO2 max (heart_health), tags (tag).
const SCOPES = ['daily', 'stress', 'spo2', 'heart_health', 'tag'];
const SECRETS_URL = 'https://github.com/alejandrovg/chubby.run/settings/secrets/actions';

const rl = createInterface({ input: stdin, output: stdout });
const ask = async (q) => (await rl.question(q)).trim();

console.log(`
GitHub Oura sign-in
-------------------
1. Open https://cloud.ouraring.com/oauth/applications and create a NEW app
   (e.g. "chubby.run GitHub sync"). Redirect URI: ${REDIRECT_URI}
2. Paste its Client ID and Client Secret below.
`);
const clientId = process.env.OURA_CLIENT_ID || await ask('Client ID: ');
const clientSecret = process.env.OURA_CLIENT_SECRET || await ask('Client Secret: ');
if (!clientId || !clientSecret) { console.error('Client ID and secret are required.'); process.exit(1); }

const state = randomBytes(16).toString('hex');
const authUrl = new URL('https://cloud.ouraring.com/oauth/authorize');
authUrl.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT_URI, scope: SCOPES.join(' '), state }).toString();

const code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url, REDIRECT_URI);
    if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
    const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html' })
      .end(ok ? '<h2>Oura connected. You can close this tab.</h2>' : '<h2>Sign-in failed. Check the terminal.</h2>');
    server.close();
    ok ? resolve(url.searchParams.get('code')) : reject(new Error(url.searchParams.get('error') || 'state mismatch'));
  });
  server.listen(PORT, () => {
    console.log('\nOpening Oura in your browser… approve the access, then come back here.');
    spawnSync('open', [authUrl.toString()]);
  });
});

const res = await fetch('https://api.ouraring.com/oauth/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: clientId, client_secret: clientSecret }),
});
if (!res.ok) { console.error(`Token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`); process.exit(1); }
const t = await res.json();
const tokens = { access_token: t.access_token, refresh_token: t.refresh_token, token_type: t.token_type, expires_at: Date.now() + t.expires_in * 1000 };

// Check the new token can read every collection fetch-oura.js uses (status codes only, no data shown).
const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
const probes = ['daily_readiness', 'sleep', 'daily_stress', 'daily_spo2', 'vO2_max', 'enhanced_tag', 'rest_mode_period'];
console.log('\nChecking access:');
const refused = [];
for (const name of probes) {
  const r = await fetch(`https://api.ouraring.com/v2/usercollection/${name}?start_date=${since}`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
  console.log(`  ${r.ok ? '✔' : '✖'} ${name}${r.ok ? '' : ` (${r.status})`}`);
  if (!r.ok) refused.push(name);
}
if (refused.includes('daily_readiness')) { console.error('Oura refused the core data. Check the app, then re-run.'); process.exit(1); }
if (refused.length) console.log(`  (${refused.join(', ')} refused: those cards will stay empty. Saving anyway; tell Claude which ones.)`);

const key = process.env.OURA_TOKEN_KEY || newKey(); // reuse the existing secret when re-authorizing
saveEncrypted(tokens, key);
console.log(`\n✔ Signed in. Encrypted token saved to ${TOKEN_FILE}`);

// Add the three repository secrets via the clipboard — values never hit the screen.
const secrets = [['OURA_CLIENT_ID', clientId], ['OURA_CLIENT_SECRET', clientSecret], ['OURA_TOKEN_KEY', key]];
const hasPbcopy = spawnSync('which', ['pbcopy']).status === 0;
console.log(`\nNow add 3 repository secrets at:\n  ${SECRETS_URL}\n(“New repository secret” → Name + Secret → “Add secret”)\n`);
spawnSync('open', [SECRETS_URL]);
for (const [name, value] of secrets) {
  if (process.env.OURA_TOKEN_KEY && name === 'OURA_TOKEN_KEY') { console.log(`• ${name}: unchanged (already set)`); continue; }
  if (hasPbcopy) {
    execFileSync('pbcopy', { input: value });
    await ask(`• ${name}: value copied to the clipboard. Paste it in GitHub as “${name}”, then press Enter… `);
  } else {
    await ask(`• ${name} = ${value}\n  Add it in GitHub, then press Enter… `);
  }
}
if (hasPbcopy) execFileSync('pbcopy', { input: '' }); // don't leave a secret on the clipboard
rl.close();

console.log(`
Done. Last step: commit and push the encrypted token file
  git add .github/oura-token.enc && git commit -m "Add GitHub Oura sign-in" && git push
(or tell Claude it's ready). After that, GitHub refreshes Oura every 2 hours.
${existsSync(TOKEN_FILE) ? '' : '\n(Warning: token file missing — re-run this script.)'}`);
