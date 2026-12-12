import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { track } from './analytics';
import type { CartResponse, Config, Coverage, Me } from './types';

// ───────── Server state ─────────
export function useConfig() {
  return useQuery({ queryKey: ['config'], queryFn: () => api.get<Config>('/config'), staleTime: 60_000, refetchInterval: 120_000 });
}
export function useMe() {
  const q = useQuery({ queryKey: ['me'], queryFn: () => api.get<{ user: Me | null }>('/auth/me'), staleTime: 30_000 });
  return { me: q.data?.user ?? null, loading: q.isLoading };
}
export function useCart() {
  return useQuery({ queryKey: ['cart'], queryFn: () => api.get<CartResponse>('/cart'), staleTime: 10_000 });
}

export function useSetQty() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { productId: string; qty: number; mode?: 'set' | 'add' }) => api.post<CartResponse>('/cart/items', { mode: 'set', ...v }),
    onMutate: async (v) => {
      // Optimistic update so the "+" stepper feels instant.
      await qc.cancelQueries({ queryKey: ['cart'] });
      const prev = qc.getQueryData<CartResponse>(['cart']);
      if (prev && v.mode !== 'add') {
        const lines = prev.totals.lines.map((l) => (l.productId === v.productId ? { ...l, qty: v.qty } : l)).filter((l) => l.qty > 0);
        qc.setQueryData(['cart'], { ...prev, totals: { ...prev.totals, lines } });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['cart'], ctx.prev);
      toast.show((e as ApiError).message, 'error');
    },
    onSuccess: (data, v, ctx) => {
      // Analytics: the real change in quantity, as confirmed by the server.
      const before = ctx?.prev?.totals.lines.find((l) => l.productId === v.productId)?.qty ?? 0;
      const after = data.totals.lines.find((l) => l.productId === v.productId)?.qty ?? 0;
      if (ctx?.prev) track.cart(v.productId, after - before);
      qc.setQueryData(['cart'], data);
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await api.post('/auth/logout');
    qc.clear();
    window.location.href = '/';
  };
}

// ───────── Toasts ─────────
type Toast = { id: number; text: string; kind: 'ok' | 'error' | 'info' };
const ToastCtx = createContext<{ show: (text: string, kind?: Toast['kind']) => void }>({ show: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={{ show }}>
      {children}
      <div className="fixed z-[100] left-1/2 -translate-x-1/2 bottom-[calc(136px+env(safe-area-inset-bottom))] md:bottom-6 flex flex-col gap-2 w-[min(92vw,420px)]" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} role="status" className={`animate-slide-up rounded-2xl px-4 py-3 text-sm font-medium shadow-[var(--shadow-pop)] ${t.kind === 'error' ? 'bg-rood text-white' : t.kind === 'info' ? 'bg-kaart text-inkt' : 'bg-nacht text-white'}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ───────── Delivery location (UI preference only; the server re-validates at checkout) ─────────
const LOC_KEY = 'nd_locatie';
type Loc = Coverage & { checkedAt: number };
const LocCtx = createContext<{ loc: Loc | null; setLoc: (c: Coverage | null) => void }>({ loc: null, setLoc: () => {} });
export const useLocation2 = () => useContext(LocCtx);
export function LocationProvider({ children }: { children: ReactNode }) {
  const [loc, setLocState] = useState<Loc | null>(() => {
    try { return JSON.parse(localStorage.getItem(LOC_KEY) ?? 'null'); } catch { return null; }
  });
  const setLoc = (c: Coverage | null) => {
    const v = c ? { ...c, checkedAt: Date.now() } : null;
    setLocState(v);
    if (v) localStorage.setItem(LOC_KEY, JSON.stringify(v)); else localStorage.removeItem(LOC_KEY);
  };
  return <LocCtx.Provider value={{ loc, setLoc }}>{children}</LocCtx.Provider>;
}

export function useDebounced<T>(value: T, ms = 200) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function useTitle(title: string) {
  useEffect(() => { document.title = title ? `${title} · Nachtdraken` : 'Nachtdraken — de nachtwinkel die naar jou komt'; }, [title]);
}
