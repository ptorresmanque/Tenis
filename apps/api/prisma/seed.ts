import { EstadoSocio, PrismaClient } from '../src/generated/prisma/client';
import { hashear } from '../src/identidad/contrasena';
import { aceptarConLaCuenta } from '../src/identidad/politica';
import { PrismaService } from '../src/prisma/prisma.service';
import { sembrarCatalogo } from './seed-catalogo';
import { sembrarCategoriasDeJuego } from '../src/arranque';

/**
 * Datos de demo de `identidad` (T4). Idempotente: se corre tantas veces como haga
 * falta durante el desarrollo sin duplicar ni reventar.
 *
 * Todas comparten la misma contraseña: son cuentas de demostración en una base de
 * desarrollo, y tener que recordar cinco distintas durante una demo en vivo es una
 * forma segura de arruinarla. Ninguna de estas cuentas existe en producción.
 */

/** Dominio que identifica a las cuentas de demo, para poder distinguirlas. */
export const DOMINIO_SEED = '@clubdetenis.cl';

export const CONTRASENA_DEMO = 'raqueta lluviosa 44';

/** Medianoche UTC de hoy más `dias`. Las fechas civiles son columnas DATE. */
function enDias(dias: number): Date {
  const fecha = new Date();
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  fecha.setUTCHours(0, 0, 0, 0);
  return fecha;
}

interface CuentaDemo {
  email: string;
  nombre: string;
  apellido: string;
  telefono: string;
  esAdmin?: boolean;
  socio?: {
    numeroSocio: string;
    estado?: EstadoSocio;
    ingresoHaceDias: number;
    /** Días desde hoy hasta el vencimiento de la cuota. Negativo = moroso. */
    alDiaEnDias: number;
  };
  profesor?: { especialidad: string; tarifaHoraClp: number | null };
}

const CUENTAS: CuentaDemo[] = [
  {
    email: `admin${DOMINIO_SEED}`,
    nombre: 'Rodrigo',
    apellido: 'Vera',
    telefono: '+56911111111',
    esAdmin: true,
  },
  {
    email: `carolina.diaz${DOMINIO_SEED}`,
    nombre: 'Carolina',
    apellido: 'Díaz',
    telefono: '+56922222222',
    socio: { numeroSocio: '001', ingresoHaceDias: 900, alDiaEnDias: 90 },
  },
  {
    // El moroso: `reservas` tiene que rechazarlo con un mensaje distinto al del
    // socio suspendido. Sin esta cuenta la demo solo muestra el camino feliz.
    email: `matias.rojas${DOMINIO_SEED}`,
    nombre: 'Matías',
    apellido: 'Rojas',
    telefono: '+56933333333',
    socio: { numeroSocio: '002', ingresoHaceDias: 400, alDiaEnDias: -30 },
  },
  {
    email: `ana.silva${DOMINIO_SEED}`,
    nombre: 'Ana',
    apellido: 'Silva',
    telefono: '+56944444444',
    profesor: { especialidad: 'Iniciación', tarifaHoraClp: 18000 },
  },
  {
    // Socio y profesor a la vez, el caso que el modelo de datos tiene que soportar.
    email: `felipe.morales${DOMINIO_SEED}`,
    nombre: 'Felipe',
    apellido: 'Morales',
    telefono: '+56955555555',
    socio: { numeroSocio: '003', ingresoHaceDias: 1500, alDiaEnDias: 60 },
    profesor: { especialidad: 'Competitivo', tarifaHoraClp: null },
  },
];

export async function sembrar(prisma: PrismaClient): Promise<void> {
  // Un solo hash para las cinco cuentas. Sirve porque la contraseña es pública y
  // las cuentas son de demostración; con usuarios reales, compartir el hash
  // significaría compartir la sal y delatar quién usa la misma contraseña.
  const passwordHash = await hashear(CONTRASENA_DEMO);

  for (const cuenta of CUENTAS) {
    const usuario = {
      passwordHash,
      nombre: cuenta.nombre,
      apellido: cuenta.apellido,
      telefono: cuenta.telefono,
      emailVerificado: true,
      esAdmin: cuenta.esAdmin ?? false,
    };

    const socio = cuenta.socio && {
      numeroSocio: cuenta.socio.numeroSocio,
      estado: cuenta.socio.estado ?? EstadoSocio.ACTIVO,
      fechaIngreso: enDias(-cuenta.socio.ingresoHaceDias),
      alDiaHasta: enDias(cuenta.socio.alDiaEnDias),
    };
    const profesor = cuenta.profesor && {
      activo: true,
      // El nombre visible sale de la cuenta porque en la demo coinciden; en el club
      // no tiene por qué, y por eso es un campo suyo y no uno de `Usuario`.
      nombreVisible: `${cuenta.nombre} ${cuenta.apellido}`,
      telefono: cuenta.telefono,
      especialidad: cuenta.profesor.especialidad,
      tarifaHoraClp: cuenta.profesor.tarifaHoraClp,
    };

    // Upsert y no delete + create: borrar reasignaría los ids y dejaría colgado
    // todo lo que otros módulos hayan enganchado al usuario.
    const { id } = await prisma.usuario.upsert({
      where: { email: cuenta.email },
      create: {
        email: cuenta.email,
        ...usuario,
        socio: socio && { create: socio },
        profesor: profesor && { create: profesor },
      },
      update: {
        ...usuario,
        socio: socio && { upsert: { create: socio, update: socio } },
        profesor: profesor && {
          upsert: { create: profesor, update: profesor },
        },
      },
    });

    // Con la política aceptada (T426): si no, la demo y los e2e parten en esa página.
    await prisma.$transaction((tx) => aceptarConLaCuenta(tx, id));
  }
}

/**
 * Cuatro preguntas frecuentes de ejemplo (T144), para que `/preguntas-frecuentes` no
 * se vea vacía en desarrollo. **Solo si la tabla está vacía**: las que alguien escribió
 * a mano en su base no se pisan. Producción no corre este seed: ahí las escribe el club.
 */
async function sembrarPreguntasFrecuentes(prisma: PrismaClient): Promise<void> {
  if ((await prisma.preguntaFrecuente.count()) > 0) return;

  await prisma.preguntaFrecuente.createMany({
    data: [
      {
        orden: 1,
        pregunta: '¿Necesito ser socio para reservar una cancha?',
        respuesta:
          'No. Cualquiera puede arrendar una hora desde la disponibilidad y pagarla en ' +
          'línea. El socio reserva sin pagar el arriendo.',
      },
      {
        orden: 2,
        pregunta: '¿Cómo cancelo una reserva?',
        respuesta:
          'Desde «Mis reservas», si tienes cuenta. Si reservaste sin cuenta, usa el ' +
          'enlace del correo de confirmación.',
      },
      {
        orden: 3,
        pregunta: '¿Arriendan raquetas y pelotas?',
        respuesta: 'Sí, en el mesón. Pregunta al llegar.',
      },
      {
        orden: 4,
        pregunta: '¿Se puede jugar de noche?',
        respuesta:
          'Sí, en las canchas con iluminación. En «El club» están marcadas cuáles son.',
      },
    ],
  });
}

async function main(): Promise<void> {
  const prisma = new PrismaService();
  try {
    await sembrar(prisma);
    await sembrarCatalogo(prisma);
    await sembrarCategoriasDeJuego(prisma);
    await sembrarPreguntasFrecuentes(prisma);
    console.log(
      `Seed listo: ${CUENTAS.length} cuentas de demo, el catálogo, las ` +
        'categorías de juego y las preguntas frecuentes de ejemplo.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main();
}
