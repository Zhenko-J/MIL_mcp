export class MilanoteError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'MilanoteError';
  }
}

/** Expired session or invalid cookie: the user must renew the session. */
export class MilanoteAuthError extends MilanoteError {
  constructor(status: number) {
    super(
      `Milanote session refused (HTTP ${status}). Renew the session: "npm run session" in the server folder ` +
        '(no need to restart Claude), or copy the "__Secure-milanote.session_token" cookie into MILANOTE_SESSION_TOKEN (see README).',
      status,
    );
    this.name = 'MilanoteAuthError';
  }
}

export class MilanoteConfigError extends MilanoteError {
  constructor(message: string) {
    super(message);
    this.name = 'MilanoteConfigError';
  }
}

/**
 * Write sent but not confirmed on read-back: the socket acknowledgement proves nothing.
 * `subject` = element or group concerned; `detail` = what is missing (absent, different content…).
 */
export class MilanoteUnconfirmedWriteError extends MilanoteError {
  constructor(
    readonly subject: string,
    detail = 'not found on read-back',
  ) {
    super(
      `Write not confirmed: ${subject} ${detail}. ` +
        'No automatic retry: check in Milanote (get_board) before running again, to avoid creating a duplicate.',
    );
    this.name = 'MilanoteUnconfirmedWriteError';
  }
}

export class MilanoteWriteDisabledError extends MilanoteError {
  constructor() {
    super('Writes disabled. Set MILANOTE_ENABLE_WRITE=1 to allow them, or use dry_run.');
    this.name = 'MilanoteWriteDisabledError';
  }
}
