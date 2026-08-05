import { Component, signal, inject, computed } from '@angular/core';
import { ReactiveFormsModule, FormBuilder, FormArray, FormGroup, Validators } from '@angular/forms';
import { CerbosService, Model, TestResponse, SaveResponse, PolicyItem } from './cerbos.service';

export interface TreeNode { type: 'folder' | 'file'; path: string; name: string; depth: number; }

const MODELS: { id: Model; name: string; desc: string }[] = [
  { id: 'rbac', name: 'RBAC', desc: 'Role-Based — akses lewat roles statis' },
  { id: 'gbac', name: 'GBAC', desc: 'Group-Based — akses lewat grup (derived roles)' },
  { id: 'abac', name: 'ABAC', desc: 'Attribute-Based — akses lewat kondisi CEL' },
  { id: 'pbac', name: 'PBAC', desc: 'Policy-Based — gabungan roles + grup + kondisi' },
];

const csv = (s: string | null | undefined): string[] =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

@Component({
  selector: 'app-root',
  imports: [ReactiveFormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private fb = inject(FormBuilder);
  private api = inject(CerbosService);

  readonly models = MODELS;
  model = signal<Model>('rbac');

  yaml = signal('');
  derivedYaml = signal('');
  result = signal<TestResponse | null>(null);
  saved = signal<SaveResponse | null>(null);
  policies = signal<PolicyItem[]>([]);
  policiesDir = signal('');
  folders = signal<string[]>([]);
  saveFolder = signal('');   // destination subfolder for the next save ('' = policies root)
  loading = signal(false);
  error = signal('');
  copied = signal(false);

  needsGroups = computed(() => this.model() === 'gbac' || this.model() === 'pbac');
  needsRoles = computed(() => this.model() === 'rbac' || this.model() === 'abac' || this.model() === 'pbac');
  needsCondition = computed(() => this.model() === 'abac' || this.model() === 'pbac');
  needsBaseRole = computed(() => this.needsGroups());

  form: FormGroup = this.fb.group({
    resource: ['document', Validators.required],
    version: ['default'],
    scope: [''],
    baseRole: ['user'],
    rules: this.fb.array([this.newRule()]),
  });
  scenarios: FormArray = this.fb.array([this.newScenario()]);

  constructor() { this.loadPolicies(); this.loadFolders(); }

  // Merge folders + policy files into one depth-tagged, path-sorted list for an indented tree.
  // ponytail: flattened-indent list instead of a recursive component — same tree UX, one template.
  tree = computed<TreeNode[]>(() => {
    const nodes: TreeNode[] = [
      ...this.folders().map((path) => ({ type: 'folder' as const, path, name: path.split('/').pop() || path, depth: path.split('/').length - 1 })),
      ...this.policies().map((p) => ({ type: 'file' as const, path: p.name, name: p.name.split('/').pop() || p.name, depth: p.name.split('/').length - 1 })),
    ];
    return nodes.sort((a, b) => a.path.localeCompare(b.path));
  });

  get rules(): FormArray { return this.form.get('rules') as FormArray; }

  newRule(): FormGroup {
    return this.fb.group({
      actions: ['view, edit', Validators.required],
      effect: ['EFFECT_ALLOW'],
      roles: ['editor'],
      groups: ['engineering'],
      condition: [''],
    });
  }
  newScenario(): FormGroup {
    return this.fb.group({
      name: ['alice bisa view'],
      principalId: ['alice'],
      roles: ['editor'],
      groups: ['engineering'],
      principalAttr: [''],
      resourceAttr: [''],
      action: ['view'],
      expect: ['EFFECT_ALLOW'],
    });
  }

  setModel(m: Model): void { this.model.set(m); this.reset(); }
  reset(): void { this.yaml.set(''); this.derivedYaml.set(''); this.result.set(null); this.saved.set(null); this.error.set(''); }

  addRule(): void { this.rules.push(this.newRule()); }
  removeRule(i: number): void { if (this.rules.length > 1) this.rules.removeAt(i); }
  addScenario(): void { this.scenarios.push(this.newScenario()); }
  removeScenario(i: number): void { if (this.scenarios.length > 1) this.scenarios.removeAt(i); }

  private parseAttr(s: string, label: string): Record<string, unknown> | undefined {
    const t = (s ?? '').trim();
    if (!t) return undefined;
    try { return JSON.parse(t); }
    catch { throw new Error(`${label}: JSON tidak valid — ${t}`); }
  }

  private buildForm() {
    const m = this.model();
    const v = this.form.getRawValue();
    const rules = (v.rules as any[]).map((r) => {
      const actions = csv(r.actions);
      const effect = r.effect;
      switch (m) {
        case 'rbac': return { actions, effect, roles: csv(r.roles) };
        case 'abac': return { actions, effect, roles: csv(r.roles), condition: r.condition };
        case 'gbac': return { actions, effect, groups: csv(r.groups) };
        case 'pbac': return { actions, effect, roles: csv(r.roles), groups: csv(r.groups), condition: r.condition };
      }
    });
    const base: any = { model: m, resource: v.resource, version: v.version || undefined, scope: v.scope || undefined, rules };
    if (this.needsBaseRole()) base.baseRole = v.baseRole || undefined;
    return base;
  }

  private buildScenarios() {
    return (this.scenarios.getRawValue() as any[]).map((s, i) => ({
      name: s.name || `skenario ${i + 1}`,
      principal: {
        id: s.principalId,
        roles: csv(s.roles),
        groups: csv(s.groups),
        attr: this.parseAttr(s.principalAttr, `skenario #${i + 1} principal attr`),
      },
      resource: { attr: this.parseAttr(s.resourceAttr, `skenario #${i + 1} resource attr`) },
      action: s.action,
      expect: s.expect,
    }));
  }

  async generate(): Promise<void> {
    this.reset(); this.loading.set(true);
    try {
      const res = await this.api.generate(this.buildForm());
      if (!res.ok) { this.error.set(res.error || 'gagal generate'); return; }
      this.yaml.set(res.policyYaml || '');
      this.derivedYaml.set(res.derivedRolesYaml || '');
    } catch (e: any) {
      this.error.set(e?.error?.error || e?.message || 'gagal generate');
    } finally { this.loading.set(false); }
  }

  async runTest(): Promise<void> {
    this.error.set(''); this.result.set(null); this.loading.set(true);
    try {
      const form = this.buildForm();
      const scenarios = this.buildScenarios();
      const res = await this.api.test(form, scenarios);
      // preview exactly what was tested — the backend already returned the files, no second round-trip
      const files = res.files || {};
      const policyKey = Object.keys(files).find((k) => k.endsWith('.yaml') && !k.endsWith('_derived_roles.yaml'));
      const derivedKey = Object.keys(files).find((k) => k.endsWith('_derived_roles.yaml'));
      if (policyKey) this.yaml.set(files[policyKey]);
      this.derivedYaml.set(derivedKey ? files[derivedKey] : '');
      this.result.set(res);
    } catch (e: any) {
      this.error.set(e?.error?.error || e?.message || 'gagal menjalankan test');
    } finally { this.loading.set(false); }
  }

  async savePolicy(): Promise<void> {
    this.error.set(''); this.saved.set(null); this.loading.set(true);
    try {
      const res = await this.api.save(this.buildForm(), this.saveFolder());
      if (!res.ok) { this.error.set(res.error || 'gagal menyimpan'); return; }
      this.saved.set(res);
      this.refresh();
    } catch (e: any) {
      this.error.set(e?.error?.error || e?.message || 'gagal menyimpan');
    } finally { this.loading.set(false); }
  }

  async loadPolicies(): Promise<void> {
    try {
      const res = await this.api.policies();
      this.policies.set(res.items || []);
      this.policiesDir.set(res.dir || '');
    } catch { /* daftar policy opsional — abaikan error jaringan */ }
  }

  async loadFolders(): Promise<void> {
    try { this.folders.set((await this.api.folders()).folders || []); }
    catch { /* opsional — abaikan error jaringan */ }
  }
  refresh(): void { this.loadPolicies(); this.loadFolders(); }

  // Run a folder/file mutation, surface its error, then refresh the tree.
  private async op(fn: () => Promise<{ ok: boolean; error?: string }>): Promise<void> {
    this.error.set('');
    try {
      const res = await fn();
      if (!res.ok) { this.error.set(res.error || 'operasi gagal'); return; }
      this.refresh();
    } catch (e: any) { this.error.set(e?.error?.error || e?.message || 'operasi gagal'); }
  }

  newFolder(parent = ''): void {
    const name = (prompt(parent ? `Nama subfolder baru di "${parent}":` : 'Nama folder baru:') || '').trim();
    if (!name) return;
    const path = parent ? `${parent}/${name}` : name;
    this.op(() => this.api.createFolder(path));
  }
  renameFolder(path: string): void {
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const name = (prompt('Nama baru folder:', path.split('/').pop() || path) || '').trim();
    if (!name) return;
    const to = parent ? `${parent}/${name}` : name;
    if (to !== path) this.op(() => this.api.renameFolder(path, to));
  }
  removeFolder(path: string): void {
    if (confirm(`Hapus folder "${path}" beserta seluruh isinya?`)) this.op(() => this.api.deleteFolder(path));
  }
  moveFile(from: string, to: string): void { this.op(() => this.api.moveFile(from, to)); }
  removeFile(path: string): void {
    if (confirm(`Hapus file "${path}"?`)) this.op(() => this.api.deleteFile(path));
  }

  viewPolicy(item: PolicyItem): void {
    this.yaml.set(item.yaml);
    this.derivedYaml.set('');
    this.result.set(null);
  }
  viewFile(path: string): void {
    const item = this.policies().find((p) => p.name === path);
    if (item) this.viewPolicy(item);
  }

  copyYaml(): void {
    const text = this.yaml() + (this.derivedYaml() ? '\n---\n' + this.derivedYaml() : '');
    navigator.clipboard?.writeText(text);
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }
  download(): void {
    const text = this.yaml() + (this.derivedYaml() ? '\n---\n' + this.derivedYaml() : '');
    const blob = new Blob([text], { type: 'text/yaml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'policy.yaml';
    a.click();
    URL.revokeObjectURL(a.href);
  }
}
