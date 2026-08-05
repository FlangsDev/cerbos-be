import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { PolicyService } from './policy.service';

@Module({ controllers: [AppController], providers: [PolicyService] })
export class AppModule {}
