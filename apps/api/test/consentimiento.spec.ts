import {
  registrarConsentimiento,
  TEXTOS_DE_CONSENTIMIENTO,
  VERSION_POLITICA,
} from '../src/identidad/politica';
import { PrismaService } from '../src/prisma/prisma.service';

/** T423: lo que queda en la base cuando alguien acepta (`SPEC-consentimiento-y-carga.md`). */
describe('registrarConsentimiento', () => {
  const prisma = new PrismaService();
  const EMAIL = 'ana@consentimiento.ejemplo.cl';
  /** Fuera del rango de los ids reales: la tabla es de todas las pruebas. */
  const REFERENCIA = 2_000_000_423;

  const limpiar = async () => {
    await prisma.consentimiento.deleteMany({
      where: { referenciaId: REFERENCIA },
    });
    await prisma.usuario.deleteMany({ where: { email: EMAIL } });
  };

  beforeEach(limpiar);
  afterAll(async () => {
    await limpiar();
    await prisma.$disconnect();
  });

  it('guarda el texto, la versión y la fecha, que pone el servidor', async () => {
    const antes = Date.now();

    await registrarConsentimiento(prisma, {
      origen: 'CONTACTO',
      referenciaId: REFERENCIA,
    });

    const [fila] = await prisma.consentimiento.findMany({
      where: { referenciaId: REFERENCIA },
    });
    expect(fila).toMatchObject({
      origen: 'CONTACTO',
      versionPolitica: VERSION_POLITICA,
      texto: TEXTOS_DE_CONSENTIMIENTO.CONTACTO,
      usuarioId: null,
    });
    expect(Math.abs(fila.aceptadoEn.getTime() - antes)).toBeLessThan(10_000);
  });

  it('se deshace con la transacción de quien la llama', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await registrarConsentimiento(tx, {
          origen: 'RESERVA',
          referenciaId: REFERENCIA,
        });
        throw new Error('la reserva no resultó');
      }),
    ).rejects.toThrow('la reserva no resultó');

    expect(
      await prisma.consentimiento.count({
        where: { referenciaId: REFERENCIA },
      }),
    ).toBe(0);
  });

  it('borrar la cuenta no se lleva la prueba de una reserva: queda sin nombre', async () => {
    const usuario = await prisma.usuario.create({
      data: { email: EMAIL, nombre: 'Ana', apellido: 'Prueba' },
    });
    await registrarConsentimiento(prisma, {
      origen: 'RESERVA',
      usuarioId: usuario.id,
      referenciaId: REFERENCIA,
    });

    await prisma.usuario.delete({ where: { id: usuario.id } });

    expect(
      await prisma.consentimiento.findMany({
        where: { referenciaId: REFERENCIA },
      }),
    ).toMatchObject([{ usuarioId: null }]);
  });
});
