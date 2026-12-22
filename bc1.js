// Bass BC1 protocol and session. Commands are `BA <op> <payload>`, replies `AA <op> <payload>`.

export const SERVICE = "53527aa4-29f7-ae11-4e74-997334782568";
const WRITE = "ee684b1a-1e9b-ed3e-ee55-f894667e92ac";
const NOTIFY = "654b749c-e37f-ae1f-ebab-40ca133e3690";

const OP = {
  status: 0x01, battery: 0x02, find: 0x10, firmware: 0x19, button: 0x21, setButton: 0x22,
  latency: 0x23, setLatency: 0x24, eq: 0x30, setEq: 0x31, bass: 0x53, setBass: 0x54,
};
const MIN_PAYLOAD = { [OP.battery]: 4, [OP.firmware]: 5, [OP.button]: 3 };
const UNCHANGED = 0xff;

export const CUSTOM_EQ = 0x65;
export const PRESETS = [
  { id: 0x00, name: "Baseus Classic", extra: "" },
  { id: 0x03, name: "Hi-Fi Live", extra: "1801460007000000" },
  { id: 0x07, name: "Jazz", extra: "f401aa000a000100" },
  { id: 0x09, name: "Treble Boost", extra: "a00fa0000a000100" },
  { id: 0x0a, name: "Acoustic", extra: "180141000c000000401f460007000200" },
  { id: 0x0b, name: "Rock Classic", extra: "5e0196000a000100" },
];
// Eight bytes per filter. All presets share these six.
const SHARED_FILTERS =
  "c800af0012000000b80b6e000c000100e015500014000100e81c5000190001001027aa002600020032001e000e000000";
// The custom EQ replaces all filters. The buds report that it is active, but not its curve.
export const EQ_BANDS = [100, 200, 400, 800, 1000, 3000, 6000, 10000]; // Hz
export const EQ_LIMIT = 6; // dB
const u16 = (value) => [value & 0xff, value >> 8];
// Per filter: frequency, 120 + 10 x gain, 10 x Q, type.
const customFilters = (gains) => EQ_BANDS.flatMap(
  (hz, i) => [hz, 120 + 10 * gains[i], 10, 1].flatMap(u16));

// Codes from the Bass BP1 Ultra, confirmed on a real BC1.
export const GESTURES = [
  { slot: 3, name: "Single press" },
  { slot: 0, name: "Double press" },
  { slot: 1, name: "Triple press" },
  { slot: 2, name: "Press and hold" },
];
export const ACTIONS = [
  { id: 0x01, name: "Play / Pause" },
  { id: 0x03, name: "Next" },
  { id: 0x02, name: "Previous" },
  { id: 0x0b, name: "Volume up" },
  { id: 0x0c, name: "Volume down" },
  { id: 0x00, name: "None" },
];

