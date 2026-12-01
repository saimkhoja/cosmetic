#!/usr/bin/env node
// Reads the list of clients from the control project and gives the workflows a way into each client's database,
// through the Supabase Management API (https://api.supabase.com). Used by .github/workflows/migrate.yml and backup.yml.
//
//   node ops/clients.mjs list [subdomain] [--with-control]
//                                               JSON list of clients to work on (all, the one named, several
//                                               separated by commas, or "all"); with
//                                               --with-control the control project too (kind "control", folder control)
//   node ops/clients.mjs db-url <ref> <file>    writes a connection string for that project to <file>
//                                               (<ref> "control": the control project, CONTROL_PROJECT_REF)
//   node ops/clients.mjs api-check <ref> <table> asks the project's API (as an anonymous visitor) whether it serves <table>
//
// Environment: SUPABASE_ACCESS_TOKEN (a personal access token: supabase.com → Account → Access Tokens)
//              CONTROL_PROJECT_REF   (the control project's ref)
//
// db-url asks Supabase for a temporary database login (it expires by itself; the same thing the Supabase CLI does),
// so no client's database password is stored anywhere. Inside GitHub Actions the password is masked in the logs.
import { writeFileSync } from 'node:fs';
import { api, controlQuery, controlRef, die, inActions, REF } from './lib.mjs';

/** The folder a client's backups go in, and the GitHub secret that may hold its own database address (e.g. CLIENT2_DB_URL). */
function jobFor(t, kind = 'client') {
  const folder = t.backup_name || t.subdomain;
  return { subdomain: t.subdomain, ref: t.project_ref, status: t.status, folder, db_secret: `${folder.toUpperCase().replace(/-/g, '_')}_DB_URL`, kind };
}

/** withControl: the control project itself is one more job (its backups go in control/), for backup.yml and
 *  restore-test.yml; "control" then also names it for the "only" filter. */
async function list(only, withControl = false) {
  const rows = await controlQuery(`select subdomain, project_ref, backup_name, status from public.tenants
            where status in ('active', 'suspended') order by created_at, subdomain`, undefined, true);
  let jobs = rows.map((t) => jobFor(t));
  const noRef = jobs.filter((j) => !j.ref || !REF.test(j.ref));
  for (const j of noRef) console.error(`${inActions ? '::warning::' : ''}${j.subdomain} has no project_ref in the control project, so it is skipped. Fill it in with control/scripts/add_tenant.sql.`);
  jobs = jobs.filter((j) => !noRef.includes(j));
  if (withControl) {
    const clash = jobs.find((j) => j.folder === 'control' || j.subdomain === 'control');
    if (clash) die(`The client ${clash.subdomain} uses the name "control", which is kept for the control project's own backups. Give it another backup_name.`);
    // its ref is the CONTROL_PROJECT_REF secret: GitHub drops a job output that contains a secret (the whole list),
    // so the list says "control" and db-url looks the ref up from the secret
    controlRef();
    jobs.push(jobFor({ subdomain: 'control', project_ref: 'control', status: 'active', backup_name: 'control' }, 'control'));
  }
  // one subdomain, several separated by commas, or "all"
  const wanted = (only || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (wanted.length && !wanted.includes('all')) {
    for (const w of wanted) if (!jobs.some((j) => j.subdomain === w)) die(`No client "${w}" with a project_ref in the control project.`);
    jobs = jobs.filter((j) => wanted.includes(j.subdomain));
  }
  const out = JSON.stringify(jobs);
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `clients=${out}\ncount=${jobs.length}\n`, { flag: 'a' });
  console.log(out);
}

async function dbUrl(ref, file) {
  if (ref === 'control') ref = controlRef();   // the control project (list --with-control)
  if (!REF.test(ref || '')) die(`Not a project ref: ${ref}`);
  if (!file) die('Usage: clients.mjs db-url <ref> <file>');
  const project = await api('GET', `/v1/projects/${ref}`);
  if (project?.status !== 'ACTIVE_HEALTHY') die(`Project ${ref} is ${project?.status ?? 'unknown'}, not ACTIVE_HEALTHY (paused?). Restore it in the Supabase dashboard first.`);
  // the session pooler (port 5432): reachable over IPv4 from GitHub's runners, and pg_dump works through it
  const poolers = await api('GET', `/v1/projects/${ref}/config/database/pooler`);
  const p = Array.isArray(poolers) ? poolers.find((x) => x.database_type === 'PRIMARY') : null;
  if (!p?.db_host) die(`No connection pooler found for ${ref}.`);
  const login = await api('POST', `/v1/projects/${ref}/cli/login-role`, { read_only: false });
  if (!login?.role || !login?.password) die(`Could not get a temporary login for ${ref}.`);
  if (inActions) console.log(`::add-mask::${login.password}`);
  const user = encodeURIComponent(`${login.role}.${ref}`);
  const url = `postgresql://${user}:${encodeURIComponent(login.password)}@${p.db_host}:5432/${encodeURIComponent(p.db_name || 'postgres')}?sslmode=require`;
  if (inActions) console.log(`::add-mask::${url}`);
  writeFileSync(file, url, { mode: 0o600 });
  console.log(`Temporary login ${login.role} for ${ref} via ${p.db_host} (valid ${login.ttl_seconds}s)`);
}

/** Whether the client's API (PostgREST) knows a table: a table it serves answers 200 or "permission denied" to an
 *  anonymous visitor; one missing from its cache answers PGRST205. Reads nothing (no rights) and changes nothing. */
async function apiCheck(ref, table) {
  if (!REF.test(ref || '')) die(`Not a project ref: ${ref}`);
  if (!/^[a-z_]{1,63}$/.test(table || '')) die('Usage: clients.mjs api-check <ref> <table>');
  const keys = await api('GET', `/v1/projects/${ref}/api-keys`);
  const anon = Array.isArray(keys) ? keys.find((k) => k.name === 'anon')?.api_key : null;
  if (!anon) die(`No public (anon) key found for ${ref}.`);
  if (inActions) console.log(`::add-mask::${anon}`);
  const r = await fetch(`https://${ref}.supabase.co/rest/v1/${table}?select=*&limit=0`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } });
  const body = await r.text();
  let code = '';
  try { code = JSON.parse(body)?.code ?? ''; } catch { /* a list, or not JSON */ }
  if (r.ok || code === '42501') console.log(`The API serves ${table} (HTTP ${r.status}${code ? `, ${code}` : ''}): the app can read it.`);
  else die(`The API does NOT serve ${table}: HTTP ${r.status} ${code} ${body.slice(0, 200)}`);
}

const flags = process.argv.slice(2).filter((x) => x.startsWith('--'));
const [cmd, a, b] = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const unknown = flags.filter((f) => f !== '--with-control');
if (unknown.length) die(`Unknown option: ${unknown.join(' ')}`);
if (cmd === 'list') await list(a, flags.includes('--with-control'));
else if (cmd === 'db-url') await dbUrl(a, b);
else if (cmd === 'api-check') await apiCheck(a, b);
else if (cmd) die(`Unknown command: ${cmd}`);
else die('Usage: clients.mjs list [subdomain] [--with-control] | db-url <ref> <file>');
