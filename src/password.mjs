// Argon2id with the settings OWASP lists as a minimum: 19 MiB of memory, 2 passes.
import { argon2id, argon2Verify } from './vendor/argon2/index.mjs';
import { oldHash, same } from './util.mjs';
export const hashPassword = password => argon2id({ password, salt: crypto.getRandomValues(new Uint8Array(16)), parallelism: 1, iterations: 2, memorySize: 19456, hashLength: 32, outputType: 'encoded' });
// Logins made before Argon2id still work once; `upgrade` then holds the new hash to store.
export async function checkPassword(password, user) {
  if (!password) return { ok: false };
  if (!user) { await hashPassword(password); return { ok: false }; } // same work, so timing does not reveal which emails exist
  if (user.hash.startsWith('$argon2id$')) return { ok: await argon2Verify({ password, hash: user.hash }) };
  const ok = same(await oldHash(password, user.salt), user.hash);
  return { ok, upgrade: ok ? await hashPassword(password) : null };
}
