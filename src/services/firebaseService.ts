
// @google/genai guidelines: Ensure valid types are exported for synchronization data
import { Product, Sale, Tab, User, Shift, ModifierGroup } from "../types";
import { encryptData, decryptData } from "./cryptoService";
import { safeLocalStorage } from "../utils/storage";

export interface AppFullData {
  products: Product[];
  modifierGroups?: ModifierGroup[];
  categoryModifiers?: Record<string, string>;
  sales: Sale[];
  openTabs: Tab[];
  users?: User[];
  shifts?: Shift[];
  minRequiredVersion?: string;
  config: {
    fbUrl?: string;
    fbApiKey?: string;
    fbEmail?: string;
    fbPass?: string;
    penduraThreshold?: number;
  };
  updatedAt: string;
}

// CACHE DE TOKEN DE AUTENTICAÇÃO (Em Memória - Seguro para troca de dispositivos)
let _cachedToken: string | null = null;
let _tokenExpiration: number = 0;
// Singleton Promise para deduplicação de chamadas de login simultâneas
let _tokenPromise: Promise<string | null> | null = null;
let _lastAuthError: string | null = null;

const REFRESH_TOKEN_KEY = 'btq_secure_rt';

export const getLastAuthError = (): string | null => _lastAuthError;

export const resetFirebaseAuthCache = () => {
  _cachedToken = null;
  _tokenExpiration = 0;
  _tokenPromise = null;
  _lastAuthError = null;
};

export const normalizeUsersMap = (rawData: any): { users: User[]; hasLegacyNumericKeys: boolean } => {
  if (!rawData) return { users: [], hasLegacyNumericKeys: false };

  let hasLegacyNumericKeys = Array.isArray(rawData);
  const entries: Array<{ key: string; user: User; isNumericKey: boolean }> = [];

  if (Array.isArray(rawData)) {
    rawData.forEach((val, idx) => {
      if (val && typeof val === 'object') {
        const userObj: User = val.id ? val : { ...val, id: String(idx) };
        entries.push({ key: String(idx), user: userObj, isNumericKey: true });
      }
    });
  } else if (typeof rawData === 'object') {
    Object.entries(rawData).forEach(([key, val]: [string, any]) => {
      if (val && typeof val === 'object') {
        const isNumericKey = /^\d+$/.test(key);
        if (isNumericKey) hasLegacyNumericKeys = true;
        const userObj: User = val.id ? val : { ...val, id: key };
        entries.push({ key, user: userObj, isNumericKey });
      }
    });
  }

  // Prioriza registros cuja chave NÃO é numérica (ex: "user-1769655200091") sobre chaves numéricas legadas ("0")
  entries.sort((a, b) => Number(a.isNumericKey) - Number(b.isNumericKey));

  const byId = new Map<string, User>();
  const seenUsernames = new Set<string>();

  for (const { user } of entries) {
    const normUsername = user.username ? user.username.trim().toLowerCase() : '';
    if (user.id && byId.has(user.id)) continue;
    if (normUsername && seenUsernames.has(normUsername)) continue;

    if (user.id) byId.set(user.id, user);
    if (normUsername) seenUsernames.add(normUsername);
  }

  return { users: Array.from(byId.values()), hasLegacyNumericKeys };
};

export const usersArrayToMap = (users: User[]): Record<string, User> => {
  const dedupedByUsername = new Map<string, User>();
  const withoutUsername: User[] = [];

  for (const u of users) {
    if (!u || !u.id) continue;
    const normUsername = u.username ? u.username.trim().toLowerCase() : '';
    if (normUsername) {
      dedupedByUsername.set(normUsername, { ...u, username: normUsername });
    } else {
      withoutUsername.push(u);
    }
  }

  const map: Record<string, User> = {};
  for (const u of [...dedupedByUsername.values(), ...withoutUsername]) {
    map[u.id] = u;
  }
  return map;
};

const ensureArray = (data: any): any[] => {
  if (!data) return [];
  if (Array.isArray(data)) return data.filter(Boolean);
  if (typeof data === 'object') {
    return Object.entries(data).map(([key, value]: [string, any]) => {
      if (value && typeof value === 'object') {
        return value.id ? value : { ...value, id: key };
      }
      return value;
    }).filter(Boolean);
  }
  return [];
};

