import { ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Validate JWT config at startup — JwtModule.registerAsync throws if
  // JWT_SECRET is missing, so the process exits before accepting requests.

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Apply JWT authentication globally; use @Public() to opt routes out.
  const reflector = app.get(Reflector);
  app.useGlobalGuards(new JwtAuthGuard(reflector));

  // ── Swagger / OpenAPI ──────────────────────────────────────────────────────
  const swaggerConfig = new DocumentBuilder()
    .setTitle('PulseCheck API')
    .setDescription(
      'REST API for the PulseCheck uptime monitoring service. ' +
        'All `/monitors` endpoints require a Bearer JWT obtained from `/auth/login`.',
    )
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Paste the `accessToken` returned by /auth/login here.',
      },
      'jwt',
    )
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
    },
  });
  // ──────────────────────────────────────────────────────────────────────────

  await app.listen(process.env.PORT ?? 3001);
}

void bootstrap();
