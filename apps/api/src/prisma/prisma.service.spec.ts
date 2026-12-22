import { conexionesDesde } from './prisma.service';

describe('DB_CONEXIONES', () => {
  it('son 5 si no está', () => {
    expect(conexionesDesde(undefined)).toBe(5);
    expect(conexionesDesde('')).toBe(5);
  });

  it('usa el número configurado', () => {
    expect(conexionesDesde('10')).toBe(10);
  });

  it.each(['0', '-1', '2.5', 'diez'])('con «%s» no arranca', (valor) => {
    expect(() => conexionesDesde(valor)).toThrow('DB_CONEXIONES');
  });
});