// FIX 3: Timeout Wrapper para Fetch
// AUMENTADO PARA 60s (Mobile Fix): Redes móveis têm latência alta. 15s causava aborto prematuro.
const fetchWithTimeout = async (url: string, options: RequestInit = {}, timeout = 60000): Promise<Response> => {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(id);
    return response;
  } catch (error) {
    clearTimeout(id);
    throw error;
  }
};

const getFirebaseUrl = (url: string, token?: string, path?: string, queryParams?: string) => {
  if (!url) return "";
  let cleanUrl = url.trim().replace(/\/$/, '');
  if (cleanUrl.endsWith('.json')) cleanUrl = cleanUrl.replace('.json', '');
  const finalPath = path ? `/${path}.json` : '/.json';
  const fullUrl = `${cleanUrl}${finalPath}`;
  
  const params = [];
  if (token) params.push(`auth=${token}`);
  if (queryParams) params.push(queryParams);
  
  return params.length > 0 ? `${fullUrl}?${params.join('&')}` : fullUrl;
};

const touchMetadata = async (url: string, token: string, path: string | undefined) => {
  if (!path || !path.includes('/units/')) return;
  const parts = path.split('/');
  const unitIndex = parts.indexOf('units');
  
  if (unitIndex === -1 || parts.length < unitIndex + 3) return;

  const unitId = parts[unitIndex + 1];
  const collection = parts[unitIndex + 2]; 

  const metaPath = `data/units/${unitId}/_meta/${collection}_ts`;
  const targetUrl = getFirebaseUrl(url, token, metaPath);

  fetchWithTimeout(targetUrl, {
       method: 'PUT',
       body: JSON.stringify(Date.now())
  }, 5000).catch(e => console.warn("Meta touch fail", e));
};

// TEC-02: Implementação de Refresh Token Silencioso
const refreshAuthToken = async (apiKey: string): Promise<string | null> => {
  const refreshToken = safeLocalStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;

  try {
    const response = await fetchWithTimeout(`https://securetoken.googleapis.com/v1/token?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=refresh_token&refresh_token=${refreshToken}`
    });

    const data = await response.json();

    if (response.ok && data.id_token) {
      _cachedToken = data.id_token;
      // Atualiza o refresh token também (rotação)
      if (data.refresh_token) safeLocalStorage.setItem(REFRESH_TOKEN_KEY, data.refresh_token);
      
      const expiresInSeconds = parseInt(data.expires_in || '3600', 10);
      _tokenExpiration = Date.now() + (expiresInSeconds * 1000);
      return data.id_token;
    } else {
      console.warn("Refresh Token Expired/Invalid:", data.error);
      safeLocalStorage.removeItem(REFRESH_TOKEN_KEY);
      return null;
    }
  } catch (e) {
    console.error("Refresh Network Error:", e);
    return null;
  }
};

