import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import {
  olvidarAceptacionDeLaCuenta,
  registrarConsentimiento,
} from '../politica';
import { SesionService } from '../sesion/sesion.service';
import { InvitacionesService } from '../socios/invitaciones.service';
import { PerfilGoogle } from './google.port';

/** Por qué no entró. Cada motivo lleva a un mensaje distinto en la SPA. */
export type MotivoDeRechazo =
  | 'correo_no_verificado'
  | 'sin_perfil'
  | 'sin_configurar'
  /** Se arrepintió en la pantalla de Google. No es una falla. */
  | 'cancelado';

export type ResultadoGoogle =
  | { tokenSesion: string }
  | { rechazo: MotivoDeRechazo }
  /** No tiene cuenta y no aceptó la política: no se guardó nada suyo (T427). */
  | { faltaAceptar: true };

@Injectable()
export class GoogleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sesiones: SesionService,
    private readonly invitaciones: InvitacionesService,
  ) {}

  /**
   * Resuelve a qué usuario corresponde el perfil de Google —creando o vinculando
   * la cuenta— y le abre una sesión. Crear exige haber aceptado la política antes;
   * quien ya tiene cuenta entra igual, y la acepta en la web si le falta (T426).
   */
  async entrar(
    perfil: PerfilGoogle,
    aceptoLaPolitica: boolean,
  ): Promise<ResultadoGoogle> {
    // La condición que sostiene todo SPEC-identidad.md § Vinculación de cuentas.
    // Se exige también para crear, no solo para vincular: una cuenta hecha con un
    // correo ajeno sin verificar se reclama después con el flujo de recuperación.
    if (!perfil.emailVerificado) {
      return { rechazo: 'correo_no_verificado' };
    }

    const usuarioId = await this.resolverUsuario(perfil, aceptoLaPolitica);
    if (usuarioId === null) return { faltaAceptar: true };

    return { tokenSesion: await this.sesiones.abrirPara(usuarioId) };
  }

  /** null si habría que crear la cuenta y falta aceptar la política. */
  private async resolverUsuario(
    perfil: PerfilGoogle,
    aceptoLaPolitica: boolean,
  ): Promise<number | null> {
    const porGoogleId = await this.prisma.usuario.findUnique({
      where: { googleId: perfil.googleId },
      select: { id: true },
    });

    if (porGoogleId) {
      return porGoogleId.id;
    }

    const porEmail = await this.prisma.usuario.findUnique({
      where: { email: perfil.email },
      select: { id: true, emailVerificado: true },
    });

    if (porEmail) {
      // Vincular y no crear un duplicado: es la misma persona, con el correo que
      // Google acaba de confirmar que le pertenece.
      //
      // Si el correo de esa cuenta nunca se verificó, su contraseña la puso
      // alguien que jamás demostró ser el dueño del correo: cualquiera pudo
      // registrarlo y esperar. Esa contraseña se anula y sus sesiones se cierran,
      // así que la cuenta queda en manos de quien Google acaba de confirmar. El
      // dueño puede fijar una contraseña nueva por el flujo de recuperación. Por lo
      // mismo se le vuelve a pedir la política: la casilla la marcó quien registró.
      const contrasenaSinDueñoProbado = !porEmail.emailVerificado;

      // Todo junto: a medias, la cuenta quedaría verificada y con lo del otro adentro.
      await this.prisma.$transaction(async (tx) => {
        await tx.usuario.update({
          where: { id: porEmail.id },
          data: {
            googleId: perfil.googleId,
            emailVerificado: true,
            ...(contrasenaSinDueñoProbado ? { passwordHash: null } : {}),
          },
        });

        if (contrasenaSinDueñoProbado) {
          await tx.sesion.deleteMany({ where: { usuarioId: porEmail.id } });
          await olvidarAceptacionDeLaCuenta(tx, porEmail.id);
        }
      });

      return porEmail.id;
    }

    if (!aceptoLaPolitica) return null;

    // La cuenta y lo que aceptó se crean juntas o no se crean, como en el registro.
    const creado = await this.prisma.$transaction(async (tx) => {
      const usuario = await tx.usuario.create({
        data: {
          email: perfil.email,
          nombre: perfil.nombre,
          apellido: perfil.apellido,
          googleId: perfil.googleId,
          // Lo verificó Google, que es justo lo que se acaba de comprobar arriba.
          emailVerificado: true,
          // Sin contraseña: nunca eligió una.
          passwordHash: null,
        },
        select: { id: true },
      });
      await registrarConsentimiento(tx, {
        origen: 'GOOGLE',
        usuarioId: usuario.id,
      });

      return usuario;
    });

    // El mismo punto que usa el registro con contraseña: si el club dio de alta
    // este correo como socio, la ficha aparece acá. Es el camino que nadie prueba
    // a mano, y por eso comparte código en vez de repetir la regla (T32).
    await this.invitaciones.asociarSiInvitado(creado.id, perfil.email);

    return creado.id;
  }
}
