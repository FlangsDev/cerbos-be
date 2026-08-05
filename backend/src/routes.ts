import { Router } from 'express';
import { mkdir, writeFile, readdir, readFile, rename, rm } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, basename } from 'node:path';
import { generate, buildTestSuite, fileBase, policyFileBase, type AnyForm, type Scenario } from './generate.ts';
import { compilePolicies, normalize } from './compile.ts';

export const router = Router();

// Where saved policies land. Point a cerbos disk-store volume here (+ watchForChanges) for live reload.
const POLICY_DIR = process.env.POLICY_DIR || resolve(process.cwd(), 'policies');

// SECURITY: resolve a user-supplied relative path safely inside POLICY_DIR. Throws if it escapes.
// Single containment guard the whole folder feature relies on — every user path goes through here.
export function inside(sub?: string): string {
  const clean = (sub ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const abs = resolve(POLICY_DIR, clean);
  const rel = relative(POLICY_DIR, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('path di luar folder policies');
  return abs;
}

// Recursively walk POLICY_DIR. Returns POSIX-relative dir paths and policy file paths.
async function walk(): Promise<{ folders: string[]; files: string[] }> {
  const folders: string[] = [];
  const files: string[] = [];
  async function rec(absDir: string): Promise<void> {
    let entries;
    try { entries = await readdir(absDir, { withFileTypes: true }); }
    catch (e: any) { if (e?.code === 'ENOENT') return; throw e; } // dir not created yet
    for (const ent of entries) {
      const abs = join(absDir, ent.name);
      const rel = relative(POLICY_DIR, abs).replace(/\\/g, '/');
      if (ent.isDirectory()) { folders.push(rel); await rec(abs); }
      else if (ent.name.endsWith('.yaml') || ent.name.endsWith('.yml')) files.push(rel);
    }
  }
  await rec(POLICY_DIR);
  return { folders: folders.sort(), files: files.sort() };
}

// POST /api/generate  { model, resource, rules, ... }  -> { yaml, derivedRolesYaml? }
router.post('/generate', (req, res) => {
  try {
    const out = generate(req.body as AnyForm);
    res.json({ ok: true, policyYaml: out.policyYaml, derivedRolesYaml: out.derivedRolesYaml });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// GET /api/policies  -> list saved policies (relative path + yaml) recursively from POLICY_DIR
router.get('/policies', async (_req, res) => {
  try {
    const { files } = await walk();
    const items = await Promise.all(files.map(async (name) => ({
      name, yaml: await readFile(join(POLICY_DIR, name), 'utf8'),
    })));
    res.json({ ok: true, dir: POLICY_DIR, items });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// GET /api/folders  -> all subfolder relative paths (incl. empty ones) for the tree/picker
router.get('/folders', async (_req, res) => {
  try {
    const { folders } = await walk();
    res.json({ ok: true, dir: POLICY_DIR, folders });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// POST /api/folders  { path }  -> create a subfolder under POLICY_DIR
router.post('/folders', async (req, res) => {
  try {
    const path = String(req.body?.path ?? '').trim();
    if (!path) throw new Error('nama folder kosong');
    await mkdir(inside(path), { recursive: true });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// PATCH /api/folders  { from, to }  -> rename/move a subfolder
router.patch('/folders', async (req, res) => {
  try {
    const from = String(req.body?.from ?? '').trim();
    const to = String(req.body?.to ?? '').trim();
    if (!from || !to) throw new Error('from/to kosong');
    const dst = inside(to);
    await mkdir(resolve(dst, '..'), { recursive: true });
    await rename(inside(from), dst);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// DELETE /api/folders  { path }  -> remove a subfolder (recursive)
router.delete('/folders', async (req, res) => {
  try {
    const path = String(req.body?.path ?? '').trim();
    if (!path) throw new Error('tidak bisa menghapus root policies');
    await rm(inside(path), { recursive: true, force: true });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// POST /api/save  { form, folder? }  -> persist policy YAML into POLICY_DIR/<folder>, return path + files
router.post('/save', async (req, res) => {
  try {
    const form = (req.body?.form ?? req.body) as AnyForm;
    const folder = String(req.body?.folder ?? '').trim();
    const gen = generate(form); // reuse: also validates the form
    const base = policyFileBase(form.resource, (form as any).scope);
    const dir = inside(folder);
    await mkdir(dir, { recursive: true });
    const files = [`${base}.yaml`];
    await writeFile(join(dir, `${base}.yaml`), gen.policyYaml);
    if (gen.derivedRolesYaml) {
      files.push(`${base}_derived_roles.yaml`);
      await writeFile(join(dir, `${base}_derived_roles.yaml`), gen.derivedRolesYaml);
    }
    res.json({ ok: true, dir, files });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// POST /api/policies/move  { from, to }  -> move one policy file into folder `to`
// ponytail: moves single file; derived-roles sibling is a separate list item, move it too if needed
router.post('/policies/move', async (req, res) => {
  try {
    const from = String(req.body?.from ?? '').trim();
    const to = String(req.body?.to ?? '').trim();
    if (!from) throw new Error('file asal kosong');
    const srcAbs = inside(from);
    const dstDir = inside(to);
    await mkdir(dstDir, { recursive: true });
    await rename(srcAbs, join(dstDir, basename(from)));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

// DELETE /api/policies  { path }  -> delete one policy file
router.delete('/policies', async (req, res) => {
  try {
    const path = String(req.body?.path ?? '').trim();
    if (!path) throw new Error('path kosong');
    await rm(inside(path), { force: true });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

router.post('/test', async (req, res) => {
  try {
    const form = req.body?.form as AnyForm;
    const scenarios = (req.body?.scenarios ?? []) as Scenario[];
    const gen = generate(form);
    const base = fileBase(form.resource);

    const files: Record<string, string> = { [`${base}.yaml`]: gen.policyYaml };
    if (gen.derivedRolesYaml) files[`${base}_derived_roles.yaml`] = gen.derivedRolesYaml;
    files[`${base}_test.yml`] = buildTestSuite(form.resource, scenarios, form.scope);

    const result = await compilePolicies(files);
    res.json({ ...normalize(result), exitCode: result.exitCode, runner: result.runner, files });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});
