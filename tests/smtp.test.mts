// SMTP client (_shared/smtp.ts) against an imitation SMTP server on localhost. No real mail is sent.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { smtpSend, SmtpError, buildMime } from '../supabase/functions/_shared/smtp.ts';

type Behaviour = { auth?: 'ok' | 'bad'; rcpt?: 'ok' | 'reject' | 'later'; silent?: boolean };
const received: { from: string; to: string; data: string; auth: string }[] = [];
let behaviour: Behaviour = {};
const server = net.createServer((s) => {
  s.on('error', () => {});   // the client may hang up abruptly (timeouts)
  if (behaviour.silent) return;           // never greets → client must time out
  let buf = '', inData = false, cur = { from: '', to: '', data: '', auth: '' };
  s.write('220 nep.smtp ESMTP\r\n');
  s.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (inData) {
        if (line === '.') { inData = false; received.push(cur); s.write('250 2.0.0 OK queued\r\n'); }
        else cur.data += line + '\r\n';
        continue;
      }
      if (/^EHLO/.test(line)) s.write('250-nep.smtp\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
      else if (/^AUTH PLAIN /.test(line)) { cur.auth = Buffer.from(line.slice(11), 'base64').toString(); s.write(behaviour.auth === 'bad' ? '535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 https://support.google.com\r\n' : '235 2.7.0 Accepted\r\n'); }
      else if (/^MAIL FROM:/.test(line)) { cur.from = line.slice(10); s.write('250 2.1.0 OK\r\n'); }
      else if (/^RCPT TO:/.test(line)) { cur.to = line.slice(8); s.write(behaviour.rcpt === 'reject' ? '550 5.1.1 The email account that you tried to reach does not exist.\r\n' : behaviour.rcpt === 'later' ? '421 4.7.0 Try again later\r\n' : '250 2.1.5 OK\r\n'); }
      else if (line === 'DATA') { inData = true; s.write('354 Go ahead\r\n'); }
      else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
    }
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as net.AddressInfo).port;
after(() => server.close());
const cfg = { host: '127.0.0.1', port, secure: false, user: 'winkel@gmail.com', pass: 'app-wachtwoord' };
const msg = { from: 'Nachtdraken <winkel@gmail.com>', to: 'klant@example.com', replyTo: 'info@outlook.com', subject: 'Je bestelling is onderweg! 🚀',
  html: '<p>Hoi Één,</p>\n.<p>punt aan het begin</p>', text: 'Hoi Één,\n.punt', messageId: '<abc@nachtdraken.mail>', headers: { 'List-Unsubscribe': '<https://x/y>' } };
const decode = (data: string, type: string) => {
  const part = data.split(/--nd-[^\r\n]+\r\n/).find((p) => p.includes(`Content-Type: ${type}`))!;
  return Buffer.from(part.split('\r\n\r\n')[1]!.replace(/\s|--.*$/g, ''), 'base64').toString('utf8');
};

test('smtp: logs in, sends a multipart message with UTF-8 subject, text and HTML', async () => {
  behaviour = {};
  await smtpSend(cfg, msg);
  const m = received.at(-1)!;
  assert.equal(m.auth, '\u0000winkel@gmail.com\u0000app-wachtwoord');
  assert.equal(m.from, '<winkel@gmail.com>');
  assert.equal(m.to, '<klant@example.com>');
  assert.match(m.data, /^From: Nachtdraken <winkel@gmail.com>\r\n/m);
  assert.match(m.data, /^Reply-To: <?info@outlook.com>?\r\n/m);
  assert.match(m.data, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(m.data, /^Message-ID: <abc@nachtdraken.mail>\r\n/m);
  assert.match(m.data, /^List-Unsubscribe: <https:\/\/x\/y>\r\n/m);
  const subj = Buffer.from(m.data.match(/^Subject: =\?UTF-8\?B\?(.+)\?=/m)![1]!, 'base64').toString();
  assert.equal(subj, msg.subject);
  assert.equal(decode(m.data, 'text/plain'), msg.text);
  assert.equal(decode(m.data, 'text/html'), msg.html, 'lines starting with a dot survive');
  assert.ok(m.data.split('\r\n').every((l) => l.length <= 998), 'line length limit');
});

test('smtp: wrong password → 535 error; unknown recipient → 550; busy → 4xx', async () => {
  behaviour = { auth: 'bad' };
  await assert.rejects(smtpSend(cfg, msg), (e: any) => e instanceof SmtpError && e.code === 535 && /Inloggen/.test(e.message) && e.enhanced === '5.7.8');
  behaviour = { rcpt: 'reject' };
  await assert.rejects(smtpSend(cfg, msg), (e: any) => e.code === 550 && /^Ontvanger/.test(e.message) && e.enhanced === '5.1.1');
  behaviour = { rcpt: 'later' };
  await assert.rejects(smtpSend(cfg, msg), (e: any) => e.code === 421);
});

test('smtp: no answer → times out with code 0 (temporary); refused connection → code 0', async () => {
  behaviour = { silent: true };
  const t = Date.now();
  await assert.rejects(smtpSend(cfg, msg, 400), (e: any) => e instanceof SmtpError && e.code === 0);
  assert.ok(Date.now() - t < 2000);
  behaviour = {};
  await assert.rejects(smtpSend({ ...cfg, port: 1 }, msg, 1000), (e: any) => e.code === 0);
});

test('smtp: MIME builder keeps non-ASCII sender names readable', () => {
  const m = buildMime({ ...msg, from: 'Nachtdraken Bezorging <a@b.nl>' });
  assert.match(m, /^From: Nachtdraken Bezorging <a@b.nl>/m);
  assert.match(buildMime({ ...msg, from: 'Café Één <a@b.nl>' }), /^From: =\?UTF-8\?B\?.+\?= <a@b.nl>/m);
});

// Real TLS handshake with Gmail on port 465 with a deliberately wrong login: proves the TLS path works and that Gmail
// answers 535. Sends nothing. Skipped when offline or with SKIP_NETWORK=1.
test('smtp: real TLS connection to smtp.gmail.com:465 (wrong login on purpose)', { skip: process.env.SKIP_NETWORK === '1' }, async () => {
  await assert.rejects(smtpSend({ host: 'smtp.gmail.com', port: 465, secure: true, user: 'bestaat-niet-nd@gmail.com', pass: 'fout' }, msg, 8000),
    (e: any) => e instanceof SmtpError && (e.code === 535 || e.code === 534), );
});
