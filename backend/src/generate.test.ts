import { test } from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { generate, buildTestSuite, policyFileBase, type AnyForm } from './generate';

const parse = (y: string) => YAML.parse(y);

test('RBAC: roles static, no derived', () => {
  const form: AnyForm = {
    model: 'rbac', resource: 'document',
    rules: [{ actions: ['view', 'edit'], effect: 'EFFECT_ALLOW', roles: ['editor'] }],
  };
  const { policyYaml, derivedRolesYaml } = generate(form);
  const p = parse(policyYaml);
  assert.equal(p.apiVersion, 'api.cerbos.dev/v1');
  assert.equal(p.resourcePolicy.resource, 'document');
  assert.equal(p.resourcePolicy.version, 'V.1.0.0');
  assert.deepEqual(p.resourcePolicy.rules[0].roles, ['editor']);
  assert.equal(p.resourcePolicy.importDerivedRoles, undefined);
  assert.equal(derivedRolesYaml, undefined);
});

test('ABAC: condition CEL + roles default *', () => {
  const form: AnyForm = {
    model: 'abac', resource: 'document',
    rules: [{ actions: ['edit'], effect: 'EFFECT_ALLOW', condition: 'request.resource.attr.owner == request.principal.id' }],
  };
  const p = parse(generate(form).policyYaml);
  const rule = p.resourcePolicy.rules[0];
  assert.deepEqual(rule.roles, ['*']);
  assert.equal(rule.condition.match.expr, 'request.resource.attr.owner == request.principal.id');
});

test('GBAC: groups -> derived roles + import', () => {
  const form: AnyForm = {
    model: 'gbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', groups: ['engineering', 'hr-dept'] }],
  };
  const { policyYaml, derivedRolesYaml } = generate(form);
  const p = parse(policyYaml);
  assert.ok(derivedRolesYaml, 'derived roles YAML ada');
  const d = parse(derivedRolesYaml!);
  assert.equal(p.resourcePolicy.importDerivedRoles[0], d.derivedRoles.name);
  assert.deepEqual(p.resourcePolicy.rules[0].derivedRoles, ['group_engineering', 'group_hr_dept']);
  const eng = d.derivedRoles.definitions.find((x: any) => x.name === 'group_engineering');
  assert.equal(eng.condition.match.expr, '"engineering" in request.principal.attr.groups');
  assert.deepEqual(eng.parentRoles, ['user']);
});

test('PBAC: roles + groups + condition in one rule', () => {
  const form: AnyForm = {
    model: 'pbac', resource: 'document', baseRole: 'employee',
    rules: [{ actions: ['delete'], effect: 'EFFECT_ALLOW', roles: ['admin'], groups: ['legal'], condition: 'request.resource.attr.status == "draft"' }],
  };
  const { policyYaml, derivedRolesYaml } = generate(form);
  const rule = parse(policyYaml).resourcePolicy.rules[0];
  assert.deepEqual(rule.roles, ['admin']);
  assert.deepEqual(rule.derivedRoles, ['group_legal']);
  assert.equal(rule.condition.match.expr, 'request.resource.attr.status == "draft"');
  assert.equal(parse(derivedRolesYaml!).derivedRoles.definitions[0].parentRoles[0], 'employee');
});

test('validation: missing resource throws', () => {
  assert.throws(() => generate({ model: 'rbac', resource: '', rules: [{ actions: ['x'], effect: 'EFFECT_ALLOW', roles: ['y'] }] } as AnyForm), /resource wajib/);
});

test('validation: RBAC rule without roles throws', () => {
  assert.throws(() => generate({ model: 'rbac', resource: 'doc', rules: [{ actions: ['x'], effect: 'EFFECT_ALLOW', roles: [] }] } as AnyForm), /roles wajib/);
});