export const getFirebaseToken = async (email: string, pass: string, apiKey: string): Promise<string | null> => {
  if (!apiKey) {
    _lastAuthError = 'Chave da API do Firebase (VITE_FIREBASE_API_KEY) não configurada.';
    return null;
  }

  // 1. Verifica Cache Válido (Buffer de 5min antes de expirar)
  if (_cachedToken && Date.now() < _tokenExpiration - 300000) {
    return _cachedToken;
  }

  // 2. Deduplicação de Promessas
  if (_tokenPromise) {
    return _tokenPromise;
  }

  const storeTokenResult = (idToken: string, refreshToken?: string, expiresIn?: string | number) => {
    _cachedToken = idToken;
    if (refreshToken) safeLocalStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    const expiresInSeconds = parseInt(String(expiresIn || '3600'), 10);
    _tokenExpiration = Date.now() + (expiresInSeconds * 1000);
    _lastAuthError = null;
  };

  // 3. Inicia Fluxo de Autenticação
  _tokenPromise = (async () => {
    try {
      // 3a. Tenta Refresh Token primeiro (Mais rápido e seguro)
      const refreshedToken = await refreshAuthToken(apiKey);
      if (refreshedToken) {
        _lastAuthError = null;
        return refreshedToken;
      }

      // 3b. Em desenvolvimento local (ou quando credenciais estão disponíveis no cliente)
      if (email && pass) {
        const response = await fetchWithTimeout(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: pass, returnSecureToken: true })
        });

        const data = await response.json();

        if (response.ok && data.idToken) {
          storeTokenResult(data.idToken, data.refreshToken, data.expiresIn);
          return data.idToken;
        }
        console.error("Auth Error:", data.error);
        _lastAuthError = data?.error?.message || 'Falha na autenticação direta com o Firebase.';
        return null;
      }

      // 3c. Em produção (sem credenciais expostas no bundle JS), usa endpoint Serverless seguro
      const proxyRes = await fetchWithTimeout('/api/auth/firebase-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });

      const proxyData = await proxyRes.json().catch(() => ({}));

      if (proxyRes.ok && proxyData.idToken) {
        storeTokenResult(proxyData.idToken, proxyData.refreshToken, proxyData.expiresIn);
        return proxyData.idToken;
      }

      if (proxyData?.error === 'FIREBASE_ENV_MISSING') {
        _lastAuthError = 'Servidor sem credenciais do Firebase configuradas (FIREBASE_EMAIL / FIREBASE_PASSWORD na Vercel).';
      } else {
        _lastAuthError = proxyData?.error || `Falha na autenticação com o servidor (HTTP ${proxyRes.status}).`;
      }
      return null;
    } catch (e: any) {
      console.error("Network Auth Error:", e);
      _lastAuthError = 'Erro de rede ao conectar com o servidor de autenticação.';
      return null;
    } finally {
      _tokenPromise = null;
    }
  })();

  return _tokenPromise;
};

export const loadFromFirebase = async (url: string, encryptionKey?: string, token?: string, path?: string, queryParams?: string): Promise<any> => {
  if (!token && url.includes('identitytoolkit')) return null;
  try {
    const targetUrl = getFirebaseUrl(url, token, path, queryParams);
    const separator = targetUrl.includes('?') ? '&' : '?';
    const response = await fetchWithTimeout(`${targetUrl}${separator}cb=${Date.now()}`);
    
    if (!response.ok) return null;
    let data = await response.json();
    
    if (!path && data?.encrypted && encryptionKey) {
        data = decryptData(data.encrypted, encryptionKey);
    }

    if (path === 'users' || path?.endsWith('/users')) {
        return normalizeUsersMap(data).users;
    }
    
    const arrayNodes = ['products', 'sales', 'openTabs', 'shifts', 'modifierGroups', 'units', 'categories'];
    if (path && arrayNodes.some(node => path.endsWith(node))) {
        return ensureArray(data);
    }
    
    return data;
  } catch (e) {
    return null;
  }
};

export const saveToFirebase = async (url: string, data: any, encryptionKey?: string, token?: string, path?: string) => {
  if (!token) return;
  try {
    const targetUrl = getFirebaseUrl(url, token, path);
    const payload = (encryptionKey && !path) ? { encrypted: encryptData(data, encryptionKey) } : data;
    await fetchWithTimeout(targetUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    
    if (path) touchMetadata(url, token, path);
    
  } catch (e) {
     throw e; // Propagate for Queue retry logic
  }
};

export const saveItemToFirebase = async (url: string, data: any, itemId: string, encryptionKey?: string, token?: string, parentPath?: string) => {
  if (!token || !parentPath || !itemId) return;
  try {
    const itemPath = `${parentPath}/${itemId}`;
    const targetUrl = getFirebaseUrl(url, token, itemPath);
    
    // Se data for null, usamos DELETE
    if (data === null) {
        await fetchWithTimeout(targetUrl, { method: 'DELETE' });
    } else {
        await fetchWithTimeout(targetUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
    }

    touchMetadata(url, token, parentPath);

  } catch (e) {
    console.error("Save Item Error", e);
    throw e; // Propagate for Queue retry
  }
};
