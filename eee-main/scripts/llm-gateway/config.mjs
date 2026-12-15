// Settings for the gateway helper scripts: process env first, then eee-main/.env.local.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fileEnv = {};
const envFile = join(here, '..', '..', '.env.local');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) fileEnv[m[1]] = m[2];
  }
}
export const env = (k, d = '') => process.env[k] || fileEnv[k] || d;
export const UPLOAD_DIR = env('ERP_UPLOAD_DIR', 'C:\\ERP-Uploads');
export const AGENT_DIR = env('ERP_AGENT_DIR', 'C:\\ERP-Agent');
export const OLLAMA = env('OLLAMA_URL', 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const MRP_FILE = env('MRP_FILE', '');
