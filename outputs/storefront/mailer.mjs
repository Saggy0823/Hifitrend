// Minimal SMTP-over-TLS sender (port 465), so the project needs no npm packages.
import tls from 'node:tls';

export const mailConfigured = () => !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

export function sendMail({ to, subject, text }) {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass } = process.env;
  const from = process.env.MAIL_FROM || user;
  if (/[\r\n<>]/.test(to + from + subject)) return Promise.reject(new Error('Invalid email header.'));
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port: Number(process.env.SMTP_PORT || 465), servername: host });
    const body = Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\r\n');
    const message = [`From: HiFi Trend 17 <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body, '.'].join('\r\n');
    // [expected reply code, what to send after receiving it]
    const steps = [
      [220, 'EHLO storefront'],
      [250, `AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`],
      [235, `MAIL FROM:<${from}>`],
      [250, `RCPT TO:<${to}>`],
      [250, 'DATA'],
      [354, message],
      [250, 'QUIT'],
    ];
    let buffer = '';
    const fail = err => { socket.destroy(); reject(err); };
    socket.setEncoding('utf8');
    socket.setTimeout(15000, () => fail(new Error('Mail server timed out.')));
    socket.on('error', fail);
    socket.on('close', () => reject(new Error('Mail server closed the connection.')));
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        if (line[3] === '-') continue; // more lines of the same reply follow
        const step = steps.shift();
        if (!step) return;
        if (Number(line.slice(0, 3)) !== step[0]) return fail(new Error(`Mail server replied: ${line.trim()}`));
        socket.write(`${step[1]}\r\n`);
        if (!steps.length) { resolve(); socket.end(); }
      }
    });
  });
}