test('test suite: groups land in principal.attr.groups, kind matches', () => {
  const y = buildTestSuite('document', [
    { name: 'eng views', principal: { id: 'alice', roles: ['user'], groups: ['engineering'] }, resource: { attr: { public: false } }, action: 'view', expect: 'EFFECT_ALLOW' },
  ]);
  const s = parse(y);
  assert.equal(s.resources.r0.kind, 'document');
  assert.deepEqual(s.principals.p0.attr.groups, ['engineering']);
  assert.equal(s.tests[0].expected[0].actions.view, 'EFFECT_ALLOW');
});

test('GBAC: slug-colliding groups collapse to one derived role definition', () => {
  const form: AnyForm = {
    model: 'gbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', groups: ['hr-dept', 'hr_dept'] }],
  };
  const d = parse(generate(form).derivedRolesYaml!);
  const names = d.derivedRoles.definitions.map((x: any) => x.name);
  assert.deepEqual(names, ['group_hr_dept'], 'no duplicate derived-role names');
});

test('GBAC import detects derivedRoles before mapping them', () => {
  const policy = parse(generate({
    model: 'gbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', groups: ['engineering'] }],
  } as AnyForm).policyYaml);
  const rule = policy.resourcePolicy.rules[0];
  assert.ok(rule.derivedRoles?.length);
});

test('GBAC: group name with quote is escaped in CEL', () => {
  const d = parse(generate({
    model: 'gbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', groups: ['a"b'] }],
  } as AnyForm).derivedRolesYaml!);
  assert.equal(d.derivedRoles.definitions[0].condition.match.expr, '"a\\"b" in request.principal.attr.groups');
});

test('GBAC: whitespace-only group throws (not a dangling derived role)', () => {
  assert.throws(() => generate({
    model: 'gbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', groups: ['  '] }],
  } as AnyForm), /groups wajib/);
});

test('PBAC: condition-only rule defaults roles to *', () => {
  const rule = parse(generate({
    model: 'pbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', condition: 'request.resource.attr.public == true' }],
  } as AnyForm).policyYaml).resourcePolicy.rules[0];
  assert.deepEqual(rule.roles, ['*']);
  assert.equal(rule.condition.match.expr, 'request.resource.attr.public == true');
});

test('PBAC: rule with nothing throws', () => {
  assert.throws(() => generate({
    model: 'pbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW' }],
  } as AnyForm), /roles, groups, atau condition/);
});

test('scope: sets scope + scopePermissions on the resource policy', () => {
  const form: AnyForm = {
    model: 'rbac', resource: 'document', scope: 'acme.projectA',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', roles: ['editor'] }],
  };
  const rp = parse(generate(form).policyYaml).resourcePolicy;
  assert.equal(rp.scope, 'acme.projectA');
  assert.equal(rp.scopePermissions, 'SCOPE_PERMISSIONS_OVERRIDE_PARENT');
});

test('scope: absent -> no scope/scopePermissions fields (regression)', () => {
  const rp = parse(generate({
    model: 'rbac', resource: 'document',
    rules: [{ actions: ['view'], effect: 'EFFECT_ALLOW', roles: ['editor'] }],
  } as AnyForm).policyYaml).resourcePolicy;
  assert.equal(rp.scope, undefined);
  assert.equal(rp.scopePermissions, undefined);
});

test('test suite: scope stamps onto every resource fixture', () => {
  const s = parse(buildTestSuite('document', [
    { name: 'view', principal: { id: 'alice', roles: ['editor'] }, resource: {}, action: 'view', expect: 'EFFECT_ALLOW' },
  ], 'acme.projectA'));
  assert.equal(s.resources.r0.scope, 'acme.projectA');
});

test('policyFileBase: scope in filename, sanitized; no overwrite across projects', () => {
  assert.equal(policyFileBase('document', 'acme.projectA'), 'document__acme_projectA');
  assert.equal(policyFileBase('document', 'acme.projectB'), 'document__acme_projectB');
  assert.equal(policyFileBase('document'), 'document');
  assert.equal(policyFileBase('document', '   '), 'document');
  // path-traversal input collapses to safe token
  assert.equal(policyFileBase('../../etc/passwd'), 'etc_passwd');
});
