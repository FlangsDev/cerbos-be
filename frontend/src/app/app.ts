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

const csv = (s: string | string[] | null | undefined): string[] =>
  (Array.isArray(s) ? s : (s ?? '').split(',')).map((x) => x.trim()).filter(Boolean);

const nonEmptyArray = (control: any) => control.value?.length ? null : { required: true };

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
  loadingLabel = signal('');
  error = signal('');
  notice = signal('');
  copied = signal(false);
  selectedFile = signal('');

  needsGroups = computed(() => this.model() === 'gbac' || this.model() === 'pbac');
  needsRoles = computed(() => this.model() === 'rbac' || this.model() === 'abac' || this.model() === 'pbac');
  needsCondition = computed(() => this.model() === 'abac' || this.model() === 'pbac');
  needsBaseRole = computed(() => this.needsGroups());

  form: FormGroup = this.fb.group({
    resource: ['', Validators.required],
    version: ['', [Validators.required, Validators.pattern(/^V\.\d+\.\d+\.\d+$/)]],
    scope: [''],
    baseRole: [''],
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
      actions: [[], nonEmptyArray],
      effect: ['EFFECT_ALLOW'],
      roles: [''],
      groups: [''],
      condition: [''],
    });
  }

  clearForm(): void {
    this.form.reset({
      resource: '',
      version: '',
      scope: '',
      baseRole: '',
    });
    this.rules.clear();
    this.rules.push(this.newRule());
    this.form.markAsUntouched();
    this.form.markAsPristine();
  }
  newScenario(): FormGroup {
    return this.fb.group({
      name: ['alice bisa view', Validators.required],
      principalId: ['alice', Validators.required],
      roles: ['editor'],
      groups: ['engineering'],
      principalAttr: [''],
      resourceAttr: [''],
      action: ['view', Validators.required],
      expect: ['EFFECT_ALLOW'],
    });
  }

  setModel(m: Model): void { this.model.set(m); this.reset(); this.clearForm(); }
  reset(): void { this.yaml.set(''); this.derivedYaml.set(''); this.result.set(null); this.saved.set(null); this.error.set(''); }

  addRule(): void { this.rules.push(this.newRule()); }
  removeRule(i: number): void { if (this.rules.length > 1) this.rules.removeAt(i); }
  toggleAction(ruleIndex: number, action: string, event: Event): void {
    const control = this.rules.at(ruleIndex).get('actions')!;
    const checked = (event.target as HTMLInputElement).checked;
    const actions = new Set<string>((control.value as string[]) || []);
    if (checked) actions.add(action); else actions.delete(action);
    control.setValue([...actions]);
    control.markAsTouched();
    control.markAsDirty();
  }
  addScenario(): void { this.scenarios.push(this.newScenario()); }
  removeScenario(i: number): void { if (this.scenarios.length > 1) this.scenarios.removeAt(i); }

  private validateInputs(): boolean {
    this.form.markAllAsTouched();
    this.scenarios.markAllAsTouched();
    if (this.form.valid && this.scenarios.valid) return true;
    this.error.set('Lengkapi field yang wajib diisi sebelum melanjutkan.');
    return false;
  }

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
    if (!this.validateInputs()) return;
    this.error.set(''); this.notice.set(''); this.loadingLabel.set('Membuat YAML…'); this.loading.set(true);
    try {
      const res = await this.api.generate(this.buildForm());
      if (!res.ok) { this.error.set(res.error || 'gagal generate'); return; }
      this.yaml.set(res.policyYaml || '');
      this.derivedYaml.set(res.derivedRolesYaml || '');
      this.notice.set('YAML berhasil dibuat. Input tetap dipertahankan dan siap disimpan atau diuji.');
    } catch (e: any) {
      this.error.set(e?.error?.error || e?.message || 'gagal generate');
    } finally { this.loadingLabel.set(''); this.loading.set(false); }
  }

  async runTest(): Promise<void> {
    if (!this.validateInputs()) return;
    this.error.set(''); this.notice.set(''); this.result.set(null); this.loadingLabel.set('Menjalankan test…'); this.loading.set(true);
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
    } finally { this.loadingLabel.set(''); this.loading.set(false); }
  }

  async savePolicy(): Promise<void> {
    if (!this.validateInputs()) return;
    this.error.set(''); this.notice.set(''); this.saved.set(null); this.loadingLabel.set('Menyimpan policy…'); this.loading.set(true);
    try {
      const res = await this.api.save(this.buildForm(), this.saveFolder());
      if (!res.ok) { this.error.set(res.error || 'gagal menyimpan'); return; }
      this.saved.set(res);
      this.refresh();
      this.clearForm();
    } catch (e: any) {
      this.error.set(e?.error?.error || e?.message || 'gagal menyimpan');
    } finally { this.loadingLabel.set(''); this.loading.set(false); }
  }

  async loadPolicies(): Promise<void> {
    try {
      const res = await this.api.policies();
      this.policies.set(res.items || []);
      this.policiesDir.set(res.dir || '');
    } catch { this.error.set('Daftar policy tidak dapat dimuat. Coba refresh.'); }
  }

  async loadFolders(): Promise<void> {
    try { this.folders.set((await this.api.folders()).folders || []); }
    catch { this.error.set('Folder policy tidak dapat dimuat. Coba refresh.'); }
  }
  refresh(): void { this.loadPolicies(); this.loadFolders(); }

  // Run a folder/file mutation, surface its error, then refresh the tree.
  private async op(fn: () => Promise<{ ok: boolean; error?: string }>): Promise<void> {
    this.error.set(''); this.notice.set('');
    try {
      const res = await fn();
      if (!res.ok) { this.error.set(res.error || 'operasi gagal'); return; }
      this.notice.set('Operasi berhasil.'); this.refresh();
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
    this.selectedFile.set(item.name);
    this.derivedYaml.set('');
    this.result.set(null);
    this.api.importYaml(item.yaml).then((f) => {
      this.model.set(f.model);
      this.form.patchValue({ resource: f.resource, version: f.version || 'V.1.0.0', scope: f.scope || '', baseRole: f.baseRole || 'user' });
      this.rules.clear();
      for (const rule of f.rules) this.rules.push(this.fb.group({ actions: [rule.actions || [], nonEmptyArray], effect: [rule.effect || 'EFFECT_ALLOW'], roles: [rule.roles || []], groups: [rule.groups || []], condition: [rule.condition || ''] }));
    }).catch((e: any) => this.error.set(e?.error?.message || e?.message || 'gagal membaca policy'));
  }

  importFile(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    file.text().then((content) => this.api.importYaml(content).then((f) => ({ f, content }))).then(({ f, content }) => {
      this.model.set(f.model);
      this.form.patchValue({ resource: f.resource, version: f.version || 'V.1.0.0', scope: f.scope || '', baseRole: f.baseRole || 'user' });
      this.rules.clear();
      for (const rule of f.rules) this.rules.push(this.fb.group({ actions: [rule.actions || [], nonEmptyArray], effect: [rule.effect || 'EFFECT_ALLOW'], roles: [rule.roles || []], groups: [rule.groups || []], condition: [rule.condition || ''] }));
      this.yaml.set(content); this.selectedFile.set(file.name); this.error.set('');
    }).catch((e: any) => this.error.set(e?.error?.message || e?.message || 'gagal membaca file YAML'));
  }
  viewFile(path: string): void {
    const item = this.policies().find((p) => p.name === path);
    if (item) this.viewPolicy(item);
  }

  copyYaml(): void {
    const text = this.yaml() + (this.derivedYaml() ? '\n---\n' + this.derivedYaml() : '');
    if (!navigator.clipboard) { this.error.set('Clipboard tidak tersedia. Salin YAML secara manual.'); return; }
    navigator.clipboard.writeText(text).then(() => {
      this.copied.set(true); this.notice.set('YAML berhasil disalin. Form diset ulang.');
      setTimeout(() => this.copied.set(false), 1500);
      this.clearForm();
    }).catch(() => this.error.set('Clipboard tidak tersedia. Salin YAML secara manual.'));
  }
  download(): void {
    const text = this.yaml() + (this.derivedYaml() ? '\n---\n' + this.derivedYaml() : '');
    const blob = new Blob([text], { type: 'text/yaml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'policy.yaml';
    a.click();
    URL.revokeObjectURL(a.href);
    this.notice.set('YAML berhasil di-download. Form diset ulang.');
    this.clearForm();
  }
}
