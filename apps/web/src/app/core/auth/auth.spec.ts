import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { Auth } from './auth';

/**
 * Salir tiene que sacar de la pantalla, no solo borrar la cookie: los guards solo
 * corren al navegar, así que el panel de administración quedaba a la vista —y
 * navegable— después de cerrar la sesión.
 */
describe('Auth', () => {
  it('al salir vuelve al inicio', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: HttpClient,
          useValue: { get: () => of(null), post: () => of({}) },
        },
      ],
    });

    const auth = TestBed.inject(Auth);
    const navegar = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true);

    await auth.salir();

    expect(navegar).toHaveBeenCalledWith('/');
  });

  describe('la consulta de quién entró', () => {
    const montar = () => {
      const pedidas: Subject<unknown>[] = [];
      const get = vi.fn(() => {
        const una = new Subject<unknown>();
        pedidas.push(una);
        return una;
      });
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: HttpClient, useValue: { get, post: () => of({}) } },
        ],
      });
      const responder = (cual: number, usuario: unknown) => {
        pedidas[cual].next(usuario);
        pedidas[cual].complete();
      };
      return { auth: TestBed.inject(Auth), get, responder };
    };

    it('al abrir una página, el guard espera la que ya va en camino y no pide otra', async () => {
      const { auth, get, responder } = montar();

      const guard = auth.refrescar();
      responder(0, { id: 2 });
      await guard;

      expect(get).toHaveBeenCalledOnce();
      expect(auth.usuario()).toEqual({ id: 2 });

      void auth.refrescar();
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('**al entrar se pregunta de nuevo**, y la respuesta de antes no pisa la nueva', async () => {
      const { auth, get, responder } = montar();

      const entrando = auth.entrar('ana@ejemplo.cl', 'x');
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      responder(1, { id: 2 });
      await entrando;
      responder(0, null);
      // La respuesta vieja se atiende un turno después: sin esperarlo, no se vería.
      await new Promise((seguir) => setTimeout(seguir));

      expect(auth.usuario()).toEqual({ id: 2 });
    });
  });
});
