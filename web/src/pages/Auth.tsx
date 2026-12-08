import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useConfig, useMe, useTitle, useToast } from '../lib/store';
import type { Me } from '../lib/types';
import { Field, Icon, Logo, Spinner } from '../components/ui';

function AuthShell({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="container-x py-10 sm:py-16">
      <div className="mx-auto max-w-md">
        <div className="card p-6 sm:p-8">
          <Logo small />
          <h1 className="mt-5 text-3xl font-extrabold">{title}</h1>
          {sub && <p className="text-grijs mt-1">{sub}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </div>
    </div>
  );
}

function safeReturn(v: string | null) { return v && v.startsWith('/') && !v.startsWith('//') ? v : null; }

export function Login() {
  useTitle('Inloggen');
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api.post<{ user: Me }>('/auth/login', { email, password });
      await qc.invalidateQueries();
      nav(safeReturn(sp.get('terug')) ?? (r.user.role === 'customer' ? '/account' : '/beheer'), { replace: true });
    } catch (err) { setError((err as ApiError).message); setBusy(false); }
  }
  return (
    <AuthShell title="Inloggen" sub="Welkom terug! Log in om je punten en bestellingen te zien.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="E-mailadres" htmlFor="em"><input id="em" type="email" className="input" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Wachtwoord" htmlFor="pw"><input id="pw" type="password" className="input" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <p className="rounded-xl bg-rood-soft px-3 py-2 text-sm font-medium" role="alert">{error}</p>}
        <button className="btn-primary w-full h-12" disabled={busy}>{busy ? <Spinner /> : 'Inloggen'}</button>
      </form>
      <div className="mt-5 flex justify-between text-sm">
        <Link to="/wachtwoord-vergeten" className="font-semibold text-grijs hover:text-inkt">Wachtwoord vergeten?</Link>
        <Link to={`/registreren${sp.get('terug') ? `?terug=${encodeURIComponent(sp.get('terug')!)}` : ''}`} className="font-semibold text-vuur">Account aanmaken</Link>
      </div>
    </AuthShell>
  );
}

export function Register() {
  useTitle('Account aanmaken');
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: cfg } = useConfig();
  const [f, setF] = useState({ name: '', email: sp.get('email') ?? '', password: '', phone: '', birthDate: '', marketing: false, acceptTerms: false });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(null);
    if (!f.acceptTerms) return setError('Ga akkoord met de voorwaarden en het privacybeleid.');
    setBusy(true);
    try {
      const r = await api.post<{ needsConfirmation: boolean }>('/auth/register', { ...f, birthDate: f.birthDate || null });
      if (r.needsConfirmation) { setConfirm(f.email); setBusy(false); return; }
      await qc.invalidateQueries();
      nav(safeReturn(sp.get('terug')) ?? '/account?welkom=1', { replace: true });
    } catch (err) { setError((err as ApiError).message); setBusy(false); }
  }
  if (confirm) return (
    <AuthShell title="Bevestig je e-mailadres">
      <p className="rounded-xl bg-groen-soft p-4">We hebben een bevestigingslink gestuurd naar <strong>{confirm}</strong>. Klik op de link in die e-mail om je account te activeren. Kijk ook in je spam.</p>
      <p className="mt-5 text-sm text-center"><Link to="/inloggen" className="font-semibold text-vuur">Naar inloggen</Link></p>
    </AuthShell>
  );
  return (
    <AuthShell title="Account aanmaken" sub={cfg?.loyalty.enabled ? <>Spaar punten bij elke bestelling{cfg.loyalty.welcomePoints ? <> en krijg er direct <strong className="text-inkt">{cfg.loyalty.welcomePoints}</strong> cadeau</> : ''}.</> : 'Bestel sneller en bekijk je bestelgeschiedenis.'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Naam" htmlFor="n"><input id="n" className="input" autoComplete="name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="E-mailadres" htmlFor="e"><input id="e" type="email" className="input" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Wachtwoord" hint="Minimaal 8 tekens" htmlFor="p"><input id="p" type="password" className="input" autoComplete="new-password" minLength={8} required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Telefoon (optioneel)" htmlFor="t"><input id="t" type="tel" className="input" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Geboortedatum (optioneel)" htmlFor="b"><input id="b" type="date" className="input" value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} /></Field>
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={f.marketing} onChange={(e) => setF({ ...f, marketing: e.target.checked })} /> Ja, stuur me aanbiedingen en nieuws per e-mail. Afmelden kan altijd.</label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={f.acceptTerms} onChange={(e) => setF({ ...f, acceptTerms: e.target.checked })} /> <span>Ik ga akkoord met de <Link to="/voorwaarden" target="_blank" className="underline">voorwaarden</Link> en het <Link to="/privacy" target="_blank" className="underline">privacybeleid</Link>.</span></label>
        {error && <p className="rounded-xl bg-rood-soft px-3 py-2 text-sm font-medium" role="alert">{error}</p>}
        <button className="btn-primary w-full h-12" disabled={busy}>{busy ? <Spinner /> : 'Account aanmaken'}</button>
      </form>
      <p className="mt-5 text-sm text-center">Al een account? <Link to="/inloggen" className="font-semibold text-vuur">Inloggen</Link></p>
    </AuthShell>
  );
}

