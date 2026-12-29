import React, { useState, useCallback, useEffect, useRef, createContext, useContext } from 'react';
import { User } from '../types';
import { hashPassword } from '../services/cryptoService';
import { ALL_PERMISSIONS } from '../constants/permissions';

export const useAuth = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const currentUserRef = useRef<User | null>(null);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const syncCurrentUser = useCallback((users: User[]) => {
    if (currentUser && users.length > 0) {
      const freshUser = users.find(u => u.id === currentUser.id);
      if (freshUser) {
        const currentPerms = JSON.stringify([...(currentUser.permissions || [])].sort());
        const freshPerms = JSON.stringify([...(freshUser.permissions || [])].sort());
        const currentUnits = JSON.stringify(currentUser.allowedUnits || []);
        const freshUnits = JSON.stringify(freshUser.allowedUnits || []);

        if (currentPerms !== freshPerms || currentUnits !== freshUnits) {
          console.log("Sessão atualizada com novas permissões");
          setCurrentUser(prev => prev ? ({ ...prev, ...freshUser }) : null);
        }
      }
    }
  }, [currentUser]);

  const handleLogin = useCallback(async (
    u: string,
    p: string,
    users: User[],
    refreshUsers?: () => Promise<User[] | null>
  ) => {
    setLoginError(null);
    const normalizedUsername = u.trim().toLowerCase();
    let candidateUsers = users;

    if (candidateUsers.length === 0 && refreshUsers) {
      const fetched = await refreshUsers();
      if (fetched && fetched.length > 0) {
        candidateUsers = fetched;
      }
    }

    if (candidateUsers.length === 0) {
      setLoginError("Não foi possível carregar os usuários do servidor. Verifique sua conexão ou a configuração do Firebase.");
      return;
    }

    let found = candidateUsers.find(
      user =>
        user.username?.trim().toLowerCase() === normalizedUsername &&
        (user.password === p || user.password === hashPassword(p))
    );

    const hasAdminInDb = candidateUsers.some(
      user => user.username?.trim().toLowerCase() === 'admin'
    );

    // Recovery bypass: só permite admin123 se NÃO existir nenhum admin cadastrado no banco
    if (
      !found &&
      normalizedUsername === 'admin' &&
      !hasAdminInDb &&
      hashPassword(p) === '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9'
    ) {
      found = {
        id: 'admin-recovery',
        username: 'admin',
        password: hashPassword(p),
        displayName: 'Administrador (Resgate)',
        permissions: ALL_PERMISSIONS,
        allowedUnits: []
      } as any;
    }

    if (found) {
      const userToLogin = {
        ...found,
        permissions: found.username.trim().toLowerCase() === 'admin' ? ALL_PERMISSIONS : (found.permissions || [])
      };
      setCurrentUser(JSON.parse(JSON.stringify(userToLogin)));
    } else {
      setLoginError("Usuário ou senha incorretos. Verifique maiúsculas/minúsculas (Caps Lock).");
    }
  }, []);

  const logout = useCallback(() => {
    setCurrentUser(null);
  }, []);

  const enableDemoMode = useCallback(() => {
    setCurrentUser({
      id: 'admin-demo',
      username: 'demo_user',
      password: '',
      displayName: 'Visitante (Demo)',
      permissions: ALL_PERMISSIONS,
      allowedUnits: ['unit-demo']
    } as any);
  }, []);

  return {
    currentUser,
    setCurrentUser,
    currentUserRef,
    loginError,
    setLoginError,
    handleLogin,
    syncCurrentUser,
    logout,
    enableDemoMode
  };
};

export const AuthContext = createContext<{ currentUser: User | null }>({ currentUser: null });

export const useCurrentUser = () => useContext(AuthContext);

export const useIsAdmin = () => {
  const { currentUser } = useCurrentUser();
  return currentUser?.username === 'admin';
};
