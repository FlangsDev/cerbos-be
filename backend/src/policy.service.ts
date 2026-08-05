import { Injectable } from '@nestjs/common';
import { mkdir, writeFile, readdir, readFile, rename, rm } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, basename } from 'node:path';
import YAML from 'yaml';
import { generate, buildTestSuite, fileBase, policyFileBase, DEFAULT_VERSION, type AnyForm, type Scenario, type Model } from './generate';
import { compilePolicies, normalize } from './compile';

const POLICY_DIR = process.env.POLICY_DIR || resolve(process.cwd(), 'policies');

async function atomicWrite(path: string, content: string): Promise<void> {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

@Injectable()
export class PolicyService {
  get directory(): string { return POLICY_DIR; }

  inside(sub?: string): string {
    const clean = (sub ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    const abs = resolve(POLICY_DIR, clean);
    const rel = relative(POLICY_DIR, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('path di luar folder policies');
    return abs;
  }

  async list(): Promise<{ name: string; yaml: string }[]> {
    const { files } = await this.walk();
    return Promise.all(files.map(async (name) => ({ name, yaml: await readFile(join(POLICY_DIR, name), 'utf8') })));
  }

  async folders(): Promise<string[]> { return (await this.walk()).folders; }

  async createFolder(path: string): Promise<void> { await mkdir(this.inside(path), { recursive: true }); }

  async renameFolder(from: string, to: string): Promise<void> {
    const dst = this.inside(to);
    await mkdir(resolve(dst, '..'), { recursive: true });
    await rename(this.inside(from), dst);
  }

  async deleteFolder(path: string): Promise<void> {
    const target = this.inside(path);
    if (target === POLICY_DIR) throw new Error('tidak bisa menghapus root policies');
    await rm(target, { recursive: true, force: true });
  }

  generate(form: AnyForm) {
    const out = generate(form);
    return { ok: true, policyYaml: out.policyYaml, derivedRolesYaml: out.derivedRolesYaml };
  }

  importYaml(content: string): AnyForm {
    if (!content?.trim()) throw new Error('file YAML kosong');
    const doc: any = YAML.parse(content);
    const rp = doc?.resourcePolicy;
    if (!rp?.resource || !Array.isArray(rp.rules)) throw new Error('YAML bukan resource policy Cerbos');
    const hasGroups = rp.rules.some((r: any) => Array.isArray(r.derivedRoles) && r.derivedRoles.length);
    const rules = rp.rules.map((r: any) => ({
      actions: Array.isArray(r.actions) ? r.actions : [],
      effect: r.effect || 'EFFECT_ALLOW',
      roles: r.roles || [],
      groups: (r.derivedRoles || []).map((name: string) => name.replace(/^group_/, '')),
      condition: r.condition?.match?.expr || '',
    }));
    const hasCondition = rules.some((r: any) => r.condition);
    const model: Model = hasGroups && hasCondition ? 'pbac' : hasGroups ? 'gbac' : hasCondition ? 'abac' : 'rbac';
    return { model, resource: rp.resource, version: rp.version || DEFAULT_VERSION, scope: rp.scope || '', baseRole: 'user', rules } as AnyForm;
  }

  async save(form: AnyForm, folder = '') {
    const gen = generate(form);
    const base = policyFileBase(form.resource, (form as any).scope);
    const dir = this.inside(folder);
    await mkdir(dir, { recursive: true });
    const files = [`${base}.yaml`];
    const target = join(dir, `${base}.yaml`);
    try {
      const previous: any = YAML.parse(await readFile(target, 'utf8'));
      const oldVersion = String(previous?.resourcePolicy?.version || DEFAULT_VERSION).match(/^V\.(\d+)\.(\d+)\.(\d+)$/);
      const newVersion = String(form.version || DEFAULT_VERSION).match(/^V\.(\d+)\.(\d+)\.(\d+)$/);
      const compare = (a: RegExpMatchArray, b: RegExpMatchArray) => {
        for (let i = 1; i <= 3; i++) { const delta = Number(a[i]) - Number(b[i]); if (delta) return delta; }
        return 0;
      };
      if (oldVersion && newVersion && compare(newVersion, oldVersion) === 0)
        throw new Error('version harus dinaikkan sebelum menyimpan perubahan policy');
      if (oldVersion && newVersion && compare(newVersion, oldVersion) < 0)
        throw new Error('version harus lebih besar dari version policy sebelumnya');
    } catch (e: any) {
      if (e?.code !== 'ENOENT') throw e;
    }
    await atomicWrite(target, gen.policyYaml);
    if (gen.derivedRolesYaml) {
      files.push(`${base}_derived_roles.yaml`);
      await atomicWrite(join(dir, `${base}_derived_roles.yaml`), gen.derivedRolesYaml);
    } else {
      await rm(join(dir, `${base}_derived_roles.yaml`), { force: true });
    }
    return { ok: true, dir, files };
  }

  async move(from: string, to: string): Promise<void> {
    const dstDir = this.inside(to);
    await mkdir(dstDir, { recursive: true });
    await rename(this.inside(from), join(dstDir, basename(from)));
  }

  async delete(path: string): Promise<void> {
    const target = this.inside(path);
    if (target === POLICY_DIR) throw new Error('tidak bisa menghapus root policies');
    await rm(target, { force: true });
  }

  async test(form: AnyForm, scenarios: Scenario[]) {
    const gen = generate(form);
    const base = fileBase(form.resource);
    const files: Record<string, string> = { [`${base}.yaml`]: gen.policyYaml };
    if (gen.derivedRolesYaml) files[`${base}_derived_roles.yaml`] = gen.derivedRolesYaml;
    files[`${base}_test.yml`] = buildTestSuite(form.resource, scenarios, form.scope);
    const result = await compilePolicies(files);
    return { ...normalize(result), exitCode: result.exitCode, runner: result.runner, files };
  }

  private async walk(): Promise<{ folders: string[]; files: string[] }> {
    const folders: string[] = [], files: string[] = [];
    const rec = async (dir: string): Promise<void> => {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); }
      catch (e: any) { if (e?.code === 'ENOENT') return; throw e; }
      for (const ent of entries) {
        const abs = join(dir, ent.name);
        const rel = relative(POLICY_DIR, abs).replace(/\\/g, '/');
        if (ent.isDirectory()) { folders.push(rel); await rec(abs); }
        else if (ent.name.endsWith('.yaml') || ent.name.endsWith('.yml')) files.push(rel);
      }
    };
    await rec(POLICY_DIR);
    return { folders: folders.sort(), files: files.sort() };
  }
}
