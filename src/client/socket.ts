import { io, type Socket } from 'socket.io-client';
import { cookieHeader, type AuthSource, type Settings } from '../config.js';
import { MilanoteError } from './errors.js';

const CONNECT_TIMEOUT_MS = 10_000;
const ACK_TIMEOUT_MS = 10_000;

export type Emit = (action: object) => Promise<void>;

/** What the facade needs on the socket side (replaceable by a fake in tests). */
export interface SocketLike {
  withConnection<T>(userId: string, fn: (emit: Emit) => Promise<T>): Promise<T>;
}

/**
 * socket.io write channel (`action` event). One connection per write operation,
 * closed afterwards: writes are rare, and this avoids managing a long-lived session.
 * The `{status:200}` acknowledgement does not prove the write: the caller must read back over REST.
 */
export class ActionSocket implements SocketLike {
  constructor(
    private readonly settings: Settings,
    private readonly auth: AuthSource,
  ) {}

  async withConnection<T>(userId: string, fn: (emit: Emit) => Promise<T>): Promise<T> {
    const socket: Socket = io(this.settings.baseUrl, {
      path: '/socket.io',
      query: { userId },
      transports: ['websocket'],
      extraHeaders: { cookie: cookieHeader(this.auth.current().auth) },
      reconnection: false,
      timeout: CONNECT_TIMEOUT_MS,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (err: Error) =>
          reject(new MilanoteError(`Connexion socket Milanote impossible : ${err.message}`)),
        );
      });
      const emit: Emit = async (action) => {
        const ack = (await socket.timeout(ACK_TIMEOUT_MS).emitWithAck('action', action)) as { status?: number } | undefined;
        if (!ack || ack.status !== 200) {
          throw new MilanoteError(`Action refused by Milanote (ack ${JSON.stringify(ack)})`, ack?.status);
        }
      };
      return await fn(emit);
    } finally {
      socket.disconnect();
    }
  }
}
