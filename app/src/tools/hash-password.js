#!/usr/bin/env node
// Pemakaian: node src/tools/hash-password.js <username> [admin|viewer]
// Password dibaca dari prompt tersembunyi (atau stdin bila bukan TTY) — tidak pernah lewat argumen.
// Output (satu baris): username:role:hash  -> tambahkan ke secrets/ui_users.txt
import readline from 'node:readline';
import { hashPassword } from '../auth/passwords.js';
import { ROLES } from '../auth/users.js';

const [username, role = 'admin'] = process.argv.slice(2);
if (!username || !/^[A-Za-z0-9._@-]{1,64}$/.test(username) || !ROLES.includes(role)) {
  console.error(`Pemakaian: hash-password <username> [${ROLES.join('|')}]`);
  process.exit(2);
}

function readHidden(prompt) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin });
      rl.once('line', (l) => { rl.close(); resolve(l); });
      rl.once('close', () => resolve(''));
      return;
    }
    process.stderr.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    let buf = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n' || c === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(buf);
        }
        if (c === '\u0003') { process.stderr.write('\n'); process.exit(130); }
        if (c === '\u007f') buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    process.stdin.on('data', onData);
  });
}

const password = await readHidden('Password: ');
if (password.length < 12) {
  console.error('Password minimal 12 karakter.');
  process.exit(1);
}
if (process.stdin.isTTY) {
  const again = await readHidden('Ulangi password: ');
  if (again !== password) {
    console.error('Password tidak sama.');
    process.exit(1);
  }
}
console.log(`${username}:${role}:${await hashPassword(password)}`);
