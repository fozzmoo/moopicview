import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import api from '@/lib/api';

export interface AuthUser {
  id: number;
  email: string;
  name?: string;
  role: string;
  approved?: boolean;
}

interface AuthContextType {
  isAuthenticated: boolean;
  user: AuthUser | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // Drop any token a previous build stored in localStorage; sessions are
    // cookie-only now and JS must never hold the credential.
    localStorage.removeItem('token');
    api.get<AuthUser>('/api/auth/me')
      .then((res) => {
        if (cancelled) return;
        setUser(res.data);
        setIsAuthenticated(true);
      })
      .catch(() => {
        if (cancelled) return;
        setUser(null);
        setIsAuthenticated(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = async (email: string, password: string) => {
    await api.post('/api/auth/login', { email, password });
    const res = await api.get<AuthUser>('/api/auth/me');
    setUser(res.data);
    setIsAuthenticated(true);
  };

  const logout = async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // Ignore errors - clear locally regardless; the cookie may already
      // be expired, and the server treats logout as idempotent.
    }
    setIsAuthenticated(false);
    setUser(null);
  };

  if (loading) return null;

  return (
    <AuthContext.Provider value={{ isAuthenticated, user, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
