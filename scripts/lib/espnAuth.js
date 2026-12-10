// ESPN league cookies from env vars, or from a gitignored .env at the repo root (ESPN_S2=..., ESPN_SWID={...})
const path = require('path');

try { process.loadEnvFile(path.join(__dirname, '..', '..', '.env')); } catch { /* no .env: env vars only */ }

const ESPN_S2 = process.env.ESPN_S2;
const SWID = process.env.ESPN_SWID;

if (!ESPN_S2 || !SWID) {
  console.error('Set ESPN_S2 and ESPN_SWID env vars (league cookies), or put them in .env at the repo root.');
  process.exit(1);
}

module.exports = { ESPN_S2, SWID };
