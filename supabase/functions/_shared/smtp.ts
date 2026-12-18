// Minimal SMTP client (RFC 5321) for sending through a mailbox such as Gmail with an app password.
// Implicit TLS on port 465 (SMTP_SECURE=true, the default). Plain connections are only for the local test harness.
// Uses node:tls / node:net, which Deno and the Supabase Edge Runtime provide; outbound port 465 is used because
// Supabase blocks 25 and 587.
import * as net from 'node:net';
import * as tls from 'node:tls';

export interface SmtpConfig { host: string; port: number; secure: boolean; user: string; pass: string }
export interface SmtpMessage {
  from: string; to: string; replyTo?: string; subject: string; html: string; text: string;
  headers?: Record<string, string>; messageId: string;
}
/** An SMTP error with its reply code (0 = connection problem). */
export class SmtpError extends Error {
  constructor(message: string, public code: number, public enhanced = '') { super(message); }
}

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const wrap76 = (s: string) => s.replace(/.{1,76}/g, '$&\r\n');
/** RFC 2047 encoded word for headers with non-ASCII characters. */
const encWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
/** "Name <addr>" → display name encoded, address kept. */
function encAddress(a: string) {
  const m = a.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (!m) return a.trim();
  const name = m[1]!.replace(/^"|"$/g, '');
  return name ? `${/^[\w .-]*$/.test(name) ? name : encWord(name)} <${m[2]}>` : `<${m[2]}>`;
}
export const bareAddress = (a: string) => (a.match(/<([^>]+)>/)?.[1] ?? a).trim();

/** The complete MIME message (multipart/alternative: plain text + HTML, both base64 so no line needs dot-stuffing). */
export function buildMime(m: SmtpMessage, date = new Date()) {
  const boundary = `nd-${crypto.randomUUID()}`;
  const head: string[] = [
    `From: ${encAddress(m.from)}`, `To: ${m.to}`, ...(m.replyTo ? [`Reply-To: ${encAddress(m.replyTo)}`] : []),
    `Subject: ${encWord(m.subject)}`, `Date: ${date.toUTCString().replace('GMT', '+0000')}`, `Message-ID: ${m.messageId}`,
    'MIME-Version: 1.0', ...Object.entries(m.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(body))}`;
  return `${head.join('\r\n')}\r\n\r\n${part('text/plain', m.text)}${part('text/html', m.html)}--${boundary}--\r\n`;
}

/** Sends one message. Resolves when the server accepted it (250 after DATA). */
export async function smtpSend(cfg: SmtpConfig, m: SmtpMessage, timeoutMs = 10_000): Promise<void> {
  let sock: net.Socket;
  let buf = '';
  let lines: string[] = [];
  const replies: string[] = [];
  let pending: { resolve: (r: string) => void; reject: (e: Error) => void } | null = null;
  let failure: Error | null = null;
  const fail = (e: Error) => {
    failure ??= e;
    if (pending) { const p = pending; pending = null; p.reject(failure); }
  };
  const onData = (chunk: { toString(enc?: string): string }) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      lines.push(line);
      // The last line of a reply has a space (not a dash) after the code.
      if (/^\d{3}(?: |$)/.test(line)) {
        const r = lines.join('\n'); lines = [];
        if (pending) { const p = pending; pending = null; p.resolve(r); } else replies.push(r);
      }
    }
  };
  const reply = () => new Promise<string>((resolve, reject) => {
    if (replies.length) return resolve(replies.shift()!);
    if (failure) return reject(failure);
    pending = { resolve, reject };
  });
  const expect = async (cmd: string | null, ok: number[], what: string) => {
    if (cmd !== null) sock.write(cmd + '\r\n');
    const r = await reply();
    const code = Number(r.slice(0, 3));
    if (!ok.includes(code)) {
      const text = r.split('\n').map((l) => l.slice(4)).join(' ');
      throw new SmtpError(`${what}: ${code} ${text}`.slice(0, 400), code, text.match(/\b[245]\.\d{1,3}\.\d{1,3}\b/)?.[0] ?? '');
    }
    return r;
  };

  await new Promise<void>((resolve, reject) => {
    const ready = () => resolve();
    sock = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, ready) : net.connect({ host: cfg.host, port: cfg.port }, ready);
    sock.on('data', onData);
    sock.on('error', (e) => { fail(new SmtpError(`Verbinding met ${cfg.host}:${cfg.port} mislukt: ${e.message}`, 0)); reject(failure); });
    sock.on('close', () => fail(new SmtpError('Verbinding onverwacht gesloten', 0)));
    sock.setTimeout(timeoutMs, () => { fail(new SmtpError(`Geen antwoord van ${cfg.host} binnen ${timeoutMs / 1000} s`, 0)); reject(failure); sock.destroy(); });
  });
  try {
    await expect(null, [220], 'Begroeting');
    await expect('EHLO nachtdraken', [250], 'EHLO');
    await expect('AUTH PLAIN ' + b64(`\u0000${cfg.user}\u0000${cfg.pass}`), [235], 'Inloggen');
    await expect(`MAIL FROM:<${bareAddress(m.from)}>`, [250], 'Afzender');
    await expect(`RCPT TO:<${m.to}>`, [250, 251], 'Ontvanger');
    await expect('DATA', [354], 'DATA');
    sock!.write(buildMime(m) + '.\r\n');
    await expect(null, [250], 'Bericht');
    sock!.write('QUIT\r\n');
  } finally {
    sock!.end();
    sock!.destroy();
  }
}
