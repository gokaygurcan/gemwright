import { randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { ActionClock } from './action-clock';
import { characterList, serverList } from './characters';
import { purchaseItem, requestAnimalPurchase } from './commerce';
import type { ConnectionConfig } from './connection';
import { clientVersion } from './connection';
import { timed } from './diagnostics';
import { LoginRejected } from './errors';
import { ExecutionBoundary } from './execution-boundary';
import { offersReply } from './gumps';
import { dropAtFeet, equipItem, giveToMobile, moveItem } from './items';
import { Layer } from './layers';
import { MovementTrail } from './movement-trail';
import * as packets from './packets';
import { refreshCharacterStatus, requestContext, resynchronize, SessionTiming } from './session-observation';

// MessageType.Emote (ServUO PacketHandlers): an overhead emote, not speech.
const EMOTE = 0x02;
const YELL = 0x09;
const SPEECH_THROTTLE_MS = 5;

import { requestSkills } from './skill-query';
import { tradeAccept, tradeCancel } from './trade';
import { Transport } from './transport';
import { UncertainOperation, type WaitContext, type WaitOptions } from './wait-options';
import { type Position, WorldView } from './world';

export type { CharacterRequest, CharacterRoster, Credentials, ServerEntry, SessionPhase } from './session-types';

import type { CharacterRequest, CharacterRoster, Credentials, ServerEntry, SessionPhase } from './session-types';

export class PlayerSession {
  // The shard's action clock, kept the same here: double-clicks, lifts and war mode changes (action-clock.ts).
  private readonly actions = new ActionClock();
  readonly movementTrail = new MovementTrail();
  readonly movementCounts = { running: 0, walking: 0, turns: 0, rejected: 0 };
  readonly world = new WorldView();
  readonly timing = new SessionTiming();
  get signal() {
    return this.timing.controller.signal;
  }
  phase: SessionPhase = 'offline';
  private readonly events = new EventEmitter();
  readonly execution = new ExecutionBoundary();
  setActivityCheck(check: () => void) {
    this.execution.setCheck(check);
  }
  setWaitContext(context: (options: WaitOptions) => WaitContext) {
    this.execution.setContext(context);
  }
  private transport: Transport | null = null;
  private failure: Error | null = null;
  private auth: number | null = null;
  private servers: { index: number; name: string }[] | null = null;
  private roster: ReturnType<typeof characterList> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private sequence = 0;
  private lastPacketAt = Date.now();
  private movement: {
    sequence: number;
    direction: number;
    before: Position;
    expectedZ?: number;
    running: boolean;
    result?: boolean;
  } | null = null;

  // Sees every packet as it is sent or received (a resident's full recording, ai recording.ts).
  tap?: (direction: 'in' | 'out', packet: Buffer) => void;

  constructor(
    readonly config: ConnectionConfig,
    private readonly assertOwnership: () => void = () => {}
  ) {
    this.world.connected = false;
  }

  get failureReason(): string | null {
    return this.failure?.message ?? null;
  }

  get reconnectable(): boolean {
    return (
      this.failure instanceof UncertainOperation ||
      (this.failure !== null &&
        /^(Shard TCP connection failed(?: \((?:[A-Z0-9_]+|unknown)\))?|Shard connection (closed|timed out)|Movement outcome is uncertain; reconnect before moving again|Connection ended with a truncated protocol packet)$/.test(
          this.failure.message
        ))
    );
  }

  invalidate(error: UncertainOperation) {
    this.fail(error);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.world.disconnect();
    this.timing.controller.abort();
    this.phase = 'failed';
    this.transport?.close();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.events.emit('update');
  }

  private send(packet: Buffer): void {
    this.assertOwnership();
    if (this.failure) throw this.failure;
    if (!this.transport) throw new Error('No shard connection');
    this.tap?.('out', packet);
    this.timing.sent(packet[0] ?? -1, packet[0] === 0x02 ? packet[2] : undefined);
    this.transport.write(packet);
  }

  async waitFor(
    predicate: () => boolean,
    label: string,
    timeoutMs = this.config.timeoutMs,
    options: WaitOptions = {}
  ): Promise<void> {
    try {
      await this.execution.wait(this.events, () => this, predicate, label, timeoutMs, options);
    } catch (error) {
      if (error instanceof UncertainOperation) this.fail(error);
      throw error;
    }
  }

  private receive(packet: Buffer): void {
    this.tap?.('in', packet);
    this.lastPacketAt = Date.now();
    const opcode = packet.readUInt8(0);
    this.timing.received(opcode, opcode === 0x21 || opcode === 0x22 ? packet[1] : undefined);
    if (opcode === 0x82) throw new LoginRejected(packet.readUInt8(1));
    if (opcode === 0x53 && this.phase !== 'ready')
      throw new Error(`Shard rejected character entry (reason ${packet.readUInt8(1)})`);
    if (opcode === 0xa8) {
      this.servers = serverList(packet);
      this.phase = 'servers';
    } else if (opcode === 0x8c) {
      // Railway's advertised internal route is not trusted; keep the configured one.
      this.auth = packet.readUInt32BE(7);
      this.phase = 'relay';
    } else if (opcode === 0xa9) {
      this.roster = characterList(packet);
      this.phase = 'characters';
    } else if (opcode === 0xbd) {
      this.send(packets.variable(0xbd, Buffer.from(`${clientVersion(this.config)}\0`, 'ascii')));
    } else if (opcode === 0x22 || opcode === 0x21) {
      const sequence = packet.readUInt8(1);
      const pending = this.movement;
      if (opcode === 0x21) {
        this.movementCounts.rejected++;
        this.world.position = {
          x: packet.readUInt16BE(2),
          y: packet.readUInt16BE(4),
          direction: packet.readUInt8(6) & 7,
          z: packet.readInt8(7)
        };
        this.sequence = 0;
        if (pending) pending.result = false;
      } else if (pending && pending.sequence === sequence) {
        const delta = packets.movementDeltas[pending.direction];
        if (!delta) throw new Error('Invalid pending movement');
        const moved = pending.before.direction === pending.direction;
        if (moved) this.movementCounts[pending.running ? 'running' : 'walking']++;
        else this.movementCounts.turns++;
        this.world.position = {
          ...pending.before,
          direction: pending.direction,
          x: pending.before.x + (moved ? delta[0] : 0),
          y: pending.before.y + (moved ? delta[1] : 0),
          z: moved ? (pending.expectedZ ?? pending.before.z) : pending.before.z
        };
        this.sequence = sequence === 255 ? 1 : sequence + 1;
        pending.result = true;
      }
    } else if (opcode === 0x20 && packet.readUInt32BE(1) === this.world.serial) {
      // ServUO zeroes NetState.Sequence with every full self update.
      this.sequence = 0;
    }
    const beforeFacet = this.world.map;
    const beforePosition = this.world.position && { ...this.world.position };
    timed('apply', () => this.world.apply(packet));
    if (opcode === 0x22 && this.movement?.result && this.world.position)
      this.movementTrail.record(this.movement.before, this.world.position, this.world.map);
    if (
      beforeFacet !== this.world.map ||
      opcode === 0xd8 ||
      opcode === 0xf3 ||
      (opcode === 0xbf && packet.readUInt16BE(3) === 0x1d) ||
      (opcode === 0x20 &&
        beforePosition &&
        this.world.position &&
        (beforePosition.x !== this.world.position.x ||
          beforePosition.y !== this.world.position.y ||
          beforePosition.z !== this.world.position.z))
    )
      this.movementTrail.clear();
    if (opcode === 0xbf && packet.readUInt16BE(3) === 0x1d) {
      const serial = packet.readUInt32BE(5);
      if (this.world.houseDesigns.get(serial)?.revision !== this.world.houseRevisions.get(serial)) {
        const body = Buffer.alloc(6);
        body.writeUInt16BE(0x1e);
        body.writeUInt32BE(serial, 2);
        this.send(packets.variable(0xbf, body));
      }
    }
    if (this.world.ready && this.world.serial !== null) this.phase = 'ready';
    timed('wake', () => this.events.emit('update'));
  }

  async login(credentials: Credentials): Promise<ServerEntry[]> {
    if (this.phase !== 'offline') throw new Error('Use a fresh session when reconnecting');
    this.phase = 'login';
    try {
      this.transport = new Transport(
        false,
        (packet) => this.receive(packet),
        (error) => this.fail(error)
      );
      await this.transport.open(this.config);
      this.world.connected = true;
      this.send(
        Buffer.concat([
          packets.loginSeed(randomInt(1, 0xffffffff), clientVersion(this.config)),
          packets.accountLogin(credentials.username, credentials.password)
        ])
      );
      await this.waitFor(() => this.servers !== null, 'server list');
      if (!this.servers) throw new Error('Missing server list');
      return this.servers.map((server) => ({ ...server }));
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('Session login failed'));
      throw this.failure;
    }
  }

  async selectServer(serverIndex: number, credentials: Credentials): Promise<CharacterRoster> {
    if (this.phase !== 'servers' || !this.servers) throw new Error('Server list has not been received');
    try {
      if (!this.servers.some((server) => server.index === serverIndex))
        throw new Error('Requested server index was not offered');
      this.send(packets.selectServer(serverIndex));
      await this.waitFor(() => this.auth !== null, 'game relay');
      this.transport?.close();
      this.transport = new Transport(
        true,
        (packet) => this.receive(packet),
        (error) => this.fail(error)
      );
      await this.transport.open(this.config);
      this.world.connected = true;
      if (this.auth === null) throw new Error('Missing game authentication token');
      this.send(packets.gameLogin(this.auth, credentials.username, credentials.password));
      await this.waitFor(() => this.roster !== null, 'character list');
      if (!this.roster) throw new Error('Missing character list');
      return {
        characters: [...this.roster.characters],
        cities: this.roster.cities.map((city) => ({ ...city }))
      };
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('Server selection failed'));
      throw this.failure;
    }
  }

  async enterWorld(request: CharacterRequest): Promise<void> {
    if (this.phase !== 'characters' || !this.roster) throw new Error('Character list has not been received');
    try {
      const roster = this.roster;
      if (request.slot < 0 || request.slot >= roster.characters.length) throw new Error('Invalid character slot');
      const existing = roster.characters[request.slot];
      this.phase = 'entering';
      if (existing) {
        if (request.create && existing !== request.create.name)
          throw new Error('Unbound account contains a different character than the requested resident');
        this.send(packets.playCharacter(existing, request.slot));
      } else if (request.create) {
        const city = roster.cities.find((city) => city.name.toLowerCase() === request.create?.city.toLowerCase());
        if (!city) throw new Error('Requested starting city was not offered by the shard');
        this.send(packets.createCharacter({ ...request.create, city: city.index, slot: request.slot }));
      } else throw new Error('Character slot is empty; creation must be explicitly enabled');
      await this.waitFor(() => this.phase === 'ready', 'world entry');
      this.heartbeat = setInterval(() => {
        try {
          if (Date.now() - this.lastPacketAt > this.config.timeoutMs) {
            this.fail(new Error('Shard connection timed out'));
            return;
          }
          this.send(Buffer.from([0x73, 0]));
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error('Session heartbeat failed'));
        }
      }, 10000);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('World entry failed'));
      throw this.failure;
    }
  }

  async connect(credentials: Credentials, request: CharacterRequest): Promise<void> {
    await this.login(credentials);
    await this.selectServer(this.config.serverIndex, credentials);
    await this.enterWorld(request);
  }

  private requireReady(check = true): void {
    this.assertOwnership();
    if (this.phase !== 'ready') throw new Error('Character is not ready');
    if (check) this.execution.check();
  }

  // One step at a time, as a client queues them: a step asked for while another is in flight
  // waits for that one's answer.
  private speaking: Promise<unknown> = Promise.resolve();

  async walk(direction: number, expectedZ?: number, running = false): Promise<boolean> {
    while (this.stepping) await this.stepping.catch(() => undefined);
    const step = this.step(direction, expectedZ, running);
    this.stepping = step;
    try {
      return await step;
    } finally {
      if (this.stepping === step) this.stepping = undefined;
    }
  }

  private stepping?: Promise<boolean>;
  // When its last step went out.
  private stepped = Number.NEGATIVE_INFINITY;

  private async step(direction: number, expectedZ?: number, running = false): Promise<boolean> {
    this.requireReady();
    // At the pace of the movement, as ServUO paces a mobile (PlayerMobile ComputeMovementSpeed): never
    // faster, or the shard holds the step back and the walk comes in bursts. A turn on the spot costs
    // what a mounted run's step does.
    const self = this.world.serial;
    const mounted = [...this.world.entities.values()].some((e) => e.parent === self && e.layer === Layer.Mount);
    const turning = (direction & 7) !== ((this.world.position?.direction ?? direction) & 7);
    const pace = turning ? 100 : (running ? 200 : 400) / (mounted ? 2 : 1);
    const wait = this.stepped + pace - performance.now();
    if (wait > 0) await Bun.sleep(wait);
    this.requireReady();
    if (!this.world.position) throw new Error('Character position is unknown');
    const pending = {
      sequence: this.sequence,
      direction,
      before: { ...this.world.position },
      expectedZ,
      running,
      result: undefined as boolean | undefined
    };
    this.movement = pending;
    try {
      this.stepped = performance.now();
      this.send(packets.walk(direction, pending.sequence, running));
      await this.waitFor(() => pending.result !== undefined, 'movement acknowledgement', 5000, {
        interruptible: false
      });
      return pending.result === true;
    } catch (error) {
      if (this.phase !== 'ready') throw error;
      this.movement = null;
      // Resync instead of reconnecting; the step counts as refused.
      if (await resynchronize(this, (packet) => this.send(packet), pending.sequence)) return false;
      this.fail(new Error('Movement outcome is uncertain; reconnect before moving again'));
      throw error;
    } finally {
      this.movement = null;
    }
  }

  // Where the shard says the character stands (resync 0x22, answered by a full self update 0x20).
  // A step's acknowledgement carries no height, so ours can drift across floors; this is the truth.
  async resyncPosition(): Promise<boolean> {
    this.requireReady();
    const before = this.world.received.get(0x20) ?? 0;
    this.send(Buffer.from([0x22, 0, 0]));
    return this.waitFor(() => (this.world.received.get(0x20) ?? 0) > before, 'position resync', 3000, {
      interruptible: false
    }).then(
      () => true,
      () => false
    );
  }

  // The client's Help button (0x9B, 258 bytes): the server answers with its help gump.
  requestHelp(): void {
    this.requireReady();
    const packet = Buffer.alloc(258);
    packet[0] = 0x9b;
    this.send(packet);
  }

  say(message: string): void {
    this.requireReady();
    this.speak(packets.speech(message));
  }

  // Overhead emote (MessageType.Emote, 0x02): the client renders it as *text*, and residents skip
  // the type when listening (conversation.ts), so debug output is never answered. Debug only.
  emote(message: string): void {
    this.requireReady();
    this.speak(packets.speech(message.slice(0, 200), EMOTE));
  }

  // Yell (MessageType.Yell, 0x09): heard across the screen, so it can be followed from afar.
  yell(message: string): void {
    this.requireReady();
    this.speak(packets.speech(message.slice(0, 200), YELL));
  }

  // ServUO PacketThrottles drops a line said within 5 ms of the last it took (0xAD), unanswered: so
  // a "bank" right behind another line never reaches the banker. Each line goes in turn, once the
  // shard has echoed the one before and that much time has passed.
  private speak(packet: Buffer): void {
    const turn = this.speaking.then(async () => {
      const sent = Date.now();
      this.send(packet);
      await this.waitFor(
        () => this.world.journal.some((e) => e.serial === this.world.serial && Date.parse(e.at) >= sent),
        'speech echo',
        1000
      ).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, SPEECH_THROTTLE_MS));
    });
    this.speaking = turn.catch(() => undefined);
  }

  replyGump(
    serial: number,
    id: number,
    button: number,
    switches: number[],
    texts: { id: number; text: string }[] = []
  ): void {
    this.requireReady();
    const gump = this.world.gumps.get(`${serial}:${id}`);
    if (!gump) throw new Error('Gump is not currently open');
    if (!offersReply(gump.layout, button, switches, texts)) throw new Error('Gump reply must use offered controls');
    this.send(packets.gumpReply(serial, id, button, switches, texts));
    this.world.gumps.delete(`${serial}:${id}`);
  }

  // Answers the open text prompt (null cancels it).
  answerPrompt(text: string | null): void {
    this.requireReady();
    const prompt = this.world.prompt;
    if (!prompt) throw new Error('No open prompt');
    this.send(packets.promptReply(prompt.serial, prompt.id, text));
    this.world.prompt = null;
  }

  // The paperdoll's Guild button: the guild menu, or the founding form for a character without one.
  openGuildMenu(): void {
    this.requireReady();
    if (this.world.serial === null) throw new Error('Character is not observed');
    this.send(packets.guildButton(this.world.serial));
  }

  guildSay(message: string): void {
    this.requireReady();
    this.send(packets.speech(message, 0x0d));
  }

  async refreshStatus(): Promise<void> {
    this.requireReady();
    await refreshCharacterStatus(this, (packet) => this.send(packet));
  }

  async refreshSkills(): Promise<void> {
    this.requireReady();
    await requestSkills(
      this.world,
      (packet) => this.send(packet),
      (predicate, label, timeout) => this.waitFor(predicate, label, timeout)
    );
  }

  async context(serial: number): Promise<{ index: number; cliloc: number; flags: number }[]> {
    this.requireReady();
    return requestContext(this, serial, (packet) => this.send(packet));
  }

  selectContext(serial: number, index: number): void {
    this.requireReady();
    const entry = this.world.contextMenus.get(serial)?.find((item) => item.index === index);
    if (!entry || entry.flags & 1) throw new Error('Context action is absent or disabled');
    this.send(packets.contextMenu(serial, index));
    this.world.contextMenus.delete(serial);
  }

  async moveItem(serial: number, container: number, amount?: number): Promise<void> {
    this.requireReady();
    await this.actions.act(() => moveItem(this, (packet) => this.send(packet), serial, container, amount));
  }

  async purchaseItem(vendor: number, serial: number, backpack: number, amount: number, budget: number): Promise<void> {
    this.requireReady();
    await purchaseItem(this, (packet) => this.send(packet), vendor, serial, backpack, amount, budget);
  }

  async purchaseAnimal(vendor: number, serial: number, budget: number): Promise<void> {
    this.requireReady();
    requestAnimalPurchase(this, (packet) => this.send(packet), vendor, serial, budget);
  }

  async inspect(serial: number): Promise<void> {
    this.requireReady();
    if (!this.world.entities.has(serial)) throw new Error('Inspection target is not observed');
    this.send(packets.queryStatus(serial));
    await this.waitFor(() => !!this.world.entities.get(serial)?.name, 'observed character name', 2500);
  }

  // Asks a mobile's name without waiting: the shard answers (0x98) only within its update range.
  requestName(serial: number): void {
    this.requireReady();
    this.send(packets.nameRequest(serial));
  }

  async inspectProperties(serial: number, refresh = false): Promise<void> {
    this.requireReady();
    const entity = this.world.entities.get(serial);
    if (!entity) throw new Error('Property target is not observed');
    if (entity.properties && !refresh) return;
    if (refresh) this.world.entities.set(serial, { ...entity, properties: undefined });
    this.send(packets.properties(serial));
    // ServUO answers nothing for what has left view: its going ends the wait.
    await this.waitFor(
      () => {
        const e = this.world.entities.get(serial);
        return !e || e.properties !== undefined;
      },
      'object properties',
      2500
    );
  }

  setWarMode(enabled: boolean): void {
    this.requireReady();
    void this.actions.act(() => this.send(packets.warMode(enabled))).catch(() => undefined);
  }

  async attack(serial: number): Promise<void> {
    this.requireReady();
    if (this.world.entities.get(serial)?.kind !== 'mobile') throw new Error('Attack target is not observed');
    // After any war mode change still queued: ServUO's war mode off clears the combatant.
    await this.actions.after(() => this.send(packets.attack(serial)));
    await this.waitFor(() => this.world.combatant === serial, 'server combat target', 1800);
  }

  async giveToMobile(serial: number, mobile: number, amount: number): Promise<void> {
    this.requireReady();
    await this.actions.act(() => giveToMobile(this, (packet) => this.send(packet), serial, mobile, amount));
  }

  // Drops an item at the character's feet (an unwanted death robe), or part of a stack.
  async dropAtFeet(serial: number, offset?: { x: number; y: number }, amount?: number): Promise<void> {
    this.requireReady();
    await this.actions.act(() => dropAtFeet(this, (packet) => this.send(packet), serial, offset, amount));
  }

  async equipItem(serial: number, layer: number): Promise<void> {
    this.requireReady();
    await this.actions.act(() => equipItem(this, (packet) => this.send(packet), serial, layer));
  }

  // Accepts (or withdraws acceptance of) the open trade, or cancels it; trade.ts has the rules.
  acceptTrade(accepted = true): void {
    this.requireReady(accepted);
    const trade = this.world.trade;
    if (!trade || trade.closed) throw new Error('No open trade window');
    this.send(tradeAccept(trade.mine, accepted));
  }

  cancelTrade(): void {
    this.requireReady(false);
    const trade = this.world.trade;
    if (trade && !trade.closed) this.send(tradeCancel(trade.mine));
  }

  async sell(vendor: number, items: { serial: number; amount: number }[]): Promise<void> {
    this.requireReady();
    const offers = this.world.sellOffers.get(vendor);
    for (const item of items) {
      const offer = offers?.find((entry) => entry.serial === item.serial);
      if (
        !offer ||
        offer.price <= 0 ||
        item.amount < 1 ||
        item.amount > offer.amount ||
        item.amount > 32767 ||
        !Number.isInteger(item.amount)
      )
        throw new Error('Sale requires a current vendor offer');
    }
    const before = this.world.received.get(0x3b) ?? 0;
    this.send(packets.sellItems(vendor, items));
    await this.waitFor(() => (this.world.received.get(0x3b) ?? 0) > before, 'vendor sale reply', 5000, {
      interruptible: false
    });
    if (items.some((item) => this.world.entities.has(item.serial)))
      throw new Error('Sale did not remove the offered items');
  }

  // Every flow that brings up a cursor answers it within seconds; one still up after ten was left
  // behind (an answer that came too late, a flow that gave up) and would block every later use and
  // skill for good. It is cancelled, as a player presses Escape. True when the cursor is free.
  releaseStaleCursor(now = Date.now()): boolean {
    const cursor = this.world.target;
    if (!cursor) return true;
    if (now - (cursor.at ?? now) < 10_000) return false;
    this.send(packets.targetResponse(cursor, null));
    this.world.target = null;
    return true;
  }

  use(serial: number): void {
    this.requireReady();
    if (!this.world.entities.has(serial)) throw new Error('Item is outside current observations');
    if (!this.releaseStaleCursor()) throw new Error('Finish the current targeting first');
    void this.actions.act(() => this.send(packets.useItem(serial))).catch(() => undefined);
  }

  // Party add (cursor), accept, decline, leave, or say to all.
  party(command: 'add' | 'accept' | 'decline' | 'leave' | 'say', leader = 0, text = ''): void {
    this.requireReady();
    this.send(packets.party(command, leader, text));
  }

  // A gargoyle takes off or lands (0xBF 0x32, ServUO ToggleFlying).
  toggleFlying(): void {
    this.requireReady();
    this.send(packets.variable(0xbf, Buffer.from([0x00, 0x32, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])));
  }

  // Lock 0 up, 1 down, 2 locked.
  setLock(kind: 'stat' | 'skill', index: number, lock: number): void {
    this.requireReady();
    this.send(kind === 'stat' ? packets.statLock(index, lock) : packets.skillLock(index, lock));
  }

  useSkill(id: number, spell = false): void {
    this.requireReady();
    if (!this.releaseStaleCursor()) throw new Error('Finish the current targeting first');
    this.send(packets.useSkill(id, spell));
  }

  target(location: packets.TargetLocation | null): void {
    this.requireReady(location !== null);
    const cursor = this.world.target;
    if (!cursor) throw new Error('No active targeting cursor');
    if (location?.serial && location.serial !== this.world.serial && !this.world.entities.has(location.serial))
      throw new Error('Target is outside current observations');
    if (location && !location.serial && location.graphic === 0 && !cursor.ground)
      throw new Error('This cursor does not permit ground targeting');
    this.send(packets.targetResponse(cursor, location));
    this.world.target = null;
  }

  close(): void {
    this.world.disconnect();
    this.timing.controller.abort();
    this.transport?.close();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.phase = 'offline';
    this.world.ready = false;
    this.events.emit('update');
  }
}
