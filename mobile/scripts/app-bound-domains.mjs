// Turns the workflow's `app_bound_domains` input into the WKAppBoundDomains list and switches the
// built app's Capacitor config to app-bound mode. Run after `npx cap sync ios`.
// Usage: node scripts/app-bound-domains.mjs "my-pc.tail1234.ts.net, other.example"
// Prints one domain per line (for PlistBuddy). Prints nothing and changes nothing when the input is empty.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX = 10; // Apple's limit for WKAppBoundDomains
const input = process.argv[2] ?? '';
const domains = [];
for (const part of input.split(',')) {
  const raw = part.trim();
  if (!raw) continue;
  let host;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) {
    console.error(`app_bound_domains: "${raw}" is not a domain name`);
    process.exit(1);
  }
  if (!domains.includes(host)) domains.push(host);
}
if (!domains.length) process.exit(0);

// Capacitor serves the bundled launcher from "localhost"; app-bound mode must allow it too.
const list = ['localhost', ...domains.filter((d) => d !== 'localhost')];
if (list.length > MAX) {
  console.error(`app_bound_domains: at most ${MAX - 1} domains (Apple allows ${MAX}, one is used by the app itself)`);
  process.exit(1);
}

// Both switches or neither: the plist key without this flag (or the reverse) breaks the webview.
const configPath = fileURLToPath(new URL('../ios/App/App/capacitor.config.json', import.meta.url));
const config = JSON.parse(readFileSync(configPath, 'utf8'));
config.ios = { ...config.ios, limitsNavigationsToAppBoundDomains: true };
writeFileSync(configPath, JSON.stringify(config, null, '\t') + '\n');

console.log(list.join('\n'));
