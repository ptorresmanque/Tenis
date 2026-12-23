import { Body, Controller, Get, Post, Query, Redirect } from '@nestjs/common';

import { api, web } from '../comun/urls';
import { QuizasYo, SesionOpcional } from '../identidad/guards';
import { pedirConsentimiento } from '../identidad/politica';
import type { UsuarioActual } from '../identidad/usuario-actual';
import { volverDeWebpay } from '../pagos/retorno';
import { PrismaService } from '../prisma/prisma.service';
import { reservaOSaturado } from '../prisma/saturacion';
import { reservaDeNoSocioDeCuerpo } from './no-socio.dto';
import {
  PagoDeReservaIniciado,
  ReservaNoSocioService,
  RetornoDePago,
} from './reserva-no-socio.service';

@Controller('reservas')
export class NoSocioController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservas: ReservaNoSocioService,
  ) {}

  /**
   * Sin sesión a propósito: pedir cuenta antes de dejar pagar espanta al visitante. Si la
   * hay, solo sirve para no preguntarle de nuevo a quien ya aceptó la política (T428).
   */
  @Post('no-socio')
  @SesionOpcional()
  async reservar(
    @Body() cuerpo: unknown,
    @QuizasYo() yo: UsuarioActual | null,
  ): Promise<PagoDeReservaIniciado> {
    const datos = reservaDeNoSocioDeCuerpo(cuerpo);
    const aceptacion = await pedirConsentimiento(this.prisma, cuerpo, yo);

    return reservaOSaturado(() =>
      this.reservas.iniciar(
        { ...datos, aceptacion },
        `${api()}/reservas/retorno`,
      ),
    );
  }

  /**
   * La vuelta desde la pasarela.
   *
   * **Por `GET` y con el token en la query**, que es como Webpay vuelve de verdad —
   * verificado contra el ambiente de integración en T17, donde esperar un POST hizo
   * que Transbank abortara la transacción con la tarjeta ya tecleada. Se aceptan las
   * dos formas por si el comercio queda configurado al revés.
   *
   * Redirige en vez de responder JSON: del otro lado hay una persona con su navegador,
   * no un programa.
   */
  @Get('retorno')
  @Redirect()
  async retorno(
    @Query('token_ws') tokenWs: string | undefined,
    @Query('TBK_TOKEN') tokenAnulado: string | undefined,
    @Query('TBK_ORDEN_COMPRA') ordenAnulada: string | undefined,
  ) {
    // Solo `token_ws`, sin `TBK_TOKEN`, trae un pago que confirmar. Sin `token_ws`
    // vuelve quien apretó "anular compra" (llega `TBK_TOKEN`) o dejó vencer el
    // formulario (no llega token). Con los dos, vuelve de la pantalla de error de
    // Webpay: Transbank lo llama "pago inválido" y su ejemplo oficial no lo confirma.
    if (!tokenWs || tokenAnulado) {
      const anulada = await this.reservas.anularDesdeRetorno(
        ordenAnulada ?? '',
      );
      return {
        url: destino({
          ...anulada,
          // "Anulaste" solo si la persona lo apretó: en la pantalla de error no fue ella.
          motivo: tokenAnulado && !tokenWs ? 'anulado' : 'sin_token',
        }),
      };
    }

    return volverDeWebpay(tokenWs, async () => {
      const vuelta = await this.reservas.confirmarDesdeRetorno(tokenWs);

      return { final: vuelta.final, url: destino(vuelta) };
    });
  }
}

/**
 * A dónde vuelve el navegador después de la pasarela.
 *
 * El token viaja **solo cuando la reserva quedó confirmada**: es la llave de la
 * página pública, y mandarlo en una vuelta rechazada sería entregar el enlace de
 * una hora que ya no existe.
 */
function destino(retorno: RetornoDePago): string {
  const parametros = new URLSearchParams();

  if (retorno.folio) parametros.set('folio', retorno.folio);

  if (retorno.estado === 'CONFIRMADA') {
    if (retorno.token) parametros.set('t', retorno.token);
  } else {
    parametros.set('error', retorno.motivo ?? retorno.estado.toLowerCase());
  }

  return `${web()}/reservas/confirmacion?${parametros.toString()}`;
}
