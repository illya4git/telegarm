import { Err, type ErrorRes } from '@telegarm/protocol';

/**
 * Shape of mtcute's RpcError. It is not exported from the package root, so it
 * is matched structurally instead of with `instanceof`.
 */
export interface RpcErrorLike {
  code: number;
  text: string;
  seconds?: number;
}

export function asRpc(e: unknown): RpcErrorLike | undefined {
  if (e instanceof Error && e.constructor.name === 'RpcError') {
    const { code, text } = e as Partial<RpcErrorLike>;
    if (typeof code === 'number' && typeof text === 'string') return e as unknown as RpcErrorLike;
  }
  return undefined;
}

export const isRpc = (e: unknown, text: string): boolean => asRpc(e)?.text === text;

const STATUS: Partial<Record<Err, number>> = {
  [Err.Internal]: 500,
  [Err.ClientKey]: 401,
  [Err.Session]: 401,
  [Err.Token]: 401,
  [Err.WrongState]: 409,
  [Err.RateLimit]: 429,
  [Err.Flood]: 429,
  [Err.Capacity]: 503,
  [Err.Version]: 426,
};

/** An error that is safe to show to the client. */
export class ApiError extends Error {
  readonly code: Err;
  readonly wait: number | undefined;

  constructor(code: Err, message: string, wait?: number) {
    super(message);
    this.code = code;
    this.wait = wait;
  }

  get status(): number {
    return STATUS[this.code] ?? 400;
  }

  toJSON(): ErrorRes {
    return { e: this.code, m: this.message, ...(this.wait ? { w: this.wait } : {}) };
  }
}

const TOKEN_DEAD = [
  'AUTH_KEY_UNREGISTERED',
  'AUTH_KEY_INVALID',
  'AUTH_KEY_PERM_EMPTY',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN',
] as const;

/** Maps Telegram RPC errors onto protocol errors; anything else is internal. */
export function fromTelegram(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const rpc = asRpc(e);
  if (!rpc) return new ApiError(Err.Internal, 'Proxy error');

  const { text } = rpc;
  if (text.startsWith('FLOOD_WAIT_') || text.startsWith('FLOOD_PREMIUM_WAIT_')) {
    return new ApiError(Err.Flood, 'Too many tries', rpc.seconds ?? Number(text.split('_').pop()));
  }
  if ((TOKEN_DEAD as readonly string[]).includes(text)) return new ApiError(Err.Token, 'Signed out');
  switch (text) {
    case 'PHONE_NUMBER_INVALID':
      return new ApiError(Err.PhoneInvalid, 'Bad number');
    case 'PHONE_NUMBER_BANNED':
    case 'PHONE_NUMBER_FLOOD':
      return new ApiError(Err.PhoneInvalid, 'Number blocked');
    case 'PHONE_CODE_INVALID':
    case 'PHONE_CODE_EMPTY':
      return new ApiError(Err.CodeInvalid, 'Wrong code');
    case 'PHONE_CODE_EXPIRED':
      return new ApiError(Err.CodeExpired, 'Code expired');
    case 'PASSWORD_HASH_INVALID':
      return new ApiError(Err.PasswordInvalid, 'Wrong password');
  }
  return new ApiError(Err.Internal, `TG ${rpc.code}`);
}
