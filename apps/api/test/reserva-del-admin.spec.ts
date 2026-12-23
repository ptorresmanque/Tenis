import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { comoFechaCivil, hoyEnElClub } from '../src/comun/tiempo';
import {
  EstadoReserva,
  EstadoSocio,
  Superficie,
} from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReservaDelAdminService } from '../src/reservas/reserva-del-admin.service';
import { ReservasService } from '../src/reservas/reservas.service';
import { CASILLA_MARCADA } from './casilla';

/**
 * T6.3: la hora que toma el club por teléfono o en el mesón.
 *
 * Lo que se prueba: que **la reserva del admin no es una puerta de atrás**. Pasa por
 * las mismas reglas de cupo que la del socio (decisión § 5.2 del plan), así que el
 * club no puede regalarle a un socio una segunda hora del día sin enterarse, y el
 * panel muestra el cupo antes de que alguien decida por teléfono.
 */
describe('POST /api/admin/reservas y GET /api/admin/reservas/cupo/:socioId', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let canchaId: number;
  let socioId: number;
  let cookieAdmin: string;
  let bloques: { inicio: string; fin: string }[];

  const NOMBRE_CANCHA = 'Cancha mesón';
  const DOMINIO = '@meson.ejemplo.cl';
  const CONTRASENA = 'una-contrasena-larga-2026';

  const enTresDias = () =>
    new Date(hoyEnElClub().getTime() + 3 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

  /** Al día por un año desde hoy: con una fecha fija, el socio caía en mora al pasar la gracia. */
  const AL_DIA_HASTA = new Date(
    hoyEnElClub().getTime() + 365 * 24 * 60 * 60 * 1000,
  );

  const crearCuenta = async (sufijo: string, esAdmin = false) => {
    await request(app.getHttpServer())
      .post('/api/auth/registro')
      .send({
        ...CASILLA_MARCADA,
        email: `${sufijo}${DOMINIO}`,
        contrasena: CONTRASENA,
        nombre: `Persona ${sufijo}`,
        apellido: 'Del mesón',
      });

    const usuario = await prisma.usuario.update({
      where: { email: `${sufijo}${DOMINIO}` },
      data: { esAdmin },
      select: { id: true },
    });

    return usuario.id;
  };

  const entrar = async (sufijo: string) => {
    const respuesta = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: `${sufijo}${DOMINIO}`, contrasena: CONTRASENA });

    return (respuesta.headers['set-cookie'] as unknown as string[])[0];
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.cancha.deleteMany({
      where: { nombre: { startsWith: NOMBRE_CANCHA } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await app.close();
  });

  beforeEach(async () => {
    await prisma.cancha.deleteMany({
      where: { nombre: { startsWith: NOMBRE_CANCHA } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });

    const cancha = await prisma.cancha.create({
      data: {
        nombre: NOMBRE_CANCHA,
        superficie: Superficie.CEMENTO,
        techada: false,
        iluminacion: true,
        activa: true,
        // Todos los días, para que el bloque de dentro de tres días exista sin
        // depender de qué día es hoy.
        horarios: {
          create: [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({
            diaSemana,
            horaApertura: '08:00',
            horaCierre: '22:00',
          })),
        },
        franjas: {
          create: {
            horaDesde: '08:00',
            horaHasta: '22:00',
            montoClp: 12000,
            vigenteDesde: new Date('2026-01-01'),
          },
        },
      },
      select: { id: true },
    });

    canchaId = cancha.id;

    const usuarioSocio = await crearCuenta('socio');
    const socio = await prisma.socio.create({
      data: {
        usuarioId: usuarioSocio,
        numeroSocio: `MESON-${Date.now()}`,
        estado: EstadoSocio.ACTIVO,
        fechaIngreso: new Date('2026-01-01'),
        alDiaHasta: AL_DIA_HASTA,
      },
      select: { id: true },
    });
    socioId = socio.id;

    await crearCuenta('admin', true);
    cookieAdmin = await entrar('admin');

    const grilla = await request(app.getHttpServer()).get(
      `/api/disponibilidad?cancha=${canchaId}&fecha=${enTresDias()}`,
    );
    bloques = grilla.body as { inicio: string; fin: string }[];
  });

  it('el club puede tomar una hora a nombre de un visitante, ya confirmada', async () => {
    // Sin pasarela: el cobro pasa en el mesón. Es el único camino en que una reserva
    // de no-socio nace confirmada sin transacción detrás.
    const respuesta = await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[0].inicio,
        nombre: 'Quien llamó por teléfono',
        telefono: '+56911112222',
      })
      .expect(201);

    const guardada = await prisma.reserva.findUniqueOrThrow({
      where: { id: (respuesta.body as { id: number }).id },
      select: { estado: true, socioId: true, nombre: true },
    });

    expect(guardada).toMatchObject({
      estado: EstadoReserva.CONFIRMADA,
      socioId: null,
      nombre: 'Quien llamó por teléfono',
    });
  });

  it('a nombre de un socio, la reserva queda con su ficha', async () => {
    const respuesta = await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[0].inicio,
        socioId,
        acompanantes: [{ nombre: 'Invitado del mesón' }],
      });

    expect(respuesta.status).toBe(201);

    const guardada = await prisma.reserva.findUniqueOrThrow({
      where: { id: (respuesta.body as { id: number }).id },
      select: { socioId: true, estado: true },
    });

    expect(guardada).toEqual({
      socioId,
      estado: EstadoReserva.CONFIRMADA,
    });
  });

  it('**un socio acompañante, por su número, queda como socio y no gasta reserva con invitados** (T388)', async () => {
    // Es como lo manda el panel desde T388, igual que el sitio. Antes, «Con quién juega» del
    // mesón mandaba a cualquiera como `{ nombre }`, y un socio contaba como invitado.
    const usuarioAna = await crearCuenta('ana');
    const ana = await prisma.socio.create({
      data: {
        usuarioId: usuarioAna,
        numeroSocio: `MESON-ANA-${Date.now()}`,
        estado: EstadoSocio.ACTIVO,
        fechaIngreso: new Date('2026-01-01'),
        alDiaHasta: AL_DIA_HASTA,
      },
      select: { id: true, numeroSocio: true },
    });

    const respuesta = await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[0].inicio,
        socioId,
        acompanantes: [{ numeroSocio: ana.numeroSocio }],
      })
      .expect(201);

    const guardada = await prisma.reserva.findUniqueOrThrow({
      where: { id: (respuesta.body as { id: number }).id },
      select: { acompanantes: { select: { socioId: true, nombre: true } } },
    });
    expect(guardada.acompanantes).toEqual([{ socioId: ana.id, nombre: null }]);

    const cupo = await request(app.getHttpServer())
      .get(`/api/admin/reservas/cupo/${socioId}?fecha=${enTresDias()}`)
      .set('Cookie', cookieAdmin)
      .expect(200);
    expect(cupo.body).toMatchObject({ reservasConInvitadosDelMes: 0 });
  });

  describe('la duración (T85)', () => {
    const NOVENTA_MIN = 90 * 60 * 1000;
    const minutosDe = async (id: number) => {
      const { inicio, fin } = await prisma.reserva.findUniqueOrThrow({
        where: { id },
        select: { inicio: true, fin: true },
      });

      return fin.getTime() - inicio.getTime();
    };

    it('**el mesón toma 1 hora y media para un visitante, aunque la franja no la venda en línea**', async () => {
      // La franja de este spec no tiene precio de 1 hora y media: en línea no se vende,
      // pero el mesón cobra en el mostrador y no hay pasarela que lo impida.
      const respuesta = await request(app.getHttpServer())
        .post('/api/admin/reservas')
        .set('Cookie', cookieAdmin)
        .send({
          canchaId,
          inicio: bloques[0].inicio,
          duracionMin: 90,
          nombre: 'Quien llegó al mesón',
        });

      expect(respuesta.status).toBe(201);
      expect(await minutosDe((respuesta.body as { id: number }).id)).toBe(
        NOVENTA_MIN,
      );
    });

    it('y a nombre de un socio', async () => {
      const respuesta = await request(app.getHttpServer())
        .post('/api/admin/reservas')
        .set('Cookie', cookieAdmin)
        .send({
          canchaId,
          inicio: bloques[0].inicio,
          duracionMin: 90,
          socioId,
          acompanantes: [{ nombre: 'Invitado del mesón' }],
        });

      expect(respuesta.status).toBe(201);
      expect(await minutosDe((respuesta.body as { id: number }).id)).toBe(
        NOVENTA_MIN,
      );
    });

    it('una duración que no es 60 ni 90 responde 400 y no anota nada', async () => {
      await request(app.getHttpServer())
        .post('/api/admin/reservas')
        .set('Cookie', cookieAdmin)
        .send({
          canchaId,
          inicio: bloques[0].inicio,
          duracionMin: 45,
          nombre: 'Quien llegó al mesón',
        })
        .expect(400);

      expect(await prisma.reserva.count({ where: { canchaId } })).toBe(0);
    });
  });

  it('**consume el cupo del socio, igual que si reservara él**', async () => {
    // La decisión de § 5.2. Si el mesón pudiera saltarse el cupo, el socio
    // descubriría que perdió su hora del día por una reserva que no pidió.
    await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[0].inicio,
        socioId,
        acompanantes: [{ nombre: 'Invitado del mesón' }],
      })
      .expect(201);

    const segunda = await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[2].inicio,
        socioId,
        acompanantes: [{ nombre: 'Otro invitado' }],
      })
      .expect(409);

    expect((segunda.body as { motivo: string }).motivo).toBe('CUPO_DIARIO');
  });

  it('el cupo se puede consultar antes de decidir', async () => {
    const antes = await request(app.getHttpServer())
      .get(`/api/admin/reservas/cupo/${socioId}?fecha=${enTresDias()}`)
      .set('Cookie', cookieAdmin)
      .expect(200);

    expect(antes.body).toMatchObject({
      socioId,
      alDia: true,
      reservasDelDia: 0,
    });
    // Positivo y no "cualquier número": un cupo en 0 dejaría la pantalla del
    // mesón diciendo que el socio no puede reservar nunca.
    expect(
      (antes.body as { cupoDiarioSocioReservas: number })
        .cupoDiarioSocioReservas,
    ).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({
        canchaId,
        inicio: bloques[0].inicio,
        socioId,
        acompanantes: [{ nombre: 'Invitado del mesón' }],
      })
      .expect(201);

    const despues = await request(app.getHttpServer())
      .get(`/api/admin/reservas/cupo/${socioId}?fecha=${enTresDias()}`)
      .set('Cookie', cookieAdmin)
      .expect(200);

    expect((despues.body as { reservasDelDia: number }).reservasDelDia).toBe(1);
  });

  describe('los días de gracia de la mensualidad (T379)', () => {
    // La reserva del mesón pasa por la misma regla que la del socio: con 5 días de gracia,
    // pagado hasta ayer reserva y pagado hasta hace 6 días no. Fijados en cada prueba y no
    // tomados del valor por omisión: `tenis_test` dura entre corridas, y una cortada a
    // mitad de otra prueba puede haberlos dejado en otro número.
    beforeEach(() =>
      prisma.configuracionClub.update({
        where: { id: 1 },
        data: { diasGraciaCuota: 5 },
      }),
    );

    const haceDias = (dias: number) =>
      new Date(hoyEnElClub().getTime() - dias * 24 * 60 * 60 * 1000);
    const tomarleLaHora = () =>
      request(app.getHttpServer())
        .post('/api/admin/reservas')
        .set('Cookie', cookieAdmin)
        .send({
          canchaId,
          inicio: bloques[0].inicio,
          socioId,
          acompanantes: [{ nombre: 'Invitado del mesón' }],
        });

    it('el mesón le toma la hora al socio en gracia', async () => {
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(1) },
      });

      expect((await tomarleLaHora()).status).toBe(201);
    });

    const cupoDeHoy = async () =>
      (
        await request(app.getHttpServer())
          .get(
            `/api/admin/reservas/cupo/${socioId}?fecha=${comoFechaCivil(hoyEnElClub())}`,
          )
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as { alDia: boolean; graciaHasta: string | null };

    it('el cupo que consulta el mesón dice hasta cuándo está en gracia (T382)', async () => {
      // Pagado hasta ayer, con 5 días: el último de gracia es dentro de 4 días.
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(1) },
      });

      expect(await cupoDeHoy()).toMatchObject({
        alDia: false,
        graciaHasta: comoFechaCivil(haceDias(-4)),
      });
    });

    it('el último día de gracia el cupo todavía la trae (T382, /review)', async () => {
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(5) },
      });

      expect(await cupoDeHoy()).toMatchObject({
        alDia: false,
        graciaHasta: comoFechaCivil(hoyEnElClub()),
      });
    });

    it('el cupo de un día posterior al fin de la gracia la mide con hoy, como la reserva (T382, /review)', async () => {
      // Hoy está en gracia: pagado hasta ayer, el último día es dentro de 4. El mesón abre la
      // agenda de dentro de 6 días. La reserva pasaría, porque la regla mira hoy, así que la
      // insignia no puede decir «Cuota vencida».
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(1) },
      });

      const cupo = (
        await request(app.getHttpServer())
          .get(
            `/api/admin/reservas/cupo/${socioId}?fecha=${comoFechaCivil(haceDias(-6))}`,
          )
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as { alDia: boolean; graciaHasta: string | null };

      expect(cupo).toMatchObject({
        alDia: false,
        graciaHasta: comoFechaCivil(haceDias(-4)),
      });
    });

    it('al día, o pasada la gracia, el cupo no trae gracia (T382)', async () => {
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(6) },
      });
      expect(await cupoDeHoy()).toMatchObject({
        alDia: false,
        graciaHasta: null,
      });

      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(-30) },
      });
      expect(await cupoDeHoy()).toMatchObject({
        alDia: true,
        graciaHasta: null,
      });
    });

    it('pasada la gracia, el mesón recibe CUOTA_VENCIDA', async () => {
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: haceDias(6) },
      });

      const respuesta = await tomarleLaHora();

      expect(respuesta.status).toBe(409);
      expect((respuesta.body as { motivo: string }).motivo).toBe(
        'CUOTA_VENCIDA',
      );
    });
  });

  describe('la cuota que vence hoy', () => {
    // `alDiaHasta` es `DATE` y vuelve como medianoche UTC. Pasarla por la hora de Chile
    // la corría al día anterior: el día del vencimiento, el mesón veía moroso al socio
    // que su propia sesión ve al día.
    const venceHoy = async (ahora: Date) => {
      await prisma.socio.update({
        where: { id: socioId },
        data: { alDiaHasta: hoyEnElClub(ahora) },
      });
    };

    it('el socio que arma el mesón queda al día, como en su sesión', async () => {
      const ahora = new Date();
      await venceHoy(ahora);
      const espia = jest.spyOn(app.get(ReservasService), 'reservarComoSocio');

      await app.get(ReservaDelAdminService).crear(
        {
          canchaId,
          inicio: new Date(bloques[0].inicio),
          duracionMin: 60,
          socioId,
          acompanantes: [{ nombre: 'Invitado del mesón' }],
        },
        ahora,
      );

      const [comoElSocio] = espia.mock.calls[0];
      espia.mockRestore();
      expect(comoElSocio).toMatchObject({ socioId, socioAlDia: true });
    });

    it('y el cupo que consulta el mesón lo muestra al día', async () => {
      const ahora = new Date();
      await venceHoy(ahora);

      const cupo = await request(app.getHttpServer())
        .get(
          `/api/admin/reservas/cupo/${socioId}?fecha=${comoFechaCivil(hoyEnElClub(ahora))}`,
        )
        .set('Cookie', cookieAdmin)
        .expect(200);

      expect((cupo.body as { alDia: boolean }).alDia).toBe(true);
    });
  });

  describe('la hora en curso', () => {
    // El mesón existe para quien llega en persona: el que entra a las 16:10 quiere
    // jugar la de las 16:00. Por el servicio, con `ahora` inyectado.
    const diezMinutosDespuesDe = (instante: string) =>
      new Date(new Date(instante).getTime() + 10 * 60 * 1000);

    it('el club la toma a nombre de un visitante', async () => {
      const reserva = await app.get(ReservaDelAdminService).crear(
        {
          canchaId,
          inicio: new Date(bloques[0].inicio),
          duracionMin: 60,
          nombre: 'Llegó al club',
          telefono: '+56911112222',
        },
        diezMinutosDespuesDe(bloques[0].inicio),
      );

      expect(reserva.folio).toBeTruthy();
    });

    it('y a nombre de un socio, aunque el socio solo no podría', async () => {
      const reserva = await app.get(ReservaDelAdminService).crear(
        {
          canchaId,
          inicio: new Date(bloques[0].inicio),
          duracionMin: 60,
          socioId,
          acompanantes: [{ nombre: 'Invitado del mesón' }],
        },
        diezMinutosDespuesDe(bloques[0].inicio),
      );

      expect(reserva.folio).toBeTruthy();
    });

    it('la que ya terminó no se anota', async () => {
      await expect(
        app.get(ReservaDelAdminService).crear(
          {
            canchaId,
            inicio: new Date(bloques[0].inicio),
            duracionMin: 60,
            nombre: 'Llegó tarde',
            telefono: '+56911112222',
          },
          new Date(bloques[0].fin),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          motivo: 'BLOQUE_EN_EL_PASADO',
          message: 'Esa hora ya terminó.',
        },
      });

      expect(await prisma.reserva.count({ where: { canchaId } })).toBe(0);
    });
  });

  it('sin socio y sin nombre no se crea nada', async () => {
    // La hora del mesón es la que alguien puede no venir a usar: el club necesita
    // saber a quién llamar.
    await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieAdmin)
      .send({ canchaId, inicio: bloques[0].inicio })
      .expect(400);
  });

  it('no lo puede usar quien no es admin', async () => {
    const cookieSocio = await entrar('socio');

    await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .set('Cookie', cookieSocio)
      .send({ canchaId, inicio: bloques[0].inicio, nombre: 'Alguien' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/api/admin/reservas')
      .send({ canchaId, inicio: bloques[0].inicio, nombre: 'Alguien' })
      .expect(401);
  });
});
