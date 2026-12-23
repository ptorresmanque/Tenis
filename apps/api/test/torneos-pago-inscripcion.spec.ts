import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { sembrarCategoriasDeJuego } from '../src/arranque';
import { hoyEnElClub } from '../src/comun/tiempo';
import {
  ConceptoPago,
  EstadoPagoInscripcion,
} from '../src/generated/prisma/client';
import { FALLOS_TOLERADOS, IntentosFallidos } from '../src/identidad/intentos';
import { PrismaService } from '../src/prisma/prisma.service';
import { PagoDeInscripcion } from '../src/torneos/pago-de-inscripcion.service';
import { CASILLA_MARCADA } from './casilla';

/**
 * T66: el pago de la inscripción.
 *
 * Dos caminos que no se parecen: **Webpay pasa por `pagos`** y el comprobante **no** —
 * no hay pasarela ni nada que anular, es un archivo que el admin mira—. Lo que sí
 * comparten es el efecto: hasta que uno de los dos cierra, la inscripción ocupa cupo
 * pero no entra al cuadro.
 */
describe('El pago de la inscripción a un torneo', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cookieAdmin: string;
  let cookieSocio: string;
  let carpeta: string;

  const MARCA = 'Copa con costo';
  const APELLIDO = 'DePago';

  /**
   * Un día contado desde hoy en el club. Con fechas fijas, la inscripción se cerraba sola el
   * día que el cierre quedaba atrás: el torneo tiene que estar siempre por delante.
   */
  const enDias = (dias: number) =>
    new Date(hoyEnElClub().getTime() + dias * 24 * 60 * 60 * 1000);
  const INICIO = enDias(14);
  /** El calendario se pide por año: desde el 18 de diciembre, el torneo cae en el que viene. */
  const ANIO = INICIO.getUTCFullYear();

  const DOMINIO = '@pago.ejemplo.cl';
  const CONTRASENA = 'una-contrasena-larga-2026';
  /**
   * Las dos llaves del freno: el formulario y la subida del comprobante.
   *
   * Todas las peticiones del test salen de la misma IP y comparten el contador. Que
   * haya que perdonarlas es, en sí, la prueba de que los dos frenos están puestos.
   */
  const LLAVES = ['inscripcion|127.0.0.1', 'comprobante|127.0.0.1'];

  let torneoId: number;
  let cuadroPagado: number;
  let cuartaId: number;

  /** Una imagen de verdad: el pipeline la reencodifica, así que tiene que serlo. */
  const unaImagen = () =>
    sharp({
      create: {
        width: 800,
        height: 600,
        channels: 3,
        background: { r: 10, g: 90, b: 200 },
      },
    })
      .jpeg()
      .toBuffer();

  const idDe = async (nombre: string) =>
    (await prisma.categoriaJuego.findUniqueOrThrow({ where: { nombre } })).id;

  /** Los datos del formulario, con un teléfono distinto en cada llamada. */
  const datos = (extra: Record<string, unknown> = {}) => ({
    ...CASILLA_MARCADA,
    nombre: 'Rodrigo',
    apellido: APELLIDO,
    telefono: `+56 9 7${Math.floor(Math.random() * 10_000_000)
      .toString()
      .padStart(7, '0')}`,
    procedencia: 'Club de Ñuñoa',
    email: 'rodrigo@ejemplo.cl',
    categoriaJuegoId: cuartaId,
    // **El medio de pago es obligatorio cuando el cuadro cobra**: sin él la
    // inscripción se rechaza y no queda fila. Webpay es el camino que no adjunta nada.
    medioPago: 'WEBPAY',
    ...extra,
  });

  const inscribirse = (extra: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post(`/api/torneos/${torneoId}/inscripcion`)
      .send(datos(extra));

  /**
   * El otro camino: el formulario viaja como multipart con la imagen adentro.
   *
   * Es un solo envío a propósito — ver `SPEC-torneos.md` § El pago no es un segundo
   * paso opcional.
   */
  const inscribirseTransfiriendo = (
    bytes: Buffer | null,
    extra: Record<string, unknown> = {},
  ) => {
    const envio = request(app.getHttpServer()).post(
      `/api/torneos/${torneoId}/inscripcion`,
    );

    for (const [campo, valor] of Object.entries(
      datos({ medioPago: 'TRANSFERENCIA', ...extra }),
    )) {
      envio.field(campo, String(valor));
    }

    return bytes
      ? envio.attach('comprobante', bytes, 'transferencia.jpg')
      : envio;
  };

  const subirComprobante = (token: string, bytes: Buffer) =>
    request(app.getHttpServer())
      .post(`/api/torneos/inscripciones/${token}/comprobante`)
      .attach('comprobante', bytes, 'transferencia.jpg');

  const limpiar = async () => {
    await prisma.torneo.deleteMany({
      where: { nombre: { startsWith: MARCA } },
    });
    await prisma.jugador.deleteMany({ where: { apellido: APELLIDO } });
  };

  const crearTorneo = async (montoInscripcionClp = 15000) => {
    return prisma.torneo.create({
      data: {
        nombre: `${MARCA} ${Date.now()}`,
        fechaInicio: INICIO,
        fechaFin: enDias(20),
        cierreInscripcion: enDias(7),
        cuadros: {
          create: {
            categoriaJuegoId: cuartaId,
            cupo: 8,
            montoInscripcionClp,
          },
        },
      },
      select: { id: true, cuadros: { select: { id: true } } },
    });
  };

  beforeAll(async () => {
    carpeta = await mkdtemp(join(tmpdir(), 'comprobantes-'));
    process.env.SUBIDAS_DIR = carpeta;

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');

    prisma = app.get(PrismaService);
    await sembrarCategoriasDeJuego(prisma);
    cuartaId = await idDe('4ª');

    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    for (const [sufijo, esAdmin] of [
      ['jefa', true],
      ['socio', false],
    ] as const) {
      await request(app.getHttpServer())
        .post('/api/auth/registro')
        .send({
          ...CASILLA_MARCADA,
          email: `${sufijo}${DOMINIO}`,
          contrasena: CONTRASENA,
          nombre: sufijo,
          apellido: 'De pago',
        })
        .expect(201);
      await prisma.usuario.update({
        where: { email: `${sufijo}${DOMINIO}` },
        data: { esAdmin },
      });
    }

    const entrar = async (sufijo: string) =>
      (
        (
          await request(app.getHttpServer())
            .post('/api/auth/login')
            .send({ email: `${sufijo}${DOMINIO}`, contrasena: CONTRASENA })
            .expect(204)
        ).headers['set-cookie'] as unknown as string[]
      )[0];

    cookieAdmin = await entrar('jefa');
    cookieSocio = await entrar('socio');
  });

  afterAll(async () => {
    await limpiar();
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    delete process.env.SUBIDAS_DIR;
    await rm(carpeta, { recursive: true, force: true });
    await app.close();
  });

  beforeEach(async () => {
    await limpiar();
    for (const llave of LLAVES) app.get(IntentosFallidos).perdonar(llave);

    const torneo = await crearTorneo();
    torneoId = torneo.id;
    cuadroPagado = torneo.cuadros[0].id;
  });

  it('**con monto, la inscripción nace pendiente de pago**', async () => {
    const respuesta = await inscribirse().expect(201);

    expect(respuesta.body).toMatchObject({
      estadoPago: EstadoPagoInscripcion.PENDIENTE,
      montoClp: 15000,
    });
  });

  it('**sin monto, la inscripción nace exenta y no pasa por pagos**', async () => {
    const gratis = await crearTorneo(0);
    const respuesta = await request(app.getHttpServer())
      .post(`/api/torneos/${gratis.id}/inscripcion`)
      .send({
        ...CASILLA_MARCADA,
        nombre: 'Gratis',
        apellido: APELLIDO,
        telefono: '+56 9 6666 5555',
        procedencia: 'Club',
        email: 'gratis@ejemplo.cl',
        categoriaJuegoId: cuartaId,
      })
      .expect(201);

    expect((respuesta.body as { estadoPago: string }).estadoPago).toBe(
      EstadoPagoInscripcion.EXENTA,
    );
  });

  describe('el pago se exige en el mismo envío', () => {
    /** Cuántas inscripciones tiene el cuadro. Cero es "no quedó nada escrito". */
    const cuantas = () =>
      prisma.inscripcionTorneo.count({
        where: { torneoCategoriaId: cuadroPagado },
      });

    it('**sin elegir cómo se paga, no hay inscripción**', async () => {
      // Era el agujero: la inscripción se creaba igual y el pago quedaba en un panel
      // que se podía cerrar. El cupo se llenaba con gente que nunca pagó.
      const respuesta = await inscribirse({ medioPago: undefined }).expect(400);

      expect((respuesta.body as { message: string }).message).toContain(
        'cómo vas a pagar',
      );
      expect(await cuantas()).toBe(0);
    });

    it('**transferir sin adjuntar el comprobante no inscribe a nadie**', async () => {
      const respuesta = await inscribirseTransfiriendo(null).expect(400);

      expect((respuesta.body as { message: string }).message).toContain(
        'comprobante',
      );
      expect(await cuantas()).toBe(0);
    });

    it('con el comprobante adjunto, la inscripción nace con su imagen', async () => {
      const respuesta = await inscribirseTransfiriendo(
        await unaImagen(),
      ).expect(201);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id: (respuesta.body as { id: number }).id },
      });
      expect(guardada.comprobanteRuta).toMatch(/^comprobantes\//);
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.PENDIENTE);
    });

    it('**un archivo que no es imagen no deja inscripción ni archivo**', async () => {
      // La imagen se procesa antes de escribir la inscripción: al revés, quien manda
      // basura se queda con el cupo tomado y sin comprobante que el club pueda mirar.
      await inscribirseTransfiriendo(
        Buffer.from('<?php system($_GET["c"]); ?>'),
      ).expect(400);

      expect(await cuantas()).toBe(0);
    });

    it('**un nombre de campo con corchetes se rechaza antes de leerlo**', async () => {
      // Por los corchetes entraba GHSA-535w-7cp7-47q4: `a[4294967294]` le hace armar a
      // multer un arreglo del largo máximo, y el campo siguiente lo recorre entero. La
      // web manda nombres planos, así que no hay corchete legítimo que perder.
      await inscribirseTransfiriendo(await unaImagen(), {
        'items[4294967294]': 'x',
      }).expect(400);

      expect(await cuantas()).toBe(0);
    });

    it('**un envío con más campos de los que tiene el formulario se rechaza**', async () => {
      // Cada campo puede pesar 1 MB y quedarse en memoria: sin tope, uno solo de estos
      // envíos llena la del servidor.
      const sobrantes = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`sobrante${i}`, 'x']),
      );

      await inscribirseTransfiriendo(await unaImagen(), sobrantes).expect(400);

      expect(await cuantas()).toBe(0);
    });

    it('**las franjas horarias sobreviven al multipart**', async () => {
      // En multipart todo campo es texto, así que las franjas viajan como JSON. Sin
      // leerlas de vuelta, quien transfiere pierde en silencio las horas en que no
      // puede jugar y T67 le programa un partido a esa hora.
      const respuesta = await inscribirseTransfiriendo(await unaImagen(), {
        restricciones: JSON.stringify([
          { diaSemana: 1, horaDesde: '09:00', horaHasta: '13:00' },
        ]),
      }).expect(201);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id: (respuesta.body as { id: number }).id },
        include: { restricciones: true },
      });
      expect(guardada.restricciones).toHaveLength(1);
      expect(guardada.restricciones[0].horaDesde).toBe('09:00');
    });

    it('un torneo gratis no pregunta cómo se paga', async () => {
      const gratis = await crearTorneo(0);

      await request(app.getHttpServer())
        .post(`/api/torneos/${gratis.id}/inscripcion`)
        .send({
          ...CASILLA_MARCADA,
          nombre: 'Gratis',
          apellido: APELLIDO,
          telefono: '+56 9 6666 4444',
          procedencia: 'Club',
          email: 'gratis@ejemplo.cl',
          categoriaJuegoId: cuartaId,
        })
        .expect(201);
    });
  });

  it('**un pendiente ocupa cupo**: el cupo se llena por orden de llegada, no de banco', async () => {
    // Al revés —contar solo los pagados— quien transfirió primero un viernes por la
    // tarde quedaría fuera porque su banco es más lento.
    const primera = await inscribirse().expect(201);

    const lista = await request(app.getHttpServer())
      .get(`/api/admin/cuadros/${cuadroPagado}/inscripciones`)
      .set('Cookie', cookieAdmin)
      .expect(200);

    expect((lista.body as { inscritos: unknown[] }).inscritos).toHaveLength(1);
    expect(primera.status).toBe(201);
  });

  /**
   * T327 (`SPEC-torneos.md` § Lista de espera sin cobro, E4 y LE1). **A quien queda en espera
   * no se le cobra**: si nunca se abre un cupo, el club tendría que devolverle la plata a mano.
   * Manda el servidor, no el formulario: lo que traiga el envío no se guarda.
   */
  describe('con la categoría llena no se cobra (T327)', () => {
    /** Las imágenes que hay en la carpeta de los comprobantes. */
    const comprobantesEnElDisco = () =>
      readdir(join(carpeta, 'comprobantes')).catch(() => [] as string[]);

    const enEspera = async (id: number) =>
      prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
        select: {
          estado: true,
          estadoPago: true,
          medioPago: true,
          comprobanteRuta: true,
        },
      });

    beforeEach(async () => {
      await prisma.torneoCategoria.update({
        where: { id: cuadroPagado },
        data: { cupo: 1 },
      });
      await inscribirse().expect(201);
    });

    it('**con Webpay queda en espera sin medio, y no se puede empezar a pagar**', async () => {
      const { id, token, estado } = (await inscribirse().expect(201)).body as {
        id: number;
        token: string;
        estado: string;
      };

      expect(estado).toBe('LISTA_ESPERA');
      expect(await enEspera(id)).toEqual({
        estado: 'LISTA_ESPERA',
        estadoPago: EstadoPagoInscripcion.PENDIENTE,
        medioPago: null,
        comprobanteRuta: null,
      });

      // Un formulario viejo, abierto antes del cambio, seguiría a la pasarela con la llave.
      await request(app.getHttpServer())
        .post(`/api/torneos/inscripciones/${token}/pago`)
        .send({})
        .expect(409);
      expect(
        await prisma.transaccion.count({
          where: { concepto: ConceptoPago.INSCRIPCION_TORNEO, conceptoId: id },
        }),
      ).toBe(0);
    });

    it('**con comprobante queda en espera y la imagen no se queda en el disco**', async () => {
      const antes = await comprobantesEnElDisco();

      const { id, token } = (
        await inscribirseTransfiriendo(await unaImagen()).expect(201)
      ).body as { id: number; token: string };

      expect(await enEspera(id)).toMatchObject({
        estado: 'LISTA_ESPERA',
        medioPago: null,
        comprobanteRuta: null,
      });
      expect(await comprobantesEnElDisco()).toEqual(antes);

      // Ni subiéndolo después por la llave: en espera no hay nada que revisar.
      await subirComprobante(token, await unaImagen()).expect(409);
      expect(await comprobantesEnElDisco()).toEqual(antes);
    });

    it('**sin decir cómo paga también entra a la lista**: el formulario ya no lo pregunta', async () => {
      const { id } = (await inscribirse({ medioPago: undefined }).expect(201))
        .body as { id: number };

      expect((await enEspera(id)).estado).toBe('LISTA_ESPERA');
    });

    it('**pero si queda lugar, sin medio de pago no hay inscripción**', async () => {
      // El formulario vio la categoría llena y alguien se retiró antes del envío: entraría
      // al cuadro sin haber elegido cómo pagar, y ocuparía el cupo sin que nadie la suelte.
      await prisma.torneoCategoria.update({
        where: { id: cuadroPagado },
        data: { cupo: 8 },
      });

      const respuesta = await inscribirse({ medioPago: undefined }).expect(400);

      expect((respuesta.body as { message: string }).message).toContain(
        'cómo vas a pagar',
      );
    });

    it('**en espera no es un pago por revisar**: ni en el índice del panel ni en la bandeja', async () => {
      // Nace pendiente y sin medio, como la que anota el admin para el mesón; pero no hay
      // nada que cobrarle, y contarla tapa los pagos que sí hay que mirar.
      const { id } = (await inscribirse().expect(201)).body as { id: number };

      const indice = (
        await request(app.getHttpServer())
          .get('/api/admin/torneos')
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as { id: number; pagosPorRevisar: number; enEspera: number }[];
      expect(indice.find((t) => t.id === torneoId)).toMatchObject({
        pagosPorRevisar: 0,
        enEspera: 1,
      });

      const bandeja = (
        await request(app.getHttpServer())
          .get('/api/admin/inscripciones/pendientes')
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as { id: number }[];
      expect(bandeja.map((fila) => fila.id)).not.toContain(id);
    });

    it('**el barrido de 15 minutos no borra a nadie en espera** (LE5)', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      // Como si hubiera elegido Webpay antes del cambio, y hace media hora.
      await prisma.inscripcionTorneo.update({
        where: { id },
        data: {
          medioPago: 'WEBPAY',
          inscritaEn: new Date(Date.now() - 30 * 60_000),
        },
      });

      await request(app.getHttpServer())
        .get(`/api/torneos/publicos?anio=${ANIO}`)
        .expect(200);

      expect(
        await prisma.inscripcionTorneo.findUnique({ where: { id } }),
      ).not.toBeNull();
    });
  });

  /**
   * **El que no paga no queda inscrito.**
   *
   * Lo encontró el club: eligiendo Webpay y **cerrando la ventana de pago**, la
   * inscripción se quedaba viva y ocupando cupo para siempre. La pasarela no avisa
   * cuando alguien cierra una pestaña, así que la única salida es el mismo barrido con
   * que `reservas` libera una cancha abandonada (`SPEC-pagos.md` § Expiración).
   */
  describe('la inscripción sin pagar no sobrevive', () => {
    const HACE_MEDIA_HORA = new Date(Date.now() - 30 * 60_000);

    /** Envejece la inscripción para que caiga fuera de la ventana del pago. */
    const envejecer = (id: number) =>
      prisma.inscripcionTorneo.update({
        where: { id },
        data: { inscritaEn: HACE_MEDIA_HORA },
      });

    /** Cualquier lectura del cuadro barre lo abandonado: acá, el calendario. */
    const mirarElCalendario = () =>
      request(app.getHttpServer())
        .get(`/api/torneos/publicos?anio=${ANIO}`)
        .expect(200);

    const sigueViva = async (id: number) =>
      (await prisma.inscripcionTorneo.findUnique({ where: { id } })) !== null;

    const aceptaciones = (id: number) =>
      prisma.consentimiento.count({
        where: { origen: 'TORNEO', referenciaId: id },
      });

    it('**cerrar la ventana de Webpay suelta el cupo**', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      await envejecer(id);
      expect(await aceptaciones(id)).toBe(1);

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(false);
      // Lo que aceptó se guarda mientras exista la inscripción (política, § 5).
      expect(await aceptaciones(id)).toBe(0);
    });

    it('el cupo vuelve a estar libre, que es el punto', async () => {
      // Con cupo 1, la abandonada llena la categoría: al soltarla, el calendario pasa de
      // «sin cupos» a «hay cupos». Con 0 de 1, el número no se publica (T374): `null`.
      await prisma.torneoCategoria.update({
        where: { id: cuadroPagado },
        data: { cupo: 1 },
      });
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      await envejecer(id);

      const calendario = (await mirarElCalendario()).body as {
        id: number;
        categorias: { cuposLibres: number | null; cupo: number }[];
      }[];
      const suyo = calendario.find((t) => t.id === torneoId);

      expect(suyo?.categorias[0].cuposLibres).toBeNull();
      expect(await sigueViva(id)).toBe(false);
    });

    it('**la de quien está pagando en este momento no se toca**', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      await envejecer(id);

      // Su transacción empezó **ahora**: la persona puede estar tecleando su tarjeta
      // en este segundo. Borrarla acá sería cobrarle por un cupo que le quitamos.
      //
      // La fila se escribe directo y no se pide por el endpoint de pago: lo que este
      // test comprueba es la regla del barrido, no el viaje a la pasarela, y hacerlo
      // por el endpoint ataría la suite al ambiente de integración de Transbank.
      await prisma.transaccion.create({
        data: {
          referencia: `pagando-${id}`,
          concepto: ConceptoPago.INSCRIPCION_TORNEO,
          conceptoId: id,
          montoClp: 15000,
          pasarela: 'doble',
        },
      });

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(true);
    });

    it('**pero la transacción que ya venció no la salva**', async () => {
      // Es el caso real: la persona apretó "pagar", cerró la ventana, y su transacción
      // quedó pendiente hasta que el barrido de los 15 minutos la expiró.
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      await envejecer(id);
      await prisma.transaccion.create({
        data: {
          referencia: `vencida-${id}`,
          concepto: ConceptoPago.INSCRIPCION_TORNEO,
          conceptoId: id,
          montoClp: 15000,
          pasarela: 'doble',
          creadaEn: HACE_MEDIA_HORA,
        },
      });

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(false);
    });

    it('**la transferencia con su comprobante no se toca**', async () => {
      // Ahí no hay pasarela ni ventana que expirar: hay una imagen esperando que el
      // admin la mire, y puede tardar días.
      const { id } = (
        await inscribirseTransfiriendo(await unaImagen()).expect(201)
      ).body as { id: number };
      await envejecer(id);

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(true);
      expect(await aceptaciones(id)).toBe(1);
    });

    it('**la que anotó el admin a mano no se toca**', async () => {
      // Es el jugador que va a pagar en efectivo en el mesón: no eligió medio de pago
      // y nadie más que el club va a resolver su inscripción.
      const jugador = await prisma.jugador.create({
        data: { nombre: 'Efectivo', apellido: APELLIDO, telefono: null },
      });
      const inscripcion = await request(app.getHttpServer())
        .post(`/api/admin/cuadros/${cuadroPagado}/inscripciones`)
        .set('Cookie', cookieAdmin)
        .send({ jugadorId: jugador.id })
        .expect(201);
      const { id } = inscripcion.body as { id: number };
      await envejecer(id);

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(true);
    });

    it('**apretar "Anular compra" en Webpay suelta el cupo en el acto**', async () => {
      // Es el único abandono que la pasarela avisa: vuelve sin `token_ws` y con
      // `TBK_ORDEN_COMPRA`. No hay por qué hacerle esperar los 15 minutos al cupo, y
      // la pantalla le dice a la persona que no quedó inscrita — así que es verdad.
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      const referencia = `anulada-${id}`;
      await prisma.transaccion.create({
        data: {
          referencia,
          concepto: ConceptoPago.INSCRIPCION_TORNEO,
          conceptoId: id,
          montoClp: 15000,
          pasarela: 'doble',
        },
      });

      // **Sin envejecerla**: el punto es que no espera la ventana del pago.
      await request(app.getHttpServer())
        .get(
          `/api/torneos/inscripciones/retorno?TBK_TOKEN=abc&TBK_ORDEN_COMPRA=${referencia}`,
        )
        .expect(302);

      expect(await sigueViva(id)).toBe(false);
      expect(await aceptaciones(id)).toBe(0);
    });

    it('**volver desde la pantalla de error de Webpay suelta el cupo, sin confirmar nada**', async () => {
      // Llegan `token_ws` **y** `TBK_TOKEN`: el formulario de Webpay falló y la persona
      // volvió al sitio. Para Transbank es un pago inválido, que no se confirma. Acá la
      // pasarela es la de integración: si la vuelta confirmara, le preguntaría por un
      // token que Transbank no conoce y la persona vería un 500.
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      const referencia = `error-${id}`;
      await prisma.transaccion.create({
        data: {
          referencia,
          concepto: ConceptoPago.INSCRIPCION_TORNEO,
          conceptoId: id,
          montoClp: 15000,
          pasarela: 'webpay',
          tokenPasarela: `token-error-${id}`,
        },
      });

      const vuelta = await request(app.getHttpServer())
        .get(
          `/api/torneos/inscripciones/retorno?token_ws=token-error-${id}` +
            `&TBK_TOKEN=token-error-${id}&TBK_ORDEN_COMPRA=${referencia}`,
        )
        .expect(302);

      expect(vuelta.headers.location).toContain('pago=anulado');
      expect(await sigueViva(id)).toBe(false);
    });

    it('una referencia inventada no borra la inscripción de nadie', async () => {
      // El parámetro lo escribe quien vuelve del navegador, así que es dato hostil: la
      // referencia son 26 caracteres de un UUID y no se adivina, pero el camino borra
      // filas y tiene que estar probado.
      const { id } = (await inscribirse().expect(201)).body as { id: number };

      await request(app.getHttpServer())
        .get('/api/torneos/inscripciones/retorno?TBK_ORDEN_COMPRA=no-existe')
        .expect(302);

      expect(await sigueViva(id)).toBe(true);
    });

    /**
     * **Volver atrás desde Webpay no es cerrar la pestaña: la persona vuelve a estar
     * en nuestra página.**
     *
     * Con solo el barrido, apretar "atrás" en el navegador dejaba el cupo tomado hasta
     * quince minutos —y, peor, dejaba a esa persona **sin poder volver a inscribirse**,
     * porque su propia inscripción fantasma le contestaba "ya estás inscrito"—.
     */
    describe('volver atrás sin pagar', () => {
      const soltar = (token: string) =>
        request(app.getHttpServer()).post(
          `/api/torneos/inscripciones/${token}/soltar`,
        );

      it('**suelta el cupo en el acto, sin esperar la ventana**', async () => {
        const { id, token } = (await inscribirse().expect(201)).body as {
          id: number;
          token: string;
        };
        // Con su transacción abierta, que es lo que protege del barrido: la persona
        // apretó "pagar" y la pasarela le abrió el formulario.
        await prisma.transaccion.create({
          data: {
            referencia: `atras-${id}`,
            concepto: ConceptoPago.INSCRIPCION_TORNEO,
            conceptoId: id,
            montoClp: 15000,
            pasarela: 'doble',
          },
        });

        const respuesta = await soltar(token).expect(201);

        expect((respuesta.body as { soltada: boolean }).soltada).toBe(true);
        expect(await sigueViva(id)).toBe(false);
      });

      it('**y la deja volver a inscribirse enseguida**', async () => {
        // Es el daño que no se veía: sin soltar, su propia inscripción sin pagar le
        // contestaba "ya estás inscrito" y la dejaba afuera un cuarto de hora.
        const suyos = { nombre: 'Vuelve', telefono: '+56 9 3131 3131' };
        const { token } = (await inscribirse(suyos).expect(201)).body as {
          token: string;
        };

        await soltar(token).expect(201);

        await inscribirse(suyos).expect(201);
      });

      it('no suelta una que ya está pagada', async () => {
        const { id, token } = (await inscribirse().expect(201)).body as {
          id: number;
          token: string;
        };
        await prisma.inscripcionTorneo.update({
          where: { id },
          data: { estadoPago: EstadoPagoInscripcion.PAGADA },
        });

        const respuesta = await soltar(token).expect(201);

        expect((respuesta.body as { soltada: boolean }).soltada).toBe(false);
        expect(await sigueViva(id)).toBe(true);
        expect(await aceptaciones(id)).toBe(1);
      });

      it('no suelta la transferencia de nadie', async () => {
        const { id, token } = (
          await inscribirseTransfiriendo(await unaImagen()).expect(201)
        ).body as { id: number; token: string };

        await soltar(token).expect(201);

        expect(await sigueViva(id)).toBe(true);
        expect(await aceptaciones(id)).toBe(1);
      });

      it('**soltar el cupo devuelve la cuota del freno**', async () => {
        // Sin esto, el flujo que este arreglo inventó —vuelves atrás, se suelta el
        // cupo, te inscribes de nuevo— chocaba contra el limitador a la quinta vuelta
        // y le decía a la persona que esperara quince minutos. El freno cuenta cupos
        // retenidos: el que se soltó ya no retiene nada.
        const tokens: string[] = [];

        for (let i = 0; i < FALLOS_TOLERADOS; i += 1) {
          const { token } = (await inscribirse().expect(201)).body as {
            token: string;
          };
          tokens.push(token);
        }

        // Con la cuota agotada, el siguiente rebota.
        await inscribirse().expect(429);

        await soltar(tokens[0]).expect(201);

        await inscribirse().expect(201);
      });

      it('**un token inventado no borra nada y no dice si existía**', async () => {
        // Responde igual que el que ya estaba pagado: quien prueba llaves ajenas no
        // tiene por qué enterarse de si acertó.
        const respuesta = await soltar(
          '11111111-2222-3333-4444-555555555555',
        ).expect(201);

        expect((respuesta.body as { soltada: boolean }).soltada).toBe(false);
      });
    });

    it('la ya pagada tampoco, por si hiciera falta decirlo', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };
      await prisma.inscripcionTorneo.update({
        where: { id },
        data: {
          inscritaEn: HACE_MEDIA_HORA,
          estadoPago: EstadoPagoInscripcion.PAGADA,
        },
      });

      await mirarElCalendario();

      expect(await sigueViva(id)).toBe(true);
    });
  });

  /**
   * **El pago se ve en la lista del cuadro, que es donde el club mira a su gente.**
   *
   * Hasta acá vivía en una bandeja aparte: mirando a un inscrito no se sabía si había
   * pagado, y mirando la bandeja no se sabía en qué cuadro estaba.
   */
  describe('la lista del cuadro dice cómo va cada pago', () => {
    interface Fila {
      id: number;
      jugador: string;
      estadoPago: string;
      medioPago: string | null;
      tieneComprobante: boolean;
      telefono: string | null;
    }

    const lista = async () => {
      const respuesta = await request(app.getHttpServer())
        .get(`/api/admin/cuadros/${cuadroPagado}/inscripciones`)
        .set('Cookie', cookieAdmin)
        .expect(200);

      return respuesta.body as {
        montoClp: number;
        inscritos: Fila[];
      };
    };

    it('**el estado de pago viene por inscrito**', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };

      const suya = (await lista()).inscritos.find((f) => f.id === id);

      expect(suya).toMatchObject({
        estadoPago: EstadoPagoInscripcion.PENDIENTE,
        medioPago: 'WEBPAY',
        tieneComprobante: false,
      });
    });

    it('**dice si hay un comprobante que mirar**, que es la lista de trabajo', async () => {
      // Es la diferencia que la pantalla necesita: "subió algo y espera que lo mires"
      // no es lo mismo que "eligió Webpay y todavía no paga", aunque las dos sean
      // PENDIENTE en la base.
      const { id } = (
        await inscribirseTransfiriendo(await unaImagen()).expect(201)
      ).body as { id: number };

      const suya = (await lista()).inscritos.find((f) => f.id === id);

      expect(suya).toMatchObject({
        medioPago: 'TRANSFERENCIA',
        tieneComprobante: true,
      });
    });

    it('trae el monto del cuadro, para no tener que pedirlo aparte', async () => {
      await inscribirse().expect(201);

      expect((await lista()).montoClp).toBe(15000);
    });

    it('**y el teléfono, que es a quien hay que llamar si el comprobante no cuadra**', async () => {
      const { id } = (await inscribirse().expect(201)).body as { id: number };

      const suya = (await lista()).inscritos.find((f) => f.id === id);

      expect(suya?.telefono).toMatch(/^569\d+$/);
    });

    it('**la ruta del comprobante nunca sale en la respuesta**', async () => {
      // Es una ruta del disco del servidor: la imagen se pide por su endpoint, que
      // vive detrás del guard, y el cliente no tiene por qué saber dónde está.
      await inscribirseTransfiriendo(await unaImagen()).expect(201);

      expect(JSON.stringify(await lista())).not.toContain('comprobantes/');
    });
  });

  /**
   * **El índice del panel dice dónde hay trabajo.**
   *
   * Con la bandeja de pagos fuera, es lo único que impide entrar a los tres torneos
   * abiertos para descubrir que solo uno tenía algo por revisar.
   */
  describe('el listado de torneos trae el panorama', () => {
    const listado = async () => {
      const respuesta = await request(app.getHttpServer())
        .get('/api/admin/torneos')
        .set('Cookie', cookieAdmin)
        .expect(200);

      return (
        respuesta.body as {
          id: number;
          pagosPorRevisar: number;
          enEspera: number;
        }[]
      ).find((t) => t.id === torneoId);
    };

    it('**cuenta los pagos que esperan que alguien los mire**', async () => {
      await inscribirseTransfiriendo(await unaImagen()).expect(201);
      // Este eligió Webpay y no pagó: no es trabajo de nadie, se suelta solo.
      await inscribirse().expect(201);

      expect((await listado())?.pagosPorRevisar).toBe(1);
    });

    it('**y cuenta al que anotó el admin**, que también espera una decisión', async () => {
      // Es el del mesón: pendiente, sin comprobante y sin medio. No se suelta solo
      // —solo lo hace el que eligió Webpay— así que alguien tiene que cobrarle, y sin
      // contarlo acá el índice decía "0 por revisar" mientras dos personas debían.
      const jugador = await prisma.jugador.create({
        data: { nombre: 'Debe', apellido: APELLIDO, telefono: null },
      });
      await request(app.getHttpServer())
        .post(`/api/admin/cuadros/${cuadroPagado}/inscripciones`)
        .set('Cookie', cookieAdmin)
        .send({ jugadorId: jugador.id })
        .expect(201);

      expect((await listado())?.pagosPorRevisar).toBe(1);
    });

    it('cuenta a los que esperan un lugar', async () => {
      expect((await listado())?.enEspera).toBe(0);
    });
  });

  /**
   * **Al que anota el admin también hay que poder cobrarle.**
   *
   * Su inscripción nace pendiente, sin comprobante y sin medio de pago —es el que llega
   * al mesón—, y hasta acá no había forma de decir cómo pagó ni de marcarla pagada: la
   * bandeja vieja sí podía, y el rediseño ató las acciones al comprobante.
   */
  describe('el pago que resuelve el admin', () => {
    /** Como lo hace el panel: sin medio de pago y sin comprobante. */
    const anotadoEnElMeson = async () => {
      const jugador = await prisma.jugador.create({
        data: { nombre: 'Paga', apellido: APELLIDO, telefono: null },
      });
      const inscripcion = await request(app.getHttpServer())
        .post(`/api/admin/cuadros/${cuadroPagado}/inscripciones`)
        .set('Cookie', cookieAdmin)
        .send({ jugadorId: jugador.id })
        .expect(201);

      return (inscripcion.body as { id: number }).id;
    };

    const aprobar = (id: number, cuerpo: Record<string, unknown> = {}) =>
      request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/aprobar`)
        .set('Cookie', cookieAdmin)
        .send(cuerpo);

    const adjuntar = (id: number, bytes: Buffer, cookie = cookieAdmin) =>
      request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/comprobante`)
        .set('Cookie', cookie)
        .attach('comprobante', bytes, 'transferencia.jpg');

    it('**nace pendiente y sin medio de pago**, que es el caso a resolver', async () => {
      const id = await anotadoEnElMeson();

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.PENDIENTE);
      expect(guardada.medioPago).toBeNull();
    });

    it('**el admin la marca pagada y deja dicho cómo se pagó**', async () => {
      const id = await anotadoEnElMeson();

      await aprobar(id, { medioPago: 'EFECTIVO' }).expect(200);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.PAGADA);
      expect(guardada.medioPago).toBe('EFECTIVO');
    });

    it('sin decir el medio, la aprueba igual y no inventa uno', async () => {
      const id = await anotadoEnElMeson();

      await aprobar(id).expect(200);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.PAGADA);
      expect(guardada.medioPago).toBeNull();
    });

    it('un medio inventado se rechaza', async () => {
      const id = await anotadoEnElMeson();

      await aprobar(id, { medioPago: 'TRUEQUE' }).expect(400);
    });

    it('**el admin puede adjuntar el comprobante por el jugador**', async () => {
      // El que manda su transferencia por WhatsApp: el club la guarda como respaldo,
      // y hasta acá solo se podía subir desde la pantalla pública, con un token que el
      // panel no tiene.
      const id = await anotadoEnElMeson();

      await adjuntar(id, await unaImagen()).expect(201);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.comprobanteRuta).toMatch(/^comprobantes\//);
    });

    it('sobre una ya pagada no se adjunta nada', async () => {
      const id = await anotadoEnElMeson();
      await aprobar(id, { medioPago: 'EFECTIVO' }).expect(200);

      await adjuntar(id, await unaImagen()).expect(409);
    });

    it('**y esto no lo abre a cualquiera**', async () => {
      const id = await anotadoEnElMeson();

      await adjuntar(id, await unaImagen(), cookieSocio).expect(403);
    });
  });

  describe('el comprobante de transferencia', () => {
    const conComprobante = async () => {
      const inscripcion = (await inscribirse().expect(201)).body as {
        id: number;
        token: string;
      };
      await subirComprobante(inscripcion.token, await unaImagen()).expect(201);

      return inscripcion;
    };

    it('se sube y queda enganchado a la inscripción', async () => {
      const { id } = await conComprobante();

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.comprobanteRuta).toMatch(/^comprobantes\//);
    });

    it('**un archivo que no es imagen se rechaza**', async () => {
      const inscripcion = (await inscribirse().expect(201)).body as {
        token: string;
      };

      await subirComprobante(
        inscripcion.token,
        Buffer.from('<?php system($_GET["c"]); ?>'),
      ).expect(400);
    });

    it('**el segundo comprobante reemplaza al primero**', async () => {
      // Sin esto, una inscripción es un buzón de subida ilimitado en un endpoint sin
      // sesión: el cobro, que es la defensa del formulario público, no cubre este
      // camino porque acá no hay pasarela que cobre.
      const { id, token } = await conComprobante();
      const primera = (
        await prisma.inscripcionTorneo.findUniqueOrThrow({ where: { id } })
      ).comprobanteRuta;

      await subirComprobante(token, await unaImagen()).expect(201);

      const segunda = (
        await prisma.inscripcionTorneo.findUniqueOrThrow({ where: { id } })
      ).comprobanteRuta;
      expect(segunda).not.toBe(primera);

      // **Y el archivo viejo se fue del disco**, que es la mitad que importa: sin esto
      // "reemplazar" sería "acumular", y el buzón seguiría abierto. Comprobar solo que
      // la ruta cambió deja pasar exactamente ese defecto — verificado por mutación.
      await expect(stat(join(carpeta, primera!))).rejects.toThrow();
      await expect(stat(join(carpeta, segunda!))).resolves.toBeDefined();
    });

    it('no se acepta sobre una inscripción ya resuelta', async () => {
      const { id, token } = await conComprobante();
      await request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/aprobar`)
        .set('Cookie', cookieAdmin)
        .expect(200);

      await subirComprobante(token, await unaImagen()).expect(409);
    });

    it('no se acepta sobre una inscripción gratis', async () => {
      const gratis = await crearTorneo(0);
      const inscripcion = (
        await request(app.getHttpServer())
          .post(`/api/torneos/${gratis.id}/inscripcion`)
          .send({
            ...CASILLA_MARCADA,
            nombre: 'Gratis',
            apellido: APELLIDO,
            telefono: '+56 9 4444 3333',
            procedencia: 'Club',
            email: 'gratis@ejemplo.cl',
            categoriaJuegoId: cuartaId,
          })
          .expect(201)
      ).body as { token: string };

      await subirComprobante(inscripcion.token, await unaImagen()).expect(409);
    });

    it('**el comprobante se sirve solo al admin**', async () => {
      // Lleva el nombre, el banco y el número de cuenta de una persona: es dato del
      // club, no del sitio público. Dos carpetas con dos reglas.
      const { id } = await conComprobante();

      await request(app.getHttpServer())
        .get(`/api/admin/inscripciones/${id}/comprobante`)
        .expect(401);
      await request(app.getHttpServer())
        .get(`/api/admin/inscripciones/${id}/comprobante`)
        .set('Cookie', cookieSocio)
        .expect(403);
      await request(app.getHttpServer())
        .get(`/api/admin/inscripciones/${id}/comprobante`)
        .set('Cookie', cookieAdmin)
        .expect(200);
    });

    it('**la llave es lo que protege el comprobante de otro**', async () => {
      // Los ids son correlativos. Sin la llave, un desconocido pisaba la transferencia
      // real de alguien y conseguía que el club se la rechazara —y rechazar libera el
      // cupo, así que además lo dejaba fuera del torneo—. Lo destapó una sonda.
      const { id, token } = await conComprobante();
      const buena = (
        await prisma.inscripcionTorneo.findUniqueOrThrow({ where: { id } })
      ).comprobanteRuta;

      await subirComprobante('no-es-la-llave', await unaImagen()).expect(404);
      await subirComprobante(String(id), await unaImagen()).expect(404);

      expect(
        (await prisma.inscripcionTorneo.findUniqueOrThrow({ where: { id } }))
          .comprobanteRuta,
      ).toBe(buena);
      expect(token).not.toBe(String(id));
    });

    it('aparece en la bandeja del admin, con a quién llamar', async () => {
      await conComprobante();

      const bandeja = (
        await request(app.getHttpServer())
          .get('/api/admin/inscripciones/pendientes')
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as { telefono: string | null; montoClp: number }[];

      expect(bandeja.length).toBeGreaterThan(0);
      expect(bandeja[0].telefono).toBeTruthy();
      expect(bandeja[0].montoClp).toBe(15000);
    });
  });

  describe('el admin resuelve', () => {
    const pendiente = async () => {
      const inscripcion = (await inscribirse().expect(201)).body as {
        id: number;
      };

      return inscripcion.id;
    };

    it('aprobar la deja pagada y dentro del cuadro', async () => {
      const id = await pendiente();

      await request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/aprobar`)
        .set('Cookie', cookieAdmin)
        .expect(200);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.PAGADA);
      expect(guardada.estado).toBe('INSCRITA');
    });

    it('**rechazar libera el cupo**', async () => {
      const id = await pendiente();

      await request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/rechazar`)
        .set('Cookie', cookieAdmin)
        .send({ motivo: 'El comprobante es de otro monto' })
        .expect(200);

      const guardada = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id },
      });
      expect(guardada.estadoPago).toBe(EstadoPagoInscripcion.RECHAZADA);
      // Sale del cuadro: dejarla dentro sin pagar es un cupo ocupado por alguien que
      // no va a jugar.
      expect(guardada.estado).toBe('RETIRADA');
    });

    it('rechazar sin motivo se rechaza: el club se lo va a decir por teléfono', async () => {
      const id = await pendiente();

      await request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/rechazar`)
        .set('Cookie', cookieAdmin)
        .send({ motivo: '' })
        .expect(400);
    });

    it('**dos admins no resuelven la misma fila dos veces**', async () => {
      const id = await pendiente();

      const [una, otra] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/admin/inscripciones/${id}/aprobar`)
          .set('Cookie', cookieAdmin),
        request(app.getHttpServer())
          .post(`/api/admin/inscripciones/${id}/rechazar`)
          .set('Cookie', cookieAdmin)
          .send({ motivo: 'No cuadra' }),
      ]);

      expect([una.status, otra.status].sort()).toEqual([200, 409]);
    });

    it('solo el admin toca la bandeja', async () => {
      await request(app.getHttpServer())
        .get('/api/admin/inscripciones/pendientes')
        .set('Cookie', cookieSocio)
        .expect(403);
    });
  });

  it('**la vuelta de Webpay existe y no se queda en un 404**', async () => {
    // Faltaba: `iniciar` apuntaba a esta ruta y la ruta no existía. La persona pagaba,
    // volvía a un 404 y su inscripción se quedaba pendiente hasta que la transacción
    // expiraba sola. Plata cobrada sin que el club supiera que se pagó.
    const anulado = await request(app.getHttpServer())
      .get('/api/torneos/inscripciones/retorno')
      .expect(302);

    expect(anulado.headers.location).toContain('pago=anulado');
  });

  it('**si el club ya la había aprobado, el pago en línea queda para revisión, y el resultado lo dice** (T442)', async () => {
    const { id, token } = (await inscribirse().expect(201)).body as {
      id: number;
      token: string;
    };
    await request(app.getHttpServer())
      .post(`/api/torneos/inscripciones/${token}/pago`)
      .expect(201);
    const { tokenPasarela } = await prisma.transaccion.findFirstOrThrow({
      where: { concepto: 'INSCRIPCION_TORNEO', conceptoId: id },
      orderBy: { id: 'desc' },
    });
    await prisma.inscripcionTorneo.update({
      where: { id },
      data: { estadoPago: EstadoPagoInscripcion.PAGADA },
    });

    expect(
      await app.get(PagoDeInscripcion).confirmar(tokenPasarela!),
    ).toMatchObject({ estado: 'AUTORIZADA', requiereRevision: true });
  });

  it('**volver con un pago viejo no suelta el cupo si hay otro en curso** (T446)', async () => {
    const { id, token } = (await inscribirse().expect(201)).body as {
      id: number;
      token: string;
    };
    const pagar = () =>
      request(app.getHttpServer())
        .post(`/api/torneos/inscripciones/${token}/pago`)
        .expect(201);
    await pagar();
    const viejo = await prisma.transaccion.findFirstOrThrow({
      where: { concepto: 'INSCRIPCION_TORNEO', conceptoId: id },
    });
    await prisma.transaccion.update({
      where: { id: viejo.id },
      data: { estado: 'EXPIRADA' },
    });
    await pagar();

    await app.get(PagoDeInscripcion).confirmar(viejo.tokenPasarela!);

    expect(await prisma.inscripcionTorneo.count({ where: { id } })).toBe(1);
  });

  it('iniciar el pago exige la llave, no el número', async () => {
    const inscripcion = (await inscribirse().expect(201)).body as {
      id: number;
      token: string;
    };

    await request(app.getHttpServer())
      .post(`/api/torneos/inscripciones/${inscripcion.id}/pago`)
      .expect(404);

    // Con la llave sí llega al puerto de pagos. En este entorno la pasarela es el
    // doble, así que responde; lo que importa acá es que no se rechace por la llave.
    const conLlave = await request(app.getHttpServer()).post(
      `/api/torneos/inscripciones/${inscripcion.token}/pago`,
    );
    expect(conLlave.status).not.toBe(404);
  });

  it('**armar el cuadro con un pago pendiente se rechaza, y lo dice**', async () => {
    await inscribirse().expect(201);
    await inscribirse().expect(201);

    const respuesta = await request(app.getHttpServer())
      .post(`/api/admin/cuadros/${cuadroPagado}/armar`)
      .set('Cookie', cookieAdmin)
      .expect(409);

    expect((respuesta.body as { message: string }).message).toContain(
      'sin confirmar',
    );
  });

  it('con los pagos aprobados, el cuadro se arma', async () => {
    const ids = [
      ((await inscribirse().expect(201)).body as { id: number }).id,
      ((await inscribirse().expect(201)).body as { id: number }).id,
    ];

    for (const id of ids) {
      await request(app.getHttpServer())
        .post(`/api/admin/inscripciones/${id}/aprobar`)
        .set('Cookie', cookieAdmin)
        .expect(200);
    }

    await request(app.getHttpServer())
      .post(`/api/admin/cuadros/${cuadroPagado}/armar`)
      .set('Cookie', cookieAdmin)
      .expect(201);
  });
});
