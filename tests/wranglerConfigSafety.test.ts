import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const WRANGLER_TOML_PATH = path.resolve(process.cwd(), 'owner-control/worker/wrangler.toml');

function stripTomlComments(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

function extractVarsSectionKeys(activeToml: string): Record<string, string> {
  const lines = activeToml.split('\n');
  let inVars = false;
  const vars: Record<string, string> = {};

  for (const line of lines) {
    if (line.startsWith('[')) {
      inVars = line === '[vars]';
      continue;
    }
    if (!inVars) continue;
    const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.+)$/);
    if (match) {
      vars[match[1]] = match[2];
    }
  }
  return vars;
}

test('wrangler.toml preserves production Cloudflare dashboard vars/secrets and core bindings', () => {
  const raw = fs.readFileSync(WRANGLER_TOML_PATH, 'utf8');
  const active = stripTomlComments(raw);

  // Top-level worker metadata & keep_vars protection
  assert.match(active, /^name\s*=\s*"id-studio-owner-control"/m);
  assert.match(active, /^main\s*=\s*"src\/worker\.ts"/m);
  assert.match(active, /^keep_vars\s*=\s*true$/m);

  // Dashboard assets binding preserved
  assert.match(active, /\[assets\]/);
  assert.match(active, /^directory\s*=\s*"\.\.\/dashboard\/dist"/m);
  assert.match(active, /^binding\s*=\s*"ASSETS"/m);
  assert.match(active, /^not_found_handling\s*=\s*"single-page-application"/m);

  // Durable Object binding & migration preserved
  assert.match(active, /\[\[durable_objects\.bindings\]\]/);
  assert.match(active, /^name\s*=\s*"OWNER_CONTROL_DO"/m);
  assert.match(active, /^class_name\s*=\s*"OwnerControlDurableObject"/m);
  assert.match(active, /\[\[migrations\]\]/);
  assert.match(active, /^tag\s*=\s*"v1"/m);
  assert.match(active, /^new_sqlite_classes\s*=\s*\["OwnerControlDurableObject"\]/m);

  // Conflicting placeholders, empty overrides, and secrets MUST NOT appear in [vars]
  assert.equal(active.includes('REPLACE_WITH_'), false);
  const vars = extractVarsSectionKeys(active);

  const forbiddenVarsKeys = [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_ANDROID_CLIENT_ID',
    'GOOGLE_DESKTOP_CLIENT_ID',
    'GOOGLE_DESKTOP_CLIENT_SECRET',
    'GOOGLE_CLIENT_IDS',
    'OWNER_GOOGLE_SUB',
    'OWNER_GOOGLE_EMAIL',
    'ALLOWED_DASHBOARD_ORIGINS',
    'SESSION_SECRET',
    'LEASE_SIGNING_PRIVATE_JWK',
    'LEASE_SIGNING_SECRET',
  ];

  for (const key of forbiddenVarsKeys) {
    assert.equal(
      key in vars,
      false,
      `[vars] must NOT declare ${key}, otherwise Cloudflare deployments overwrite or conflict with dashboard/secret config.`
    );
  }

  // Non-conflicting timing defaults remain intact
  assert.equal(vars.APP_ENV, '"production"');
  assert.equal(vars.SESSION_TTL_SECONDS, '"43200"');
  assert.equal(vars.FRESH_AUTH_MAX_AGE_SECONDS, '"300"');
  assert.equal(vars.LEASE_TTL_SECONDS, '"86400"');
  assert.equal(vars.OFFLINE_GRACE_MAX_SECONDS, '"259200"');
  assert.equal(vars.CHALLENGE_TTL_SECONDS, '"120"');
});
