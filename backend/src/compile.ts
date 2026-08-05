import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run `cerbos compile` over generated policies + test suite.
// Prefers local `cerbos` binary; falls back to docker image.

const IMAGE = process.env.CERBOS_IMAGE || 'ghcr.io/cerbos/cerbos:latest';
const RUNNER = process.env.CERBOS_RUNNER || 'docker'; // 'docker' | 'binary'
const TIMEOUT_MS = Number(process.env.CERBOS_TIMEOUT_MS || 60000);

export interface CompileOutcome {
  ok: boolean;
  exitCode: number;
  raw: string;        // stdout (JSON if parseable)
  json?: unknown;     // parsed compile output when available
  stderr: string;
  runner: string;
}

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // timeout kills a hung/slow child (e.g. first-time docker image pull) so the
    // HTTP request can't hang forever; SIGKILL guarantees the process dies.
    const p = spawn(cmd, args, { windowsHide: true, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + '\n' + e.message }));
    p.on('close', (code, signal) => resolve({
      code: code ?? -1,
      stdout,
      stderr: signal ? `${stderr}\n(proses dihentikan: ${signal}, timeout ${TIMEOUT_MS}ms)` : stderr,
    }));
  });
}

export async function compilePolicies(files: Record<string, string>): Promise<CompileOutcome> {
  const dir = await mkdtemp(join(tmpdir(), 'cerbos-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
        throw new Error('nama file compile tidak valid');
      }
      await writeFile(join(dir, name), content, 'utf8');
    }

    let cmd: string, args: string[];
    if (RUNNER === 'binary') {
      cmd = 'cerbos';
      args = ['compile', dir, '--output=json', '--color=never'];
    } else {
      // docker needs forward slashes in the volume source on Windows
      const src = dir.replace(/\\/g, '/');
      cmd = 'docker';
      args = ['run', '--rm', '-v', `${src}:/policies`, IMAGE, 'compile', '/policies', '--output=json', '--color=never'];
    }

    const { code, stdout, stderr } = await run(cmd, args);
    let json: unknown;
    try { json = JSON.parse(stdout); } catch { /* compile errors may be non-JSON text */ }
    return { ok: code === 0, exitCode: code, raw: stdout, json, stderr, runner: RUNNER };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- Normalize cerbos compile JSON into a flat, FE-friendly shape ----

export interface TestResult {
  test: string; principal: string; resource: string; action: string;
  result: 'PASSED' | 'FAILED'; effect?: string; expected?: string; actual?: string;
}
export interface CompileError { file?: string; error?: string; description?: string; line?: number; path?: string; }
export interface NormalizedResult {
  kind: 'passed' | 'test_failed' | 'compile_error' | 'error';
  ok: boolean;
  summary?: { passed: number; failed: number; total: number };
  tests: TestResult[];
  compileErrors?: CompileError[];
  message?: string;
}

export function normalize(out: CompileOutcome): NormalizedResult {
  const j = out.json as any;

  if (j?.compileErrors?.errors) {
    return {
      kind: 'compile_error', ok: false, tests: [],
      compileErrors: j.compileErrors.errors.map((e: any) => ({
        file: e.file, error: e.error, description: e.description,
        line: e.position?.line, path: e.position?.path,
      })),
    };
  }

  if (j?.suites) {
    const tests: TestResult[] = [];
    for (const s of j.suites) for (const tc of s.testCases ?? [])
      for (const pr of tc.principals ?? []) for (const rs of pr.resources ?? [])
        for (const ac of rs.actions ?? []) {
          const d = ac.details ?? {};
          tests.push({
            test: tc.name, principal: pr.name, resource: rs.name, action: ac.name,
            result: d.result === 'RESULT_PASSED' ? 'PASSED' : 'FAILED',
            effect: d.success?.effect, expected: d.failure?.expected, actual: d.failure?.actual,
          });
        }
    const counts: Record<string, number> = {};
    for (const c of j.summary?.resultCounts ?? []) counts[c.result] = c.count;
    const passed = counts.RESULT_PASSED ?? 0, failed = counts.RESULT_FAILED ?? 0;
    return {
      kind: j.summary?.overallResult === 'RESULT_PASSED' ? 'passed' : 'test_failed',
      ok: j.summary?.overallResult === 'RESULT_PASSED',
      summary: { passed, failed, total: j.summary?.testsCount ?? tests.length },
      tests,
    };
  }

  // no parseable JSON -> docker/cerbos not runnable
  return { kind: 'error', ok: false, tests: [], message: (out.stderr || out.raw || 'cerbos tidak bisa dijalankan (Docker jalan?)').trim() };
}
