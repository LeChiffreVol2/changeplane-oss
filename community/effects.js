import { createHmac } from 'node:crypto';
import { CollectionError } from './portable.js';
export { effectLimits, prepareEffects } from './effect-engine.js';

// Producer helper only. Use a fresh secret per collection boundary. Neither
// the secret nor raw source identifiers belong in the evidence files.
export function effectToken(secret, purpose, ...parts) {
  if (!(Buffer.isBuffer(secret) && secret.length >= 32 && typeof purpose === 'string' && /^[a-z][a-z-]{0,31}$/u.test(purpose)
    && parts.length > 0 && parts.every(x => typeof x === 'string' && x.length > 0 && x.length <= 512))) throw new CollectionError('OUTCOME_EFFECT_INVALID');
  return createHmac('sha256', secret).update(JSON.stringify(['changeplane.effects.v1', purpose, ...parts])).digest('hex');
}
