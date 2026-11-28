/**
 * Prints fresh secrets for .env:
 *
 *   pnpm keys
 */
import { randomBytes } from 'node:crypto';

console.log(`CLIENT_KEY=${randomBytes(24).toString('base64url')}`);
console.log(`TOKEN_KEY=${randomBytes(32).toString('base64url')}`);
