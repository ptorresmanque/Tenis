import { Test, TestingModule } from '@nestjs/testing';

import { AppModule } from '../src/app.module';
import {
  ConceptoPago,
  EstadoTransaccion,
  Prisma,
} from '../src/generated/prisma/client';
import { PasarelaFake } from '../src/pagos/adaptadores/pasarela.fake';
import { ConfirmacionService } from '../src/pagos/confirmacion.service';
import { ExpiracionService } from '../src/pagos/expiracion.service';
import { PagosService } from '../src/pagos/pagos.service';
import { PasarelaPago } from '../src/pagos/pasarela.port';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * T18. El requisito que no se negocia (`SPEC-pagos.md` § Idempotencia).
 *
 * Las pasarelas reintentan el callback, la gente recarga la página de retorno y
 * cierra el navegador a medio camino. Si confirmar dos veces cobra dos veces o crea
 * dos reservas del mismo bloque, la demo se cae en vivo y el club pierde plata de
 * verdad el día que esto salga a producción.
 */
describe('ConfirmacionService', () => {
  let modulo: TestingModule;
  let confirmacion: ConfirmacionService;
  let expiracion: ExpiracionService;
  let pagos: PagosService;
  let pasarela: PasarelaFake;
  let prisma: PrismaService;

  const CONCEPTO_ID = 1518;

  /** Cuántas veces se ejecutó el efecto de negocio. Lo que no puede pasar de 1. */
  let efectos: number[];
  const efecto = () => {
    efectos.push(Date.now());
    return Promise.resolve(true);
  };

  const limpiar = () =>
    prisma.transaccion.deleteMany({
      where: { concepto: ConceptoPago.RESERVA, conceptoId: CONCEPTO_ID },
    });

  const unPagoPendiente = () =>
    pagos.iniciar({
      concepto: ConceptoPago.RESERVA,
      conceptoId: CONCEPTO_ID,
      montoClp: 12000,
      urlRetorno: 'https://club.local/pagos/retorno',
    });

  const tokenDe = async (transaccionId: number) =>
    (
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      })
    ).tokenPasarela!;

  beforeAll(async () => {
    modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasarelaPago)
      .useClass(PasarelaFake)
      .compile();

    await modulo.init();

    confirmacion = modulo.get(ConfirmacionService);
    expiracion = modulo.get(ExpiracionService);
    pagos = modulo.get(PagosService);
    pasarela = modulo.get(PasarelaPago);
    prisma = modulo.get(PrismaService);
  });

  afterAll(async () => {
    await limpiar();
    await modulo.close();
  });

  beforeEach(async () => {
    pasarela.reiniciar();
    efectos = [];
    await limpiar();
  });

  it('confirmar dos veces produce un solo efecto de negocio', async () => {
    // **Test obligatorio de SPEC-pagos.md § Success Criteria 3.**
    const { transaccionId } = await unPagoPendiente();
    const token = await tokenDe(transaccionId);

    const primera = await confirmacion.confirmar(token, efecto);
    const segunda = await confirmacion.confirmar(token, efecto);

    expect(primera.estado).toBe('AUTORIZADA');
    expect(segunda).toEqual(primera);
    expect(efectos).toHaveLength(1);
    // Y sin volver a preguntarle a la pasarela: la segunda vuelta se responde con lo
    // que ya está guardado. Contra Webpay, un segundo commit del mismo token es un
    // error, así que preguntar de nuevo convertiría una recarga en una falla.
    expect(pasarela.confirmaciones).toHaveLength(1);
  });

  it('dos confirmaciones concurrentes producen un solo efecto de negocio', async () => {
    // **Test obligatorio de SPEC-pagos.md § Success Criteria 4.** El caso real: la
    // pasarela reintenta el callback mientras la persona recarga la página.
    const { transaccionId } = await unPagoPendiente();
    const token = await tokenDe(transaccionId);

    const [una, otra] = await Promise.all([
      confirmacion.confirmar(token, efecto),
      confirmacion.confirmar(token, efecto),
    ]);

    expect(efectos).toHaveLength(1);
    expect(una.estado).toBe('AUTORIZADA');
    expect(otra.estado).toBe('AUTORIZADA');
    expect(una.codigoAutorizacion).toBe(otra.codigoAutorizacion);
  });

  it('si la pasarela rechaza la confirmación repetida, la perdedora igual responde bien', async () => {
    // Lo que hace Webpay de verdad: el segundo `commit` del mismo token responde 422
    // (`Transaction has an invalid finished state`), como se vio en T17 contra el
    // ambiente de integración. Las dos llamadas concurrentes alcanzan a preguntarle a
    // la pasarela, así que una recibe ese error — y quien recargó la página no puede
    // ver un 500 por un pago que sí se procesó.
    pasarela.fallarEnConfirmacionRepetida = true;
    const { transaccionId } = await unPagoPendiente();
    const token = await tokenDe(transaccionId);

    const [una, otra] = await Promise.all([
      confirmacion.confirmar(token, efecto),
      confirmacion.confirmar(token, efecto),
    ]);

    expect(efectos).toHaveLength(1);
    expect(una.estado).toBe('AUTORIZADA');
    expect(otra.estado).toBe('AUTORIZADA');
  });

  it('deja la transacción AUTORIZADA con su código y la tarjeta', async () => {
    const { transaccionId } = await unPagoPendiente();

    await confirmacion.confirmar(await tokenDe(transaccionId), efecto);

    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toMatchObject({
      estado: EstadoTransaccion.AUTORIZADA,
      ultimosDigitos: '4321',
      requiereRevision: false,
    });
  });

  it('**guarda lo que dijo la pasarela: el tipo de pago, las cuotas y el código** (T395, F6)', async () => {
    const { transaccionId } = await unPagoPendiente();

    await confirmacion.confirmar(await tokenDe(transaccionId), efecto);

    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toMatchObject({
      tipoPago: 'VD',
      numeroCuotas: 0,
      codigoRespuesta: 0,
      motivoRechazo: null,
    });
  });

  it('**un rechazo guarda además el motivo, y una recarga lo vuelve a decir** (T395)', async () => {
    pasarela.respuesta = 'RECHAZADA';
    const { transaccionId } = await unPagoPendiente();
    const token = await tokenDe(transaccionId);

    await confirmacion.confirmar(token, efecto);
    const recargada = await confirmacion.confirmar(token, efecto);

    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toMatchObject({
      codigoRespuesta: -1,
      motivoRechazo: 'Tarjeta rechazada por el emisor',
    });
    // Antes el motivo se descartaba, y la recarga respondía sin él.
    expect(recargada.motivoRechazo).toBe('Tarjeta rechazada por el emisor');
  });

  it('un monto distinto al guardado no confirma el efecto y queda para revisión', async () => {
    // Criterio 6 del spec: es manipulación o un bug, y en los dos casos confirmar la
    // reserva sería regalar una cancha o cobrar de menos sin que nadie se entere.
    pasarela.montoReportado = 1;
    const { transaccionId } = await unPagoPendiente();

    const resultado = await confirmacion.confirmar(
      await tokenDe(transaccionId),
      efecto,
    );

    expect(efectos).toHaveLength(0);
    expect(resultado.requiereRevision).toBe(true);
    // Queda marcada en la base, no solo en un log: alguien tiene que poder
    // encontrarla mañana.
    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toMatchObject({ requiereRevision: true });
  });

  it('**cobrado y sin nada que marcar: queda para revisión, y quien confirma lo sabe** (T442)', async () => {
    const { transaccionId } = await unPagoPendiente();
    const token = await tokenDe(transaccionId);

    const primera = await confirmacion.confirmar(token, () =>
      Promise.resolve(false),
    );
    const recargada = await confirmacion.confirmar(token, efecto);

    expect(primera).toMatchObject({
      estado: 'AUTORIZADA',
      requiereRevision: true,
    });
    expect(recargada).toEqual(primera);
    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toMatchObject({
      estado: EstadoTransaccion.AUTORIZADA,
      requiereRevision: true,
    });
  });

  it('un pago rechazado no ejecuta el efecto y guarda el motivo', async () => {
    pasarela.respuesta = 'RECHAZADA';
    const { transaccionId } = await unPagoPendiente();

    const resultado = await confirmacion.confirmar(
      await tokenDe(transaccionId),
      efecto,
    );

    expect(resultado.estado).toBe('RECHAZADA');
    expect(resultado.motivoRechazo).toBeTruthy();
    expect(efectos).toHaveLength(0);
    expect(
      (
        await prisma.transaccion.findUniqueOrThrow({
          where: { id: transaccionId },
        })
      ).estado,
    ).toBe(EstadoTransaccion.RECHAZADA);
  });

  it('si el efecto de negocio falla, la transacción no queda confirmada', async () => {
    // "O ambas cosas, o ninguna" (§ Idempotencia, regla 2). Una transacción
    // AUTORIZADA sin su reserva es un cobro que nadie va a poder explicar.
    const { transaccionId } = await unPagoPendiente();

    await expect(
      confirmacion.confirmar(await tokenDe(transaccionId), () =>
        Promise.reject(new Error('el bloque lo tomaron recién')),
      ),
    ).rejects.toThrow();

    expect(
      (
        await prisma.transaccion.findUniqueOrThrow({
          where: { id: transaccionId },
        })
      ).estado,
    ).toBe(EstadoTransaccion.PENDIENTE);
  });

  /**
   * Pasa de verdad: el barrido de los 15 minutos (T19) la expiró y la persona vuelve después. El
   * bloque ya se liberó, así que confirmar acá dejaría dos reservas sobre la misma hora.
   */
  describe('volver tarde, con el pago ya vencido (T445)', () => {
    const vencido = async (antes?: (token: string) => Promise<unknown>) => {
      const { transaccionId } = await unPagoPendiente();
      const token = await tokenDe(transaccionId);
      await antes?.(token);
      await prisma.transaccion.update({
        where: { id: transaccionId },
        data: { estado: EstadoTransaccion.EXPIRADA },
      });

      return { transaccionId, token };
    };
    const cobrar = (token: string) => pasarela.confirmar(token);

    it.each([
      ['la persona nunca pagó', () => undefined, undefined],
      [
        'Webpay lo rechazó',
        () => (pasarela.respuesta = 'RECHAZADA'),
        (token: string) => cobrar(token),
      ],
    ])(
      '**%s: no hubo cobro, y no queda para revisión**',
      async (_, preparar, antes) => {
        preparar();
        const { transaccionId, token } = await vencido(antes);

        const resultado = await confirmacion.confirmar(token, efecto);

        expect(resultado).toMatchObject({
          estado: 'EXPIRADA',
          requiereRevision: false,
        });
        expect(pasarela.consultas).toEqual([token]);
        expect(
          await prisma.transaccion.findUniqueOrThrow({
            where: { id: transaccionId },
          }),
        ).toMatchObject({ requiereRevision: false });
      },
    );

    it.each([
      ['está cobrado', () => undefined, cobrar],
      [
        'pagó y nadie lo confirmó',
        () => (pasarela.pagadoSinConfirmar = true),
        undefined,
      ],
      [
        'Webpay no responde',
        () => (pasarela.fallarAlConsultar = true),
        undefined,
      ],
    ])(
      '**%s: queda para revisión, y no se confirma**',
      async (_, preparar, antes) => {
        preparar();
        const { transaccionId, token } = await vencido(antes);
        const confirmaciones = pasarela.confirmaciones.length;

        const resultado = await confirmacion.confirmar(token, efecto);

        expect(resultado).toMatchObject({
          estado: 'EXPIRADA',
          requiereRevision: true,
        });
        expect(efectos).toHaveLength(0);
        expect(pasarela.confirmaciones).toHaveLength(confirmaciones);
        expect(
          await prisma.transaccion.findUniqueOrThrow({
            where: { id: transaccionId },
          }),
        ).toMatchObject({
          estado: EstadoTransaccion.EXPIRADA,
          requiereRevision: true,
          codigoAutorizacion: antes ? token.slice(0, 6).toUpperCase() : null,
        });
      },
    );

    it('**marcado al vencer y sin consultar todavía: se averigua, y si no se cobró se desmarca**', async () => {
      const { transaccionId, token } = await vencido();
      const marcar = (data: { revisadaEn?: Date }) =>
        prisma.transaccion.update({
          where: { id: transaccionId },
          data: { requiereRevision: true, ...data },
        });
      await marcar({});

      expect(await confirmacion.confirmar(token, efecto)).toMatchObject({
        estado: 'EXPIRADA',
        requiereRevision: false,
      });

      // Lo que el club ya revisó no se toca.
      await marcar({ revisadaEn: new Date() });
      expect(await confirmacion.confirmar(token, efecto)).toMatchObject({
        requiereRevision: true,
      });
      expect(pasarela.consultas).toHaveLength(1);
    });

    it('**si venció mientras se confirmaba, guarda el código que Webpay ya había dado**', async () => {
      const { transaccionId } = await unPagoPendiente();
      const token = await tokenDe(transaccionId);
      pasarela.fallarAlConsultar = true;
      const espia = jest
        .spyOn(pasarela, 'confirmar')
        .mockImplementationOnce(async (suyo) => {
          espia.mockRestore();
          const cobrado = await pasarela.confirmar(suyo);
          await prisma.transaccion.update({
            where: { id: transaccionId },
            data: { estado: EstadoTransaccion.EXPIRADA },
          });
          return cobrado;
        });

      expect(await confirmacion.confirmar(token, efecto)).toMatchObject({
        estado: 'EXPIRADA',
        requiereRevision: true,
        codigoAutorizacion: token.slice(0, 6).toUpperCase(),
      });
      expect(efectos).toHaveLength(0);
    });

    it('el que ya está por revisar no se vuelve a consultar', async () => {
      const { token } = await vencido(cobrar);
      await confirmacion.confirmar(token, efecto);
      await confirmacion.confirmar(token, efecto);

      expect(pasarela.consultas).toHaveLength(1);
    });
  });

  it('un token que no es de ninguna transacción se rechaza', async () => {
    await expect(
      confirmacion.confirmar('token-fantasma', efecto),
    ).rejects.toThrow();
    expect(efectos).toHaveLength(0);
  });

  it('sin efecto de negocio igual confirma: no todo pago tiene reserva detrás', async () => {
    const { transaccionId } = await unPagoPendiente();

    const resultado = await confirmacion.confirmar(
      await tokenDe(transaccionId),
    );

    expect(resultado.estado).toBe('AUTORIZADA');
  });

  /**
   * T440. Webpay respondió y el sitio no alcanzó a anotarlo. Volver a la misma dirección de
   * retorno termina de registrar el pago (`SPEC-pagos.md`, PR2).
   */
  describe('un pago cobrado que no quedó registrado', () => {
    const estadoDe = async (id: number) =>
      (await prisma.transaccion.findUniqueOrThrow({ where: { id } })).estado;

    /** Webpay cobra, pero la base no responde en ninguno de los intentos de anotarlo. */
    const cobradoSinRegistrar = async () => {
      const { transaccionId } = await unPagoPendiente();
      const token = await tokenDe(transaccionId);
      const base = jest.spyOn(prisma, '$transaction').mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Transaction API error', {
          code: 'P2028',
          clientVersion: 'prueba',
        }),
      );
      await expect(confirmacion.confirmar(token, efecto)).rejects.toThrow(
        /no se alcanzó a registrar/,
      );
      base.mockRestore();

      return { transaccionId, token };
    };

    /** El sitio recién reiniciado: no recuerda lo que Webpay ya respondió. */
    const trasReiniciar = () =>
      new ConfirmacionService(prisma, pasarela, expiracion);

    beforeEach(() => {
      pasarela.fallarEnConfirmacionRepetida = true;
    });

    afterEach(() => jest.restoreAllMocks());

    it('**al volver queda registrado, con su efecto una vez y sin otro commit** (C3, C4)', async () => {
      const { transaccionId, token } = await cobradoSinRegistrar();
      const commit = jest.spyOn(pasarela, 'confirmar');

      const vuelta = await confirmacion.confirmar(token, efecto);
      await confirmacion.confirmar(token, efecto);

      expect(vuelta).toMatchObject({
        estado: 'AUTORIZADA',
        requiereRevision: false,
      });
      expect(vuelta.codigoAutorizacion).toBeTruthy();
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.AUTORIZADA);
      expect(efectos).toHaveLength(1);
      expect(commit).not.toHaveBeenCalled();
    });

    it('**si el sitio se reinició entremedio, se lo consulta a la pasarela** (PR2)', async () => {
      const { transaccionId, token } = await cobradoSinRegistrar();

      const vuelta = await trasReiniciar().confirmar(token, efecto);

      expect(vuelta.estado).toBe('AUTORIZADA');
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.AUTORIZADA);
      expect(efectos).toHaveLength(1);
      expect(pasarela.consultas).toEqual([token]);
    });

    it('dos vueltas a la vez, en procesos distintos, aplican el efecto una vez', async () => {
      const { token } = await cobradoSinRegistrar();

      const vueltas = await Promise.all([
        trasReiniciar().confirmar(token, efecto),
        trasReiniciar().confirmar(token, efecto),
      ]);

      expect(vueltas.map((vuelta) => vuelta.estado)).toEqual([
        'AUTORIZADA',
        'AUTORIZADA',
      ]);
      expect(efectos).toHaveLength(1);
    });

    it('la consulta también revisa el monto', async () => {
      pasarela.montoReportado = 1;
      const { token } = await cobradoSinRegistrar();

      const vuelta = await trasReiniciar().confirmar(token, efecto);

      expect(vuelta.requiereRevision).toBe(true);
      expect(efectos).toHaveLength(0);
    });

    it('un rechazo sin registrar queda rechazado, con su motivo', async () => {
      pasarela.respuesta = 'RECHAZADA';
      const { transaccionId, token } = await cobradoSinRegistrar();

      const vuelta = await trasReiniciar().confirmar(token, efecto);

      expect(vuelta).toMatchObject({
        estado: 'RECHAZADA',
        motivoRechazo: 'Tarjeta rechazada por el emisor',
      });
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.RECHAZADA);
      expect(efectos).toHaveLength(0);
    });

    it('**si la consulta falla, sigue pendiente y sale el error del commit**', async () => {
      const { transaccionId, token } = await cobradoSinRegistrar();
      pasarela.fallarAlConsultar = true;

      await expect(trasReiniciar().confirmar(token, efecto)).rejects.toThrow(
        /invalid finished state/,
      );

      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.PENDIENTE);
      expect(efectos).toHaveLength(0);
    });

    it.each([true, false])(
      'si nunca se confirmó, sigue pendiente (la persona pagó: %s)',
      async (pagado) => {
        // Webpay abortó el pago: no hay nada que registrar, y darlo por rechazado diría que
        // no se cobró sin saberlo (T439).
        pasarela.pagadoSinConfirmar = pagado;
        const { transaccionId } = await unPagoPendiente();
        const token = await tokenDe(transaccionId);
        jest
          .spyOn(pasarela, 'confirmar')
          .mockRejectedValue(new Error('invalid finished state: aborted'));

        await expect(confirmacion.confirmar(token, efecto)).rejects.toThrow(
          /aborted/,
        );

        expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.PENDIENTE);
        expect(efectos).toHaveLength(0);
      },
    );
  });
});
