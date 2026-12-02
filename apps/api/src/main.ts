// Node carga el .env de forma nativa; no hace falta dotenv ni @nestjs/config.
process.loadEnvFile(`${__dirname}/../.env`);

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { configurarLaApp } from './configurar-la-app';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  configurarLaApp(app);

  await app.listen(process.env.PORT ?? 3000);
}

void bootstrap();
