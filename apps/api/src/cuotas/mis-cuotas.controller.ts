import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Redirect,
} from '@nestjs/common';

import { api, web } from '../comun/urls';
import { Autenticado, Yo } from '../identidad/guards';
import type { UsuarioActual } from '../identidad/usuario-actual';
import { finalDelPago, volverDeWebpay } from '../pagos/retorno';
import { PagoEnLineaDeCuota } from './pago-en-linea.service';

/**
 * Lo que el socio ve y paga de lo suyo.
 *
 * `@Autenticado()` y no `@SoloSocio()`: quien todavía no tiene ficha recibe una cuenta
 * vacía, que es la verdad, y no un 403 que se lee como que el sistema está roto. Es el
 * mismo criterio que `GET /api/reservas/mias`.
 */
@Controller('cuotas')
export class MisCuotasController {
  constructor(private readonly pagos: PagoEnLineaDeCuota) {}

  @Get('mias')
  @Autenticado()
  mias(@Yo() yo: UsuarioActual) {
    return this.pagos.mias(yo);
  }

  @Post(':id/pagar')
  @Autenticado()
  pagar(@Param('id', ParseIntPipe) id: number, @Yo() yo: UsuarioActual) {
    return this.pagos.iniciar(id, yo, `${api()}/cuotas/retorno`);
  }

  /**
   * La vuelta desde la pasarela.
   *
   * Sin guardia, como el retorno de la reserva: quien vuelve es el navegador de la
   * persona traído por Webpay, y la cookie puede no viajar en esa redirección. Lo que
   * hace de credencial es el token, que solo conoce quien pagó.
   *
   * Redirige en vez de responder JSON: del otro lado hay alguien mirando su pantalla.
   */
  @Get('retorno')
  @Redirect()
  async retorno(
    @Query('token_ws') tokenWs: string | undefined,
    @Query('TBK_TOKEN') tokenAnulado: string | undefined,
  ) {
    if (!tokenWs || tokenAnulado) {
      // Vuelve sin pagar: apretó "anular" en Webpay, dejó vencer el formulario o viene
      // de la pantalla de error, que trae `token_ws` y `TBK_TOKEN` juntos y que
      // Transbank llama "pago inválido". No hay nada que confirmar y la cuota sigue
      // pendiente; la transacción la barre la expiración de T19.
      // A la pestaña de la cuota de Mi cuenta, donde está el aviso (T319, SPEC-sitio.md A8).
      return { url: `${web()}/mi-cuenta/cuota?pago=anulado` };
    }

    return volverDeWebpay(tokenWs, async () => {
      const pago = await this.pagos.confirmar(tokenWs);

      return {
        final: finalDelPago(pago),
        url: `${web()}/mi-cuenta/cuota?pago=${pago.estado === 'AUTORIZADA' ? 'listo' : 'rechazado'}`,
      };
    });
  }
}
