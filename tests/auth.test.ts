import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAuth } from '../src/hooks/useAuth';
import { hashPassword } from '../src/services/cryptoService';
import {
  normalizeUsersMap,
  usersArrayToMap,
  getFirebaseToken,
  resetFirebaseAuthCache,
} from '../src/services/firebaseService';
import { User } from '../src/types';

const makeUser = (overrides: Partial<User>): User => ({
  id: 'u-1',
  username: 'user',
  password: hashPassword('1234'),
  displayName: 'Usuário',
  permissions: ['pos'],
  allowedUnits: ['principal'],
  ...overrides,
});

describe('Auth, Normalização de Usuários e Firebase Token', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetFirebaseAuthCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('normalizeUsersMap e usersArrayToMap', () => {
    it('deduplica chaves numéricas legadas priorizando registros por ID', () => {
      const raw = {
        '0': {
          id: 'user-1769655200091',
          username: 'ozzy',
          displayName: 'Ozzy Antigo',
          password: 'old',
          permissions: ['pos'],
          allowedUnits: ['principal'],
        },
        'user-1769655200091': {
          id: 'user-1769655200091',
          username: 'ozzy',
          displayName: 'Ozzy Novo',
          password: 'new',
          permissions: ['pos', 'dashboard'],
          allowedUnits: ['principal'],
        },
        'user-admin': {
          id: 'user-admin',
          username: 'admin',
          displayName: 'Administrador',
          password: hashPassword('.123..QWE.'),
          permissions: ['pos'],
          allowedUnits: [],
        },
      };

      const { users, hasLegacyNumericKeys } = normalizeUsersMap(raw);
      expect(hasLegacyNumericKeys).toBe(true);
      expect(users).toHaveLength(2);
      const ozzy = users.find(u => u.username === 'ozzy');
      expect(ozzy?.displayName).toBe('Ozzy Novo');
      expect(ozzy?.password).toBe('new');
    });

    it('converte lista de usuários em mapa indexado por id sem duplicar usernames', () => {
      const list = [
        makeUser({ id: 'u-1', username: 'Admin ', displayName: 'Admin 1' }),
        makeUser({ id: 'u-2', username: 'admin', displayName: 'Admin 2' }),
        makeUser({ id: 'u-3', username: 'garcom', displayName: 'Garçom' }),
      ];

      const map = usersArrayToMap(list);
      expect(Object.keys(map)).toEqual(['u-2', 'u-3']);
      expect(map['u-2'].username).toBe('admin');
      expect(map['u-2'].displayName).toBe('Admin 2');
    });
  });

  describe('useAuth / handleLogin', () => {
    const adminUser = makeUser({
      id: 'user-admin',
      username: 'admin',
      password: hashPassword('.123..QWE.'),
      displayName: 'Administrador',
    });

    it('permite login do admin com trim e case-insensitive no username e senha exata', async () => {
      const { result } = renderHook(() => useAuth());

      await act(async () => {
        await result.current.handleLogin('  ADMIN ', '.123..QWE.', [adminUser]);
      });

      expect(result.current.loginError).toBeNull();
      expect(result.current.currentUser?.username).toBe('admin');
    });

    it('rejeita senha com maiúsculas/minúsculas erradas', async () => {
      const { result } = renderHook(() => useAuth());

      await act(async () => {
        await result.current.handleLogin('admin', '.123..qwe.', [adminUser]);
      });

      expect(result.current.currentUser).toBeNull();
      expect(result.current.loginError).toContain('Caps Lock');
    });

    it('exibe erro de servidor (não credenciais inválidas) quando users está vazio e refresh falha', async () => {
      const { result } = renderHook(() => useAuth());
      const refreshMock = vi.fn().mockResolvedValue(null);

      await act(async () => {
        await result.current.handleLogin('admin', '.123..QWE.', [], refreshMock);
      });

      expect(refreshMock).toHaveBeenCalledTimes(1);
      expect(result.current.currentUser).toBeNull();
      expect(result.current.loginError).toContain('carregar os usuários do servidor');
    });

    it('carrega usuários via refreshUsers quando a lista local ainda está vazia e efetua login', async () => {
      const { result } = renderHook(() => useAuth());
      const refreshMock = vi.fn().mockResolvedValue([adminUser]);

      await act(async () => {
        await result.current.handleLogin('admin', '.123..QWE.', [], refreshMock);
      });

      expect(refreshMock).toHaveBeenCalledTimes(1);
      expect(result.current.currentUser?.username).toBe('admin');
      expect(result.current.loginError).toBeNull();
    });

    it('bloqueia o bypass admin123 quando o admin já existe cadastrado com outra senha no banco', async () => {
      const { result } = renderHook(() => useAuth());

      await act(async () => {
        await result.current.handleLogin('admin', 'admin123', [adminUser]);
      });

      expect(result.current.currentUser).toBeNull();
      expect(result.current.loginError).toContain('incorretos');
    });
  });

  describe('getFirebaseToken em produção (sem email/pass no bundle)', () => {
    it('chama /api/auth/firebase-token quando email e password estão vazios', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          idToken: 'server-id-token',
          refreshToken: 'server-refresh-token',
          expiresIn: '3600',
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const token = await getFirebaseToken('', '', 'fake-api-key');

      expect(token).toBe('server-id-token');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/firebase-token');
      expect(localStorage.getItem('btq_secure_rt')).toBe('server-refresh-token');
    });
  });
});
