// Theme (dark = Nachtdraken default, light = opt-in).
// - The storefront and the admin panel (/beheer) keep separate preferences.
// - Visitors: localStorage. Signed-in customers: also stored on the account and restored on login.
// - index.html applies the stored theme before the first paint, so there is no flash.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from './api';
import { useMe } from './store';
import { Icon } from '../components/ui';

export type Theme = 'dark' | 'light';
type Scope = 'site' | 'admin';
const KEYS: Record<Scope, string> = { site: 'nd_thema', admin: 'nd_thema_beheer' };
const META = { dark: '#101010', light: '#12122B' };

const read = (scope: Scope): Theme => {
  try { return localStorage.getItem(KEYS[scope]) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
};
const write = (scope: Scope, t: Theme) => { try { localStorage.setItem(KEYS[scope], t); } catch { /* private mode */ } };

export function applyTheme(t: Theme) {
  const el = document.documentElement;
  el.classList.toggle('dark', t === 'dark');
  el.classList.toggle('light', t === 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META[t]);
}

const Ctx = createContext<{ theme: Theme; setTheme: (t: Theme) => void; toggle: () => void }>({ theme: 'dark', setTheme: () => {}, toggle: () => {} });
export const useTheme = () => useContext(Ctx);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const scope: Scope = pathname.startsWith('/beheer') ? 'admin' : 'site';
  const [theme, setState] = useState<Theme>(() => read(scope));
  const { me } = useMe();
  const syncedFor = useRef<string | null>(null);

  // Switching between storefront and admin panel → apply that scope's preference.
  useEffect(() => { const t = read(scope); setState(t); applyTheme(t); }, [scope]);

  // Signed-in customer: their account preference wins once per login (follows them across devices).
  useEffect(() => {
    if (!me || me.role !== 'customer' || scope !== 'site' || syncedFor.current === me.id) return;
    syncedFor.current = me.id;
    if (me.theme && me.theme !== read('site')) { write('site', me.theme); setState(me.theme); applyTheme(me.theme); }
  }, [me, scope]);

  // Keep other open tabs in step.
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === KEYS[scope]) { const t = read(scope); setState(t); applyTheme(t); } };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, [scope]);

  const setTheme = useCallback((t: Theme) => {
    write(scope, t); setState(t); applyTheme(t);
    if (scope === 'site' && me?.role === 'customer') api.put('/account/theme', { theme: t }).catch(() => { /* local preference still applies */ });
  }, [scope, me]);

  return <Ctx.Provider value={{ theme, setTheme, toggle: () => setTheme(theme === 'dark' ? 'light' : 'dark') }}>{children}</Ctx.Provider>;
}

/** Sun/moon button. `variant="onDark"` for the always-dark header/sidebar. */
export function ThemeToggle({ variant = 'onDark', withLabel = false, className = '' }: { variant?: 'onDark' | 'surface'; withLabel?: boolean; className?: string }) {
  const { theme, toggle } = useTheme();
  const next = theme === 'dark' ? 'lichte' : 'donkere';
  const style = variant === 'onDark' ? 'text-white hover:bg-white/10' : 'text-inkt border border-lijn bg-kaart hover:border-inkt';
  return (
    <button type="button" onClick={toggle} aria-label={`Schakel naar ${next} modus`} title={`Schakel naar ${next} modus`}
      className={`inline-flex h-11 items-center justify-center gap-2 rounded-full transition ${withLabel ? 'px-4' : 'w-11'} ${style} ${className}`}>
      {theme === 'dark' ? <Icon.Sun size={20} /> : <Icon.Moon size={20} />}
      {withLabel && <span className="text-sm font-semibold">{theme === 'dark' ? 'Lichte modus' : 'Donkere modus'}</span>}
    </button>
  );
}

/** Two-option switch for settings pages. */
export function ThemeChoice() {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Weergave" className="grid grid-cols-2 gap-2 max-w-sm">
      {([['dark', 'Donker', Icon.Moon], ['light', 'Licht', Icon.Sun]] as const).map(([t, l, I]) => (
        <button key={t} type="button" role="radio" aria-checked={theme === t} onClick={() => setTheme(t)}
          className={`flex items-center gap-3 rounded-2xl border-2 p-3 text-left transition ${theme === t ? 'border-vuur' : 'border-lijn hover:border-inkt'}`}>
          <span className={`grid size-10 place-items-center rounded-xl ${t === 'dark' ? 'bg-[#101010] text-white' : 'bg-[#f7f5f0] text-[#12122b] border border-[#e4e0d6]'}`}><I size={18} /></span>
          <span><span className="block font-semibold">{l}</span><span className="text-xs text-grijs">{t === 'dark' ? 'Standaard' : 'Voor overdag'}</span></span>
        </button>
      ))}
    </div>
  );
}
