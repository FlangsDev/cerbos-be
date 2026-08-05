import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sep } from 'node:path';
import { PolicyService } from './policy.service';

const inside = (path?: string) => new PolicyService().inside(path);

// SECURITY: inside() is the single containment guard for every user-supplied path.
// If it lets a path escape POLICY_DIR, folder/file ops can write anywhere on disk.

test('inside(): accepts nested relative path, stays under root', () => {
  const root = inside('');
  const p = inside('projectA/sub');
  assert.ok(p.startsWith(root + sep), 'nested path under root');
  assert.ok(p.endsWith('projectA' + sep + 'sub'));
});

test('inside(): normalizes backslashes and leading slash, still inside', () => {
  const root = inside('');
  assert.ok(inside('/projectA').startsWith(root + sep));
  assert.ok(inside('projectA\\x').startsWith(root + sep));
});

test('inside(): rejects traversal', () => {
  assert.throws(() => inside('../../etc'), /di luar folder policies/);
  assert.throws(() => inside('a/../../b'), /di luar folder policies/);
});

test('inside(): empty/whitespace resolves to root itself', () => {
  assert.equal(inside(''), inside('  '));
});

test('deleteFolder/delete reject root even through slash normalization', async () => {
  const service = new PolicyService();
  await assert.rejects(() => service.deleteFolder('/'), /root policies/);
  await assert.rejects(() => service.delete('/'), /root policies/);
});
