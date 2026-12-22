import { PrismaService } from '../prisma/prisma.service';
import { ExpiracionService } from './expiracion.service';

/**
 * T432. La grilla comparte el barrido: uno cada 30 segundos, lo pida quien lo pida
 * (`SPEC-consentimiento-y-carga.md` § Módulo `disponibilidad`).
 */
describe('ExpiracionService: el barrido de la grilla', () => {
  let updateMany: jest.Mock;
  let expiracion: ExpiracionService;

  beforeEach(() => {
    jest.useFakeTimers();
    updateMany = jest.fn().mockResolvedValue({ count: 0 });
    expiracion = new ExpiracionService({
      transaccion: { updateMany },
    } as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('las consultas que llegan mientras corre esperan ese mismo barrido', async () => {
    let terminar!: (valor: { count: number }) => void;
    updateMany.mockReturnValue(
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

    terminar({ count: 1 });
    await Promise.all(consultas);

    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('no vuelve a barrer hasta que pasan 30 segundos', async () => {
    await expiracion.barrerSiToca();
    jest.advanceTimersByTime(29_999);
    await expiracion.barrerSiToca();
    expect(updateMany).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await expiracion.barrerSiToca();
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('**un barrido que falla no deja bloqueado el siguiente**', async () => {
    updateMany.mockRejectedValueOnce(new Error('sin conexiones'));

    await expect(expiracion.barrerSiToca()).rejects.toThrow('sin conexiones');
    await expiracion.barrerSiToca();

    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('las inscripciones y la lista de espera barren siempre, sin esperar los 30 segundos', async () => {
    await expiracion.barrerSiToca();
    await expiracion.barrer();
    await expiracion.barrer();

    expect(updateMany).toHaveBeenCalledTimes(3);
  });
});
