import { createHash } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { web } from '../../comun/urls';
import { exigirConsentimiento, VERSION_POLITICA } from '../politica';
import { atributosDeCookie, ponerCookieDeSesion } from '../sesion/cookie';
import { nuevoToken } from '../token';
import { GoogleService, MotivoDeRechazo } from './google.service';
import { ProveedorGoogle } from './google.port';

/** Cookie temporal que ata la vuelta de Google al navegador que empezó el flujo. */
const COOKIE_FLUJO = 'google_oauth';
const VIDA_DEL_FLUJO_MS = 10 * 60 * 1000;

/**
 * Los mismos atributos que la cookie de sesión —incluido `sameSite: 'lax'`, porque
 * con `strict` el navegador no la mandaría justo en la vuelta desde Google— pero
 * acotada a la ruta del flujo: es un secreto de diez minutos y no tiene por qué
 * viajar en cada petición a la API.
 */
function atributosDelFlujo() {
  return { ...atributosDeCookie(), path: '/api/auth/google' };
}

function paginaDeIngreso(motivo?: MotivoDeRechazo): string {
  return motivo ? `${web()}/entrar?error=${motivo}` : `${web()}/`;
}

/** `state.verificador`, y `.versión` si antes aceptó la política (T427). */
function leerFlujo(
  req: Request,
): { state: string; verificador: string; acepto: boolean } | null {
  const bruto = (req.headers.cookie ?? '')
    .split(';')
    .map((parte) => parte.trim())
    .find((parte) => parte.startsWith(`${COOKIE_FLUJO}=`));

  const [state, verificador, ...version] = (
    bruto?.slice(COOKIE_FLUJO.length + 1) ?? ''
  ).split('.');

  return state && verificador
    ? { state, verificador, acepto: version.join('.') === VERSION_POLITICA }
    : null;
}

@Controller('auth/google')
export class GoogleController {
  private readonly log = new Logger('Google');

  constructor(
    private readonly proveedor: ProveedorGoogle,
    private readonly servicio: GoogleService,
  ) {}

  @Get()
  empezar(@Res() res: Response): void {
    // El club puede no tener proyecto en Google Cloud. Sin esto, el botón
    // responde un 500 crudo y nadie entiende que falta una credencial.
    if (!this.proveedor.configurado()) {
      res.redirect(paginaDeIngreso('sin_configurar'));
      return;
    }

    res.redirect(this.irAGoogle(res));
  }

  /**
   * La casilla marcada en `/aceptar-politica?con=google` (T427): repite el paso por
   * Google con la aceptación en la cookie del flujo, y a la vuelta se crea la cuenta.
   *
   * **Es un POST** para que un enlace no acepte por nadie, y responde la dirección en vez
   * de redirigir porque la pide `fetch`, que no puede llevar a la persona a Google.
   */
  @Post()
  @HttpCode(200)
  aceptarYEmpezar(
    @Body() cuerpo: unknown,
    @Res({ passthrough: true }) res: Response,
  ): { url: string } {
    exigirConsentimiento(cuerpo);
    if (!this.proveedor.configurado()) {
      throw new ServiceUnavailableException(
        'El ingreso con Google no está disponible. Crea tu cuenta con correo y contraseña.',
      );
    }

    return { url: this.irAGoogle(res, VERSION_POLITICA) };
  }

  /** Deja la cookie del flujo y devuelve a dónde ir. */
  private irAGoogle(res: Response, versionAceptada?: string): string {
    const state = nuevoToken();
    const verificador = nuevoToken();

    // A Google viaja el desafío, no el verificador: quien intercepte el código de
    // autorización no puede canjearlo sin el secreto que quedó en esta cookie.
    const desafio = createHash('sha256')
      .update(verificador)
      .digest('base64url');

    const flujo = [state, verificador, versionAceptada].filter(Boolean);
    res.cookie(COOKIE_FLUJO, flujo.join('.'), {
      ...atributosDelFlujo(),
      maxAge: VIDA_DEL_FLUJO_MS,
    });

    return this.proveedor.urlDeAutorizacion(state, desafio);
  }

  @Get('callback')
  async volver(
    @Query('code') codigo: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') errorDeGoogle: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const flujo = leerFlujo(req);
    res.clearCookie(COOKIE_FLUJO, atributosDelFlujo());

    if (errorDeGoogle) {
      // `access_denied` es alguien que se arrepintió en la pantalla de Google:
      // no es una falla y no merece un mensaje de error.
      // Recortado y en una sola línea: lo escribe quien llama, y un salto de
      // línea suyo se convertiría en una entrada de registro inventada.
      const motivo = errorDeGoogle.slice(0, 40).replace(/\s+/g, ' ');
      this.log.log(`Google devolvió sin autorizar: ${motivo}`);
      res.redirect(
        paginaDeIngreso(
          motivo === 'access_denied' ? 'cancelado' : 'sin_perfil',
        ),
      );
      return;
    }

    // El state ata esta vuelta al navegador que empezó: sin la comparación,
    // cualquiera puede hacer que otro termine con la sesión de una cuenta ajena.
    if (!codigo || !flujo || flujo.state !== state) {
      // Cuál de las tres cosas faltó, sin volcar ninguna: son credenciales de un
      // solo uso, pero saber si el problema es la cookie o el código es la
      // diferencia entre diagnosticar en un minuto o a ciegas.
      const causa = !codigo
        ? 'Google no devolvió código'
        : !flujo
          ? 'no volvió la cookie del flujo — revisar Secure sobre http'
          : 'el state no coincide con el del inicio';

      this.log.warn(`Vuelta de Google descartada: ${causa}.`);
      res.redirect(paginaDeIngreso('sin_perfil'));
      return;
    }

    const perfil = await this.proveedor.perfil(codigo, flujo.verificador);
    if (!perfil) {
      res.redirect(paginaDeIngreso('sin_perfil'));
      return;
    }

    const resultado = await this.servicio.entrar(perfil, flujo.acepto);
    if ('rechazo' in resultado) {
      res.redirect(paginaDeIngreso(resultado.rechazo));
      return;
    }

    if ('faltaAceptar' in resultado) {
      // Sin decir quién es: ni en la dirección ni en una cookie (CO3).
      res.redirect(`${web()}/aceptar-politica?con=google`);
      return;
    }

    ponerCookieDeSesion(res, resultado.tokenSesion);
    res.redirect(paginaDeIngreso());
  }
}
