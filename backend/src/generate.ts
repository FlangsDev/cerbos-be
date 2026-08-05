import YAML from 'yaml';

// ---- Cerbos policy generator: form -> YAML (pure, no IO) ----

export type Effect = 'EFFECT_ALLOW' | 'EFFECT_DENY';
export type Model = 'rbac' | 'gbac' | 'abac' | 'pbac';

const API = 'api.cerbos.dev/v1';

export interface RbacRule { actions: string[]; effect: Effect; roles: string[]; }
export interface AbacRule { actions: string[]; effect: Effect; roles?: string[]; condition: string; }
export interface GbacRule { actions: string[]; effect: Effect; groups: string[]; }
export interface PbacRule { actions: string[]; effect: Effect; roles?: string[]; groups?: string[]; condition?: string; }

export interface RbacForm { model: 'rbac'; resource: string; version?: string; scope?: string; rules: RbacRule[]; }
export interface AbacForm { model: 'abac'; resource: string; version?: string; scope?: string; rules: AbacRule[]; }
export interface GbacForm { model: 'gbac'; resource: string; version?: string; scope?: string; baseRole?: string; derivedRolesName?: string; rules: GbacRule[]; }
export interface PbacForm { model: 'pbac'; resource: string; version?: string; scope?: string; baseRole?: string; derivedRolesName?: string; rules: PbacRule[]; }
export type AnyForm = RbacForm | AbacForm | GbacForm | PbacForm;

export interface GenerateResult {
  policy: any;
  policyYaml: string;
  derivedRoles?: any;
  derivedRolesYaml?: string;
}

const slug = (s: string): string =>
  (s ?? '').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';

function req(v: unknown, msg: string): void {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ||
      (Array.isArray(v) && v.length === 0)) throw new Error(msg);
}

export const DEFAULT_VERSION = 'V.1.0.0';

function versionOf(value?: string): string {
  const version = value?.trim() || DEFAULT_VERSION;
  if (!/^V\.\d+\.\d+\.\d+$/.test(version)) throw new Error('version wajib berformat V.1.0.0');
  return version;
}

function derivedRoleName(group: string): string { return 'group_' + slug(group); }

// Escape a raw string for safe interpolation into a CEL double-quoted literal.
const celString = (s: string): string => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

function buildDerivedRoles(name: string, baseRole: string, groups: string[]) {
  // Dedupe by derived-role name, not raw string: distinct raw groups can slug to
  // the same name (e.g. 'hr-dept' and 'hr_dept'), which would emit duplicate
  // definitions and make cerbos reject the policy. Keep first raw group per name.
  const byName = new Map<string, string>();
  for (const g of groups) {
    const t = g.trim();
    if (!t) continue;
    const dn = derivedRoleName(t);
    if (!byName.has(dn)) byName.set(dn, t);
  }
  return {
    apiVersion: API,
    derivedRoles: {
      name,
      definitions: [...byName.entries()].map(([dn, g]) => ({
        name: dn,
        parentRoles: [baseRole],
        condition: { match: { expr: `${celString(g)} in request.principal.attr.groups` } },
      })),
    },
  };
}

function resourcePolicy(resource: string, version: string | undefined, rules: any[], importName?: string, scope?: string) {
  const rp: any = { resource, version: version?.trim() || 'default' };
  if (scope?.trim()) {
    rp.scope = scope.trim();
    // OVERRIDE_PARENT: leaf policy decides on its own (default for independent per-project scopes).
    // Emitted explicitly to avoid the deprecation warning on newer cerbos when scope is set.
    rp.scopePermissions = 'SCOPE_PERMISSIONS_OVERRIDE_PARENT';
  }
  if (importName) rp.importDerivedRoles = [importName];
  rp.rules = rules;
  return { apiVersion: API, resourcePolicy: rp };
}

const cond = (expr?: string) =>
  expr && expr.trim() ? { condition: { match: { expr: expr.trim() } } } : {};

