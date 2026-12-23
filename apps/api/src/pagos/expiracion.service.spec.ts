import { PrismaService } from '../prisma/prisma.service';
import { ExpiracionService } from './expiracion.service';
import { PasarelaPago } from './pasarela.port';

/**
 * T432. La grilla comparte el barrido: uno cada 30 segundos, lo pida quien lo pida
 * (`SPEC-consentimiento-y-carga.md` § Módulo `disponibilidad`).
 */
describe('ExpiracionService: el barrido de la grilla', () => {
  let findMany: jest.Mock;
  let updateMany: jest.Mock;
  let consultar: jest.Mock;
  let expiracion: ExpiracionService;

  beforeEach(() => {
    jest.useFakeTimers();
    findMany = jest.fn().mockResolvedValue([]);
    updateMany = jest.fn().mockResolvedValue({ count: 1 });
    consultar = jest.fn();
    expiracion = new ExpiracionService(
      { transaccion: { findMany, updateMany } } as unknown as PrismaService,
      { consultar } as unknown as PasarelaPago,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('las consultas que llegan mientras corre esperan ese mismo barrido', async () => {
    let terminar!: (valor: []) => void;
    findMany.mockReturnValue(
      new Promise((resolver) => {
        terminar = resolver;
      }),
    );
    let listas = 0;

    const consultas = [1, 2, 3].map(() =>
      expiracion.barrerSiToca().then(() => listas++),
    );
    await Promise.resolve();
    expect(listas).toBe(0);

    terminar([]);
    await Promise.all(consultas);

    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('no vuelve a barrer hasta que pasan 30 segundos', async () => {
    await expiracion.barrerSiToca();
    jest.advanceTimersByTime(29_999);
    await expiracion.barrerSiToca();
    expect(findMany).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await expiracion.barrerSiToca();
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('**un barrido que falla no deja bloqueado el siguiente**', async () => {
    findMany.mockRejectedValueOnce(new Error('sin conexiones'));

    await expect(expiracion.barrerSiToca()).rejects.toThrow('sin conexiones');
    await expiracion.barrerSiToca();

    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('las inscripciones y la lista de espera barren siempre, sin esperar los 30 segundos', async () => {
    await expiracion.barrerSiToca();
    await expiracion.barrer();
    await expiracion.barrer();

    expect(findMany).toHaveBeenCalledTimes(3);
  });

  it('**si la pasarela no contesta en 10 segundos, el pago va a revisión** (T441)', async () => {
    findMany.mockResolvedValue([{ id: 7, tokenPasarela: 'tok-07' }]);
    consultar.mockReturnValue(new Promise(() => undefined));

    await expiracion.barrer();
    expect(updateMany).toHaveBeenCalledTimes(1);

    const pendiente = expiracion.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(10_000);
    await pendiente;

    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ requiereRevision: true }) as unknown,
      }),
    );
  });
});
