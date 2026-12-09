import type { DecisionAnswer, DecisionRequest, DecisionResult } from './ai/types';

export interface LoggerOptions {
  raw?: boolean;
  color?: boolean;
  write?: (line: string) => void;
}

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  blue: '\x1b[34m',
  red: '\x1b[31m'
} as const;

const OPCODE_NAMES = new Map<number, string>([
  [0x00, 'CreateCharacter'],
  [0x02, 'WalkRequest'],
  [0x06, 'DoubleClick'],
  [0x11, 'MobileStatus'],
  [0x1b, 'LoginConfirm'],
  [0x1c, 'AsciiSpeech'],
  [0x1d, 'RemoveEntity'],
  [0x20, 'DrawPlayer'],
  [0x21, 'MovementRejected'],
  [0x22, 'MovementAck'],
  [0x25, 'AddItemToContainer'],
  [0x34, 'StatusQuery'],
  [0x3a, 'SkillUpdate'],
  [0x3c, 'ContainerContents'],
  [0x53, 'CharacterEntryRejected'],
  [0x55, 'LoginComplete'],
  [0x5d, 'PlayCharacter'],
  [0x6c, 'TargetCursor'],
  [0x73, 'Ping'],
  [0x77, 'UpdateMobile'],
  [0x78, 'DrawMobile'],
  [0x80, 'AccountLogin'],
  [0x82, 'LoginRejected'],
  [0x8c, 'GameServerRelay'],
  [0x91, 'GameServerLogin'],
  [0x98, 'MobileName'],
  [0xa0, 'SelectServer'],
  [0xa8, 'ServerList'],
  [0xa9, 'CharacterList'],
  [0xad, 'SpeechRequest'],
  [0xae, 'UnicodeSpeech'],
  [0xb0, 'SendGump'],
  [0xb9, 'SupportedFeatures'],
  [0xbd, 'ClientVersion'],
  [0xbf, 'ExtendedCommand'],
  [0xc1, 'ClilocMessage'],
  [0xd6, 'ObjectProperties'],
  [0xdd, 'CompressedGump'],
  [0xef, 'LoginSeed'],
  [0xf3, 'WorldItem']
]);

function formatTime(): string {
  return new Date().toISOString().slice(11, 23);
}

function formatHex(packet: Buffer, maxBytes = 64): string {
  const slice = packet.subarray(0, maxBytes);
  const hex = Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
  return packet.length > maxBytes ? `${hex} ... (+${packet.length - maxBytes}B)` : hex;
}

function formatAnswer(answer: DecisionAnswer): string {
  if (answer.type === 'noul') return `noul=${(answer.noul * 100).toFixed(1)}%`;
  if (answer.type === 'choice') {
    const probs = Object.entries(answer.probabilities)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}:${(v * 100).toFixed(0)}%`)
      .join(', ');
    return `choice="${answer.choice}" (${(answer.confidence * 100).toFixed(1)}%) [${probs}]`;
  }
  return `score=${answer.score} (${(answer.confidence * 100).toFixed(1)}%)`;
}

export class IdaaLogger {
  private readonly raw: boolean;
  private readonly color: boolean;
  private readonly write: (line: string) => void;

  constructor(options: LoggerOptions = {}) {
    this.raw = options.raw ?? false;
    this.color = options.color ?? Boolean(process.stdout.isTTY);
    this.write = options.write ?? ((line) => console.log(line));
  }

  private paint(code: string, text: string): string {
    return this.color ? `${code}${text}${ANSI.reset}` : text;
  }

  private emit(tag: string, color: string, headline: string, details: string[] = []): void {
    const prefix = `${this.paint(ANSI.dim, formatTime())} ${this.paint(`${ANSI.bold}${color}`, tag)}`;
    this.write(`${prefix} ${headline}`);
    for (const line of details) {
      this.write(`  ${this.paint(ANSI.dim, '│')} ${line}`);
    }
  }

  agent(message: string, details: string[] = []): void {
    this.emit('[AGENT  ]', ANSI.blue, message, details);
  }

  error(message: string, details: string[] = []): void {
    this.emit('[ERROR  ]', ANSI.red, message, details);
  }

  aiRequest(provider: string, model: string, request: DecisionRequest): void {
    const questionLines = Object.entries(request.questions).map(([name, q]) => {
      if (q.type === 'choice')
        return `${name} (choice): ${q.instructions ?? ''} [${Object.keys(q.criteria).join(' | ')}]`;
      if (q.type === 'score') return `${name} (score): ${q.instructions ?? ''} [0..${q.criteria.length - 1}]`;
      return `${name} (noul): ${q.instructions ?? ''}`;
    });
    const options = Object.entries(request.questions).flatMap(([, q]) =>
      q.type === 'choice' ? Object.entries(q.criteria).map(([key, text]) => `  - ${key}: ${text}`) : []
    );
    const details = [`state: ${JSON.stringify(request.state)}`, ...questionLines.map((l) => `q: ${l}`), ...options];
    this.emit('[AI    →]', ANSI.cyan, `${provider}/${model}`, details);
  }

  aiResponse(result: DecisionResult): void {
    const tokens = result.usage
      ? ` tokens(in=${result.usage.inputTokens ?? '?'}, out=${result.usage.outputTokens ?? '?'})`
      : '';
    const details = Object.entries(result.answers).map(([name, answer]) => `${name}: ${formatAnswer(answer)}`);
    if (this.raw) {
      if (result.rawRequest !== undefined) details.push(`rawRequest: ${JSON.stringify(result.rawRequest)}`);
      if (result.rawResponse !== undefined) details.push(`rawResponse: ${JSON.stringify(result.rawResponse)}`);
    }
    this.emit('[AI    ←]', ANSI.green, `${result.provider}/${result.model} (${result.latencyMs}ms${tokens})`, details);
  }

  shardOut(message: string, details: string[] = []): void {
    this.emit('[SHARD →]', ANSI.yellow, message, details);
  }

  shardIn(message: string, details: string[] = []): void {
    this.emit('[SHARD ←]', ANSI.magenta, message, details);
  }

  shardPacket(direction: 'in' | 'out', packet: Buffer): void {
    const opcode = packet[0] ?? 0;
    const hexOpcode = `0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`;
    const name = OPCODE_NAMES.get(opcode) ?? 'Packet';
    const summary = `${name} (${hexOpcode}, ${packet.length}B)`;
    const details = this.raw ? [`hex: ${formatHex(packet)}`] : [];
    if (direction === 'out') this.shardOut(summary, details);
    else this.shardIn(summary, details);
  }
}
