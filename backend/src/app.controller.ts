import { Body, Controller, Delete, Get, Patch, Post, BadRequestException } from '@nestjs/common';
import { PolicyService } from './policy.service';
import type { AnyForm, Scenario } from './generate';

@Controller('api')
export class AppController {
  constructor(private readonly policies: PolicyService) {}
  private run<T>(fn: () => T): T { try { return fn(); } catch (e) { throw new BadRequestException((e as Error).message); } }
  private async runAsync<T>(fn: () => Promise<T>): Promise<T> { try { return await fn(); } catch (e) { throw new BadRequestException((e as Error).message); } }

  @Get('health') health() { return { ok: true }; }
  @Post('generate') generate(@Body() body: AnyForm) { return this.run(() => this.policies.generate(body)); }
  @Post('import') importYaml(@Body('yaml') yaml: string) { return this.run(() => this.policies.importYaml(yaml)); }
  @Get('policies') list() { return this.runAsync(async () => ({ ok: true, dir: this.policies.directory, items: await this.policies.list() })); }
  @Get('folders') folders() { return this.runAsync(async () => ({ ok: true, dir: this.policies.directory, folders: await this.policies.folders() })); }
  @Post('folders') createFolder(@Body('path') path: string) { return this.runAsync(async () => { if (!path?.trim()) throw new Error('nama folder kosong'); await this.policies.createFolder(path.trim()); return { ok: true }; }); }
  @Patch('folders') renameFolder(@Body() body: { from: string; to: string }) { return this.runAsync(async () => { if (!body.from?.trim() || !body.to?.trim()) throw new Error('from/to kosong'); await this.policies.renameFolder(body.from.trim(), body.to.trim()); return { ok: true }; }); }
  @Delete('folders') deleteFolder(@Body('path') path: string) { return this.runAsync(async () => { if (!path?.trim()) throw new Error('tidak bisa menghapus root policies'); await this.policies.deleteFolder(path.trim()); return { ok: true }; }); }
  @Post('save') save(@Body() body: { form?: AnyForm; folder?: string } & AnyForm) { return this.runAsync(() => this.policies.save((body.form ?? body) as AnyForm, body.folder?.trim() ?? '')); }
  @Post('policies/move') move(@Body() body: { from: string; to: string }) { return this.runAsync(async () => { if (!body.from?.trim()) throw new Error('file asal kosong'); await this.policies.move(body.from.trim(), body.to?.trim() ?? ''); return { ok: true }; }); }
  @Delete('policies') delete(@Body('path') path: string) { return this.runAsync(async () => { if (!path?.trim()) throw new Error('path kosong'); await this.policies.delete(path.trim()); return { ok: true }; }); }
  @Post('test') test(@Body() body: { form: AnyForm; scenarios?: Scenario[] }) { return this.runAsync(() => this.policies.test(body.form, body.scenarios ?? [])); }
}
