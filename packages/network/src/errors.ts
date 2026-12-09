export class CommandRejected extends Error {
  constructor(
    readonly code: 'vendor-insufficient-funds' | 'item-drop-rejected' | 'item-transfer-rejected' | 'equipment-rejected',
    message: string
  ) {
    super(message);
    this.name = 'CommandRejected';
  }
}

const LOGIN_REJECTION_REASONS: Record<number, string> = {
  0: 'invalid account or password',
  1: 'account already in use',
  2: 'account blocked',
  3: 'incorrect password',
  4: 'communication problem',
  5: 'IGR concurrency limit reached',
  6: 'IGR time limit reached',
  7: 'IGR authentication failed'
};

export class LoginRejected extends Error {
  readonly label: string;

  constructor(readonly reason: number) {
    const label = LOGIN_REJECTION_REASONS[reason] ?? 'unknown reason';
    super(`Shard rejected login (reason ${reason}: ${label})`);
    this.name = 'LoginRejected';
    this.label = label;
  }
}