export function Forgot() {
  useTitle('Wachtwoord vergeten');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AuthShell title="Wachtwoord vergeten" sub="We sturen je een link om een nieuw wachtwoord in te stellen.">
      {sent ? <p className="rounded-xl bg-groen-soft p-4">Als er een account bij <strong>{email}</strong> hoort, ontvang je binnen een paar minuten een e-mail. Kijk ook in je spam.</p> : (
        <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { await api.post('/auth/forgot', { email }); setSent(true); } catch (err) { setError((err as ApiError).message); } setBusy(false); }}>
          <Field label="E-mailadres" htmlFor="em"><input id="em" type="email" className="input" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <p className="text-sm text-rood font-medium">{error}</p>}
          <button className="btn-primary w-full h-12" disabled={busy}>{busy ? <Spinner /> : 'Stuur herstellink'}</button>
        </form>
      )}
      <p className="mt-5 text-sm text-center"><Link to="/inloggen" className="font-semibold">Terug naar inloggen</Link></p>
    </AuthShell>
  );
}

export function Reset() {
  useTitle('Nieuw wachtwoord');
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AuthShell title="Nieuw wachtwoord instellen">
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { await api.post('/auth/reset', { tokenHash: sp.get('token_hash'), password: pw }); toast.show('Je wachtwoord is gewijzigd. Log nu in.'); nav('/inloggen'); } catch (err) { setError((err as ApiError).message); setBusy(false); } }}>
        <Field label="Nieuw wachtwoord" hint="Minimaal 8 tekens" htmlFor="pw"><input id="pw" type="password" className="input" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {error && <p className="text-sm text-rood font-medium">{error}</p>}
        <button className="btn-primary w-full h-12" disabled={busy}>{busy ? <Spinner /> : 'Opslaan'}</button>
      </form>
    </AuthShell>
  );
}

export function Verify() {
  useTitle('E-mail bevestigen');
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const { me } = useMe();
  const [state, setState] = useState<{ ok: boolean; msg: string } | null>(null);
  useEffect(() => {
    api.post('/auth/verify', { tokenHash: sp.get('token_hash'), type: sp.get('type') })
      .then(() => { setState({ ok: true, msg: 'Je e-mailadres is bevestigd. Bestellingen die je eerder als gast met dit adres plaatste, staan nu ook in je account.' }); qc.invalidateQueries(); })
      .catch((e) => setState({ ok: false, msg: (e as ApiError).message }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AuthShell title="E-mailadres bevestigen">
      {!state ? <Spinner /> : <div className="flex gap-3"><span className={state.ok ? 'text-groen' : 'text-rood'}>{state.ok ? <Icon.Check /> : <Icon.X />}</span><p>{state.msg}</p></div>}
      <Link to={me ? '/account' : '/inloggen'} className="btn-dark mt-6">{me ? 'Naar mijn account' : 'Inloggen'}</Link>
    </AuthShell>
  );
}