// Recent traffic, so that a user can report a problem.
const log = [];
export const logText = () => log.join("\n");
export function note(text) {
  log.push(`${new Date().toISOString().slice(11, 23)} ${text}`);
  if (log.length > 400) log.shift();
}
function noteFrame(direction, bytes) {
  // Frame 12 holds the Bluetooth address of the buds.
  const shown = bytes[1] === 0x12 ? bytes.slice(0, 2) : bytes;
  note(direction + " " + Array.from(shown, (b) => b.toString(16).padStart(2, "0")).join(""));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const onOff = (on) => (on ? "on" : "off");
const fromHex = (hex) => (hex.match(/../g) ?? []).map((byte) => parseInt(byte, 16));

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** One connection to the buds. Each setting is read back before it counts as done. */
export class Session {
  onBattery = () => {};
  onLost = () => {};
  #device;
  #write;
  #notify;
  #pending;
  #queue = Promise.resolve();
  #closed = false;

  constructor(device) {
    this.#device = device;
  }

  async open() {
    this.#device.addEventListener("gattserverdisconnected", this.#handleLost);
    try {
      await withTimeout(this.#connect(), 15000, "The connection took too long.");
      return await this.#run(async () => {
        const status = { ...(await this.#readStatus()), buttons: [] };
        for (const { slot } of GESTURES) status.buttons[slot] = await this.#readButtons(slot);
        return status;
      });
    } catch (error) {
      this.close();
      throw error;
    }
  }

  async #connect() {
    const server = await this.#device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    this.#write = await service.getCharacteristic(WRITE);
    this.#notify = await service.getCharacteristic(NOTIFY);
    this.#notify.addEventListener("characteristicvaluechanged", this.#receive);
    await this.#notify.startNotifications();
    if (this.#closed) this.#device.gatt.disconnect(); // It connected after the time limit.
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#device.removeEventListener("gattserverdisconnected", this.#handleLost);
    this.#notify?.removeEventListener("characteristicvaluechanged", this.#receive);
    this.#settle(new Error("The earbuds disconnected."));
    this.#device.gatt.disconnect();
  }

  #handleLost = () => {
    if (this.#closed) return;
    this.close();
    this.onLost();
  };

  /** Reads everything except the button actions. */
  refresh() {
    return this.#run(() => this.#readStatus());
  }

  /** `gains` holds one whole number of dB per band. Only the custom EQ uses it. */
  setEq(id, gains) {
    const filters = id === CUSTOM_EQ ? customFilters(gains)
      : fromHex(SHARED_FILTERS + PRESETS.find((preset) => preset.id === id).extra);
    return this.#run(async () => {
      await this.#acknowledge([OP.setEq, id, ...filters]);
      await this.#confirm("EQ", id, async () => (await this.#query([OP.eq], [OP.eq]))[0]);
    });
  }

  setBass(on) {
    return this.#run(async () => {
      await this.#acknowledge([OP.setBass, Number(on)]);
      await this.#confirm("Bass boost", onOff(on), async () => onOff((await this.#readStatus()).bass));
    });
  }

  setLatency(on) {
    return this.#run(async () => {
      await this.#acknowledge([OP.setLatency, Number(on)]);
      await this.#confirm(
        "Low latency", onOff(on), async () => onOff((await this.#readStatus()).latency));
    });
  }

  /** `side` is 0 for left and 1 for right. */
  setButton(slot, side, action) {
    return this.#run(async () => {
      const codes = [UNCHANGED, UNCHANGED];
      codes[side] = action;
      await this.#acknowledge([OP.setButton, slot, ...codes]);
      await this.#confirm("Button", action, async () => (await this.#readButtons(slot))[side]);
    });
  }

  setFindSound(side, on) {
    return this.#run(() => this.#acknowledge([OP.find, side, Number(on)]));
  }

  /** The buds acknowledge a setting before they report it, so read it several times. */
  async #confirm(what, wanted, read) {
    let actual;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (attempt) await sleep(400);
      actual = await read();
      if (actual === wanted) return;
    }
    note(`! ${what}: wanted ${wanted}, reported ${actual}`);
    throw new Error(`${what} did not change. The earbuds still report ${actual}.`);
  }

  async #readStatus() {
    const seen = {};
    const needed = [OP.battery, OP.firmware, OP.eq, OP.bass, OP.latency];
    await this.#send([OP.status], (op, payload) => {
      seen[op] = payload;
      return needed.every((n) => n in seen);
    });
    const version = (i) => {
      const [majorMinor, patch] = seen[OP.firmware].slice(i);
      return `${majorMinor >> 4}.${majorMinor & 15}.${patch}`;
    };
    const [left, right] = [version(1), version(3)];
    return {
      battery: readBattery(seen[OP.battery]),
      firmware: left === right ? left : `L ${left}, R ${right}`,
      eq: seen[OP.eq][0],
      bass: seen[OP.bass][0] !== 0,
      latency: seen[OP.latency][0] !== 0,
    };
  }

  /** Action codes for [left, right]. */
  async #readButtons(slot) {
    return (await this.#query([OP.button, slot], [OP.button, slot])).slice(1, 3);
  }

  async #acknowledge(command) {
    const [result] = await this.#query(command, [command[0]]);
    if (result !== 1) throw new Error("The earbuds rejected the command.");
  }

  async #query(command, prefix) {
    let answer;
    await this.#send(command, (op, payload) => {
      answer = payload;
      return prefix.every((byte, i) => [op, ...payload][i] === byte);
    });
    return answer;
  }

  /** Sends a command and passes each reply to `isDone` until it returns true. */
  async #send(command, isDone) {
    if (this.#closed) throw new Error("The earbuds disconnected.");
    const bytes = Uint8Array.from([0xba, ...command]);
    noteFrame(">", bytes);
    const reply = new Promise((resolve, reject) => {
      this.#pending = { isDone, resolve, reject };
    });
    const written = this.#write.writeValueWithResponse
      ? this.#write.writeValueWithResponse(bytes)
      : this.#write.writeValue(bytes);
    try {
      // The reply can arrive before the write call returns.
      await withTimeout(
        Promise.all([reply, written]), 4000,
        "The earbuds did not answer. Another app may be controlling them.");
    } catch (error) {
      note(`! ${error.message}`);
      reply.catch(() => {});
      this.#pending = undefined;
      this.#handleLost(); // The link is stale.
      throw error;
    }
  }

  #settle(error) {
    const pending = this.#pending;
    this.#pending = undefined;
    if (error) pending?.reject(error);
    else pending?.resolve();
  }

  #receive = (event) => {
    const { buffer, byteOffset, byteLength } = event.target.value;
    const bytes = new Uint8Array(buffer, byteOffset, byteLength);
    noteFrame("<", bytes);
    const [start, op, ...payload] = bytes;
    if (start !== 0xaa || payload.length < (MIN_PAYLOAD[op] ?? 1)) return;
    if (op === OP.battery) this.onBattery(readBattery(payload));
    if (this.#pending?.isDone(op, payload)) this.#settle();
  };

  /** Runs operations one at a time. */
  #run(operation) {
    const result = this.#queue.then(operation);
    this.#queue = result.catch(() => {});
    return result;
  }
}

/** Percent for [left, right]. A bud in the case reports 0 %, shown here as null. */
function readBattery(payload) {
  return [payload[0] || null, payload[2] || null];
}
