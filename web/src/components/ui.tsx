import { useEffect, type ReactNode, type SVGProps } from 'react';
import { Link } from 'react-router-dom';

type IP = SVGProps<SVGSVGElement> & { size?: number };
const base = (size = 20) => ({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const });
const mk = (d: ReactNode) => ({ size, ...p }: IP) => <svg {...base(size)} {...p} aria-hidden="true">{d}</svg>;

export const Icon = {
  Search: mk(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  Cart: mk(<><path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6.2" /><circle cx="10" cy="20" r="1.3" /><circle cx="17" cy="20" r="1.3" /></>),
  User: mk(<><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>),
  Plus: mk(<path d="M12 5v14M5 12h14" />),
  Minus: mk(<path d="M5 12h14" />),
  X: mk(<path d="M18 6 6 18M6 6l12 12" />),
  Pin: mk(<><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></>),
  Clock: mk(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  Bolt: mk(<path d="M13 2 4 14h7l-1 8 9-12h-7z" />),
  Star: mk(<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" />),
  Check: mk(<path d="m5 12 5 5 9-10" />),
  Chevron: mk(<path d="m9 6 6 6-6 6" />),
  ChevronDown: mk(<path d="m6 9 6 6 6-6" />),
  Back: mk(<path d="m15 6-6 6 6 6" />),
  Phone: mk(<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />),
  Chat: mk(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />),
  Mail: mk(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>),
  Gift: mk(<><rect x="3" y="8" width="18" height="13" rx="2" /><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1.5S9 8 12 8zm0 0c2-4 6-4 6-1.5S15 8 12 8z" /></>),
  Truck: mk(<><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>),
  Shield: mk(<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />),
  Trash: mk(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>),
  Menu: mk(<path d="M4 7h16M4 12h16M4 17h16" />),
  Locate: mk(<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /><circle cx="12" cy="12" r="7" /></>),
  Repeat: mk(<><path d="M17 2l3 3-3 3" /><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3" /><path d="M20 13v2a4 4 0 0 1-4 4H4" /></>),
  Logout: mk(<><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></>),
  Edit: mk(<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />),
  Upload: mk(<><path d="M12 16V4M6 10l6-6 6 6" /><path d="M4 20h16" /></>),
  Info: mk(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>),
  Sun: mk(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>),
  Moon: mk(<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" />),
  Sparkle: mk(<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />),
  Home: mk(<><path d="M3 11 12 4l9 7" /><path d="M5 10v10h5v-6h4v6h5V10" /></>),
  Tag: mk(<><path d="M3 12V4h8l10 10-8 8L3 12z" /><circle cx="7.5" cy="8.5" r="1.5" /></>),
  Grid: mk(<><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></>),
};

/** Square product photo tile (Flink-style): cut-out packshot centred on a neutral, theme-aware backdrop. */
export function ProductImage({ src, alt = '', className = '', imgClassName = '', lazy = true }: { src: string | null | undefined; alt?: string; className?: string; imgClassName?: string; lazy?: boolean }) {
  return (
    <div className={`foto-tile ${className}`}>
      {src ? <img src={src} alt={alt} loading={lazy ? 'lazy' : undefined} decoding="async" className={imgClassName} />
        : <div className="absolute inset-0 grid place-items-center text-grijs"><Icon.Cart size={22} /></div>}
    </div>
  );
}

export function Logo({ light = false, small = false }: { light?: boolean; small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-display font-extrabold tracking-tight ${small ? 'text-lg' : 'text-[22px]'} ${light ? 'text-white' : 'text-inkt'}`}>
      <svg width={small ? 26 : 32} height={small ? 26 : 32} viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" rx="16" fill={light ? '#FFFFFF' : '#12122B'} />
        <path d="M18 44c2-12 9-22 22-24l-4 6 10-2-6 8 8 1c-6 9-17 13-30 11z" fill="#FF5A1F" />
        <circle cx="38" cy="30" r="2.4" fill="#FFD84D" />
      </svg>
      Nachtdraken
    </span>
  );
}

export const Spinner = ({ className = '' }: { className?: string }) => (
  <span className={`inline-block size-5 rounded-full border-2 border-current border-r-transparent animate-spin ${className}`} role="status" aria-label="Laden" />
);

export function PageLoader() {
  return <div className="flex justify-center py-24 text-grijs"><Spinner className="size-7" /></div>;
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="card p-6 text-center my-8 max-w-lg mx-auto">
      <p className="font-semibold">{(error as Error)?.message ?? 'Er ging iets mis.'}</p>
      {retry && <button className="btn-ghost btn-sm mt-4" onClick={retry}>Opnieuw proberen</button>}
    </div>
  );
}

export function Empty({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="text-center py-14 px-4">
      <div className="mx-auto mb-4 grid size-16 place-items-center rounded-full bg-tegel text-3xl">🐉</div>
      <h3 className="text-lg font-bold">{title}</h3>
      {text && <p className="text-grijs mt-1 max-w-md mx-auto">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Field({ label, error, hint, children, htmlFor }: { label: string; error?: string | null; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <p className="mt-1 text-sm text-rood font-medium">{error}</p> : hint ? <p className="mt-1 text-xs text-grijs">{hint}</p> : null}
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-nacht/50 animate-fade-in" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`animate-slide-up bg-kaart w-full ${wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'} max-h-[92vh] overflow-auto rounded-t-3xl sm:rounded-3xl p-6`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-4">
          <h2 className="text-xl font-bold">{title}</h2>
          <button className="grid size-9 place-items-center rounded-full hover:bg-tegel" onClick={onClose} aria-label="Sluiten"><Icon.X /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function SectionTitle({ title, to, sub }: { title: string; to?: string; sub?: string }) {
  return (
    <div className="flex items-end justify-between gap-4 mb-4">
      <div>
        <h2 className="text-[22px] sm:text-[28px] font-extrabold leading-tight">{title}</h2>
        {sub && <p className="text-grijs text-[14px] sm:text-base mt-0.5">{sub}</p>}
      </div>
      {to && <Link to={to} className="text-sm font-semibold text-vuur hover:underline shrink-0 inline-flex items-center">Bekijk alles <Icon.Chevron size={16} /></Link>}
    </div>
  );
}

export function Stars({ n, size = 16 }: { n: number; size?: number }) {
  return (
    <span className="inline-flex text-gloed" aria-label={`${n} van 5 sterren`}>
      {[1, 2, 3, 4, 5].map((i) => <Icon.Star key={i} size={size} fill={i <= n ? 'currentColor' : 'none'} />)}
    </span>
  );
}

export function PointsBadge({ points, className = '' }: { points: number; className?: string }) {
  if (!points) return null;
  return <span className={`badge bg-gloed-soft text-gloed-inkt gap-1 ${className}`}>🐉 +{points} punten</span>;
}