export function generate(form: AnyForm): GenerateResult {
  req(form, 'form kosong');
  req(form.resource, 'resource wajib diisi');
  req(form.rules, 'minimal 1 rule');

  const version = versionOf(form.version);
  const scope = form.scope;
  const finish = (policy: any, derived?: any): GenerateResult => ({
    policy,
    policyYaml: YAML.stringify(policy),
    derivedRoles: derived,
    derivedRolesYaml: derived ? YAML.stringify(derived) : undefined,
  });

  switch (form.model) {
    case 'rbac': {
      const rules = form.rules.map((r, i) => {
        req(r.actions, `rule #${i + 1}: actions wajib`);
        req(r.roles, `rule #${i + 1}: roles wajib (RBAC)`);
        return { actions: r.actions, effect: r.effect || 'EFFECT_ALLOW', roles: r.roles };
      });
      return finish(resourcePolicy(form.resource, version, rules, undefined, scope));
    }

    case 'abac': {
      const rules = form.rules.map((r, i) => {
        req(r.actions, `rule #${i + 1}: actions wajib`);
        req(r.condition, `rule #${i + 1}: condition (CEL) wajib (ABAC)`);
        return {
          actions: r.actions,
          effect: r.effect || 'EFFECT_ALLOW',
          roles: r.roles?.length ? r.roles : ['*'],
          ...cond(r.condition),
        };
      });
      return finish(resourcePolicy(form.resource, version, rules, undefined, scope));
    }

    case 'gbac': {
      const baseRole = form.baseRole?.trim() || 'user';
      const drName = form.derivedRolesName?.trim() || `${slug(form.resource)}_groups`;
      const allGroups: string[] = [];
      const rules = form.rules.map((r, i) => {
        req(r.actions, `rule #${i + 1}: actions wajib`);
        const groups = [...new Set((r.groups ?? []).map((g) => g.trim()).filter(Boolean))];
        if (!groups.length) throw new Error(`rule #${i + 1}: groups wajib (GBAC)`);
        allGroups.push(...groups);
        return {
          actions: r.actions,
          effect: r.effect || 'EFFECT_ALLOW',
          derivedRoles: [...new Set(groups.map(derivedRoleName))],
        };
      });
      const derived = buildDerivedRoles(drName, baseRole, allGroups);
      return finish(resourcePolicy(form.resource, version, rules, drName, scope), derived);
    }

    case 'pbac': {
      const baseRole = form.baseRole?.trim() || 'user';
      const drName = form.derivedRolesName?.trim() || `${slug(form.resource)}_groups`;
      const allGroups: string[] = [];
      const rules = form.rules.map((r, i) => {
        req(r.actions, `rule #${i + 1}: actions wajib`);
        const groups = [...new Set((r.groups ?? []).map((g) => g.trim()).filter(Boolean))];
        const hasRoles = !!r.roles?.length;
        const hasCond = !!r.condition?.trim();
        if (!hasRoles && !groups.length && !hasCond)
          throw new Error(`rule #${i + 1}: butuh roles, groups, atau condition (PBAC)`);
        const rule: any = { actions: r.actions, effect: r.effect || 'EFFECT_ALLOW' };
        if (hasRoles) rule.roles = r.roles;
        if (groups.length) { rule.derivedRoles = [...new Set(groups.map(derivedRoleName))]; allGroups.push(...groups); }
        // condition-only rule applies to any principal — mirror ABAC's ['*'] default
        if (!hasRoles && !groups.length) rule.roles = ['*'];
        Object.assign(rule, cond(r.condition));
        return rule;
      });
      const derived = allGroups.length ? buildDerivedRoles(drName, baseRole, allGroups) : undefined;
      return finish(resourcePolicy(form.resource, version, rules, derived ? drName : undefined, scope), derived);
    }

    default:
      throw new Error(`model tidak dikenal: ${(form as any).model}`);
  }
}

// ---- Test suite generator: skenario -> Cerbos _test.yml ----

export interface Scenario {
  name?: string;
  principal: { id: string; roles?: string[]; attr?: Record<string, unknown>; groups?: string[] };
  resource: { id?: string; attr?: Record<string, unknown> };
  action: string;
  expect: Effect;
}

export function buildTestSuite(resourceKind: string, scenarios: Scenario[], scope?: string): string {
  req(resourceKind, 'resource kind wajib untuk test suite');
  const principals: Record<string, any> = {};
  const resources: Record<string, any> = {};
  const tests: any[] = [];

  scenarios.forEach((s, i) => {
    req(s.principal?.id, `skenario #${i + 1}: principal.id wajib`);
    req(s.action, `skenario #${i + 1}: action wajib`);
    const pk = `p${i}`, rk = `r${i}`;
    const p: any = { id: s.principal.id, roles: s.principal.roles?.length ? s.principal.roles : ['user'] };
    const attr: Record<string, unknown> = { ...(s.principal.attr || {}) };
    if (s.principal.groups?.length) attr.groups = s.principal.groups;
    if (Object.keys(attr).length) p.attr = attr;
    principals[pk] = p;

    const r: any = { id: s.resource?.id || rk, kind: resourceKind };
    if (scope?.trim()) r.scope = scope.trim();
    if (s.resource?.attr && Object.keys(s.resource.attr).length) r.attr = s.resource.attr;
    resources[rk] = r;

    tests.push({
      name: s.name || `test ${i + 1}`,
      input: { principals: [pk], resources: [rk], actions: [s.action] },
      expected: [{ principal: pk, resource: rk, actions: { [s.action]: s.expect || 'EFFECT_DENY' } }],
    });
  });

  return YAML.stringify({
    name: 'generated suite',
    description: 'auto-generated by Cerbos Generator',
    principals,
    resources,
    tests,
  });
}

// file base name for a resource (safe for disk)
export const fileBase = (resource: string): string => slug(resource);

// Disk-safe base name for a saved policy. Scope goes in the name so distinct
// projects (same resource kind) don't overwrite each other. slug() strips to
// [A-Za-z0-9_], so this is also path-traversal safe.
export const policyFileBase = (resource: string, scope?: string): string =>
  fileBase(resource) + (scope?.trim() ? `__${fileBase(scope)}` : '');
