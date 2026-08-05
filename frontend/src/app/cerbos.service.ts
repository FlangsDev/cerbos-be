import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

export type Model = 'rbac' | 'gbac' | 'abac' | 'pbac';
export type Effect = 'EFFECT_ALLOW' | 'EFFECT_DENY';

export interface GenerateResponse {
  ok: boolean;
  policyYaml?: string;
  derivedRolesYaml?: string;
  error?: string;
}
export interface ImportedForm { model: Model; resource: string; version?: string; scope?: string; baseRole?: string; rules: any[]; }

export interface SaveResponse {
  ok: boolean;
  dir?: string;
  files?: string[];
  error?: string;
}

export interface PolicyItem { name: string; yaml: string; }
export interface PoliciesResponse {
  ok: boolean;
  dir?: string;
  items?: PolicyItem[];
  error?: string;
}

export interface FoldersResponse {
  ok: boolean;
  dir?: string;
  folders?: string[];
  error?: string;
}
export interface OkResponse { ok: boolean; error?: string; }

export interface TestResult {
  test: string; principal: string; resource: string; action: string;
  result: 'PASSED' | 'FAILED'; effect?: string; expected?: string; actual?: string;
}
export interface CompileError { file?: string; error?: string; description?: string; line?: number; path?: string; }
export interface TestResponse {
  kind: 'passed' | 'test_failed' | 'compile_error' | 'error';
  ok: boolean;
  summary?: { passed: number; failed: number; total: number };
  tests: TestResult[];
  compileErrors?: CompileError[];
  message?: string;
  files?: Record<string, string>;
  error?: string; // 400 from generate step
}

@Injectable({ providedIn: 'root' })
export class CerbosService {
  private http = inject(HttpClient);

  generate(form: unknown): Promise<GenerateResponse> {
    return firstValueFrom(this.http.post<GenerateResponse>('/api/generate', form));
  }
  importYaml(yaml: string): Promise<ImportedForm> {
    return firstValueFrom(this.http.post<ImportedForm>('/api/import', { yaml }));
  }

  save(form: unknown, folder = ''): Promise<SaveResponse> {
    return firstValueFrom(this.http.post<SaveResponse>('/api/save', { form, folder }));
  }

  policies(): Promise<PoliciesResponse> {
    return firstValueFrom(this.http.get<PoliciesResponse>('/api/policies'));
  }

  folders(): Promise<FoldersResponse> {
    return firstValueFrom(this.http.get<FoldersResponse>('/api/folders'));
  }
  createFolder(path: string): Promise<OkResponse> {
    return firstValueFrom(this.http.post<OkResponse>('/api/folders', { path }));
  }
  renameFolder(from: string, to: string): Promise<OkResponse> {
    return firstValueFrom(this.http.patch<OkResponse>('/api/folders', { from, to }));
  }
  deleteFolder(path: string): Promise<OkResponse> {
    return firstValueFrom(this.http.request<OkResponse>('DELETE', '/api/folders', { body: { path } }));
  }
  moveFile(from: string, to: string): Promise<OkResponse> {
    return firstValueFrom(this.http.post<OkResponse>('/api/policies/move', { from, to }));
  }
  deleteFile(path: string): Promise<OkResponse> {
    return firstValueFrom(this.http.request<OkResponse>('DELETE', '/api/policies', { body: { path } }));
  }

  test(form: unknown, scenarios: unknown[]): Promise<TestResponse> {
    return firstValueFrom(this.http.post<TestResponse>('/api/test', { form, scenarios }));
  }
}
