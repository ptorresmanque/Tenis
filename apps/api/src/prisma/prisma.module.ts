import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { PrismaService } from './prisma.service';
import { FiltroDeSaturacion } from './saturacion';

@Global()
@Module({
  providers: [
    PrismaService,
    { provide: APP_FILTER, useClass: FiltroDeSaturacion },
  ],
  exports: [PrismaService],
})
export class PrismaModule {}
