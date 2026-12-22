import {
  ACTIONS, CUSTOM_EQ, EQ_BANDS, EQ_LIMIT, GESTURES, PRESETS, SERVICE, Session, logText,
} from "./bc1.js?v=4";

const RING_MS = 10000;
const SIDES = ["left", "right"];
const $ = (id) => document.getElementById(id);

let device; // Kept, so that the page can reconnect without the device list.
let session;
let status; // Present only while connected.
let busy = false;
let ring; // { side, stop, finished }
let resumeWhenVisible = false;
let applying = false; // A scene is being applied.

// Build the repeated controls.

function eqRow(id, name) {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), {
    type: "radio", name: "eq", value: id,
  });
  label.append(name, input);
  $("eq").append(label);
  return label;
}
const customRow = eqRow(CUSTOM_EQ, "Custom");
PRESETS.forEach((preset) => eqRow(preset.id, preset.name));

function gestureSelect(slot, gesture, side) {
  const select = document.createElement("select");
  select.id = `button-${slot}-${side}`;
  select.setAttribute("aria-label", `${gesture}, ${SIDES[side]}`);
  select.append(...ACTIONS.map(({ id, name }) => new Option(name, id)));
  select.addEventListener("change", () => {
    const code = Number(select.value);
    if (!ACTIONS.some(({ id }) => id === code)) return;
    change(status.buttons[slot], side, code, (s) => s.setButton(slot, side, code));
  });
  const label = document.createElement("label");
  label.append(side ? "R" : "L", select);
  return label;
}
for (const { slot, name } of GESTURES) {
  const row = document.createElement("div");
  const pair = document.createElement("div");
  row.className = "gesture";
  pair.append(gestureSelect(slot, name, 0), gestureSelect(slot, name, 1));
  row.append(name, pair);
  $("gestures").append(row);
}

// The scenes and the custom EQ are stored, only in this browser.

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? undefined;
  } catch {
    return undefined; // No storage, or damaged data.
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isCurve = (gains) => Array.isArray(gains) && gains.length === EQ_BANDS.length
  && gains.every((gain) => Number.isInteger(gain) && Math.abs(gain) <= EQ_LIMIT);
const sameCurve = (a, b) => String(a) === String(b);

// The last custom EQ that this page sent. The buds cannot report one that came from elsewhere.
let curve = load("custom-eq");
if (!isCurve(curve)) curve = undefined;

const sliders = EQ_BANDS.map((hz) => {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), {
    type: "range", min: -EQ_LIMIT, max: EQ_LIMIT, step: 1,
  });
  input.addEventListener("input", render);
  label.append(hz < 1000 ? `${hz} Hz` : `${hz / 1000} kHz`, input, document.createElement("output"));
  $("bands").append(label);
  return input;
});
const sliderGains = () => sliders.map((slider) => slider.valueAsNumber);
const showCurve = (gains) => sliders.forEach((slider, i) => { slider.value = gains[i]; });
const FLAT = EQ_BANDS.map(() => 0);
showCurve(curve ?? FLAT);

const SCENES = {
  Music: { eq: 0x03, bass: true, latency: false },
  Game: { eq: 0x00, bass: true, latency: true },
  Calls: { eq: 0x09, bass: false, latency: false },
};
const presetName = (id) => PRESETS.find((preset) => preset.id === id)?.name;

for (const name of Object.keys(SCENES)) {
  const { eq, gains, bass, latency } = load("scenes")?.[name] ?? {};
  const validEq = eq === CUSTOM_EQ ? isCurve(gains) : presetName(eq);
  if (validEq && typeof bass === "boolean" && typeof latency === "boolean") {
    SCENES[name] = { eq, gains, bass, latency };
  }
}

for (const name of Object.keys(SCENES)) {
  const row = Object.assign(document.createElement("button"), {
    type: "button", className: "row scene", id: `scene-${name}`,
  });
  const text = document.createElement("span");
  text.append(name, document.createElement("small"));
  row.append(text);
  row.addEventListener("click", () => applyScene(name));
  $("scenes").append(row);
  $("save-choices").append(Object.assign(document.createElement("button"), {
    className: "primary", value: name, textContent: name,
  }));
}

const describe = ({ eq, bass, latency }) => [
  presetName(eq) ?? "Custom EQ", `bass boost ${bass ? "on" : "off"}`, `low latency ${latency ? "on" : "off"}`,
].join(", ");
const isActive = (scene) => ["eq", "bass", "latency"].every((key) => scene[key] === status[key])
  && (scene.eq !== CUSTOM_EQ || sameCurve(scene.gains, curve));

function render() {
  const supported = Boolean(navigator.bluetooth);
  $("unsupported").hidden = supported;
  $("connect").hidden = !supported || Boolean(status);
  $("controls").hidden = !status;
  $("connect-title").textContent = busy ? "Connecting…" : "Connect your earbuds";
  $("find-buds").disabled = $("find-any").disabled = busy;
  if (!status) return;

  status.battery.forEach((percent, side) => {
    const box = $(`battery-${side}`);
    box.querySelector("strong").textContent = percent === null ? "In case" : `${percent}%`;
    box.querySelector("meter").value = percent ?? 0;
  });
  const isPreset = Boolean(presetName(status.eq));
  customRow.hidden = isPreset && !curve;
  customRow.firstChild.textContent = isPreset || status.eq === CUSTOM_EQ ? "Custom" : "Unknown";
  for (const input of $("eq").querySelectorAll("input")) {
    input.checked = input === customRow.control
      ? !isPreset : Number(input.value) === status.eq;
  }
  for (const slider of sliders) {
    const gain = slider.valueAsNumber;
    slider.nextSibling.value = `${gain > 0 ? "+" : ""}${gain} dB`.replace("-", "\u2212");
  }
  $("apply-eq").disabled = applying
    || (status.eq === CUSTOM_EQ && sameCurve(sliderGains(), curve));
  $("bass").checked = status.bass;
  $("latency").checked = status.latency;
  for (const { slot } of GESTURES) {
    status.buttons[slot].forEach((code, side) => {
      const select = $(`button-${slot}-${side}`);
      select.value = code;
      if (select.value !== String(code)) { // An action that this page does not know.
        select.add(new Option("Other", code));
        select.value = code;
      }
    });
  }
  for (const [name, scene] of Object.entries(SCENES)) {
    const row = $(`scene-${name}`);
    row.querySelector("small").textContent = describe(scene);
    row.setAttribute("aria-pressed", isActive(scene));
    row.disabled = applying;
  }
  SIDES.forEach((name, side) => {
    const button = $(`ring-${side}`);
    button.textContent = ring?.side === side ? "Stop sound" : `Play sound on ${name}`;
    button.disabled = status.battery[side] === null && ring?.side !== side;
  });
  $("firmware").textContent = status.firmware;
}

function showProblem(text) {
  $("problem").textContent = text ?? "";
  $("problem").hidden = !text;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 6000);
}

function ask(title, text, yes) {
  $("dialog-title").textContent = title;
  $("dialog-text").textContent = text;
  $("dialog-yes").textContent = yes;
  const dialog = $("dialog");
  dialog.returnValue = "no";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true });
  });
}

// Connection

async function choose(options) {
  showProblem();
  try {
    device = await navigator.bluetooth.requestDevice({ ...options, optionalServices: [SERVICE] });
  } catch (error) {
    // NotFoundError also means that the user closed the list.
    if (error.name !== "NotFoundError") showProblem(error.message);
    return;
  }
  await connect();
}

async function connect() {
  if (busy || status) return;
  busy = true;
  render();
  const opened = new Session(device);
  opened.onBattery = (battery) => {
    if (!status) return;
    status.battery = battery;
    render();
  };
  opened.onLost = () => {
    if (session !== opened) return;
    session = status = undefined;
    showProblem("The earbuds disconnected.");
    render();
  };
  try {
    session = opened;
    status = await opened.open();
    showProblem();
  } catch (error) {
    session = undefined;
    showProblem(error.message);
  }
  busy = false;
  render();
  if (document.hidden) await release(true);
}

/** Frees the buds for other apps. */
async function release(resume) {
  if (!status) return;
  resumeWhenVisible = resume;
  await stopSound();
  if (resume && !document.hidden) return; // The page came back while the sound stopped.
  session?.close();
  session = status = undefined;
  showProblem();
  render();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    release(true);
  } else if (resumeWhenVisible) {
    resumeWhenVisible = false;
    if (!status) connect();
  }
});

// Settings

/** Shows the new value at once, and puts the old one back if the buds do not confirm it. */
async function change(target, key, value, operation) {
  const old = target[key];
  if (old === value) return;
  target[key] = value;
  render();
  try {
    await operation(session);
  } catch (error) {
    if (target[key] === value) target[key] = old;
    toast(error.message);
  }
  render();
}

/** Asks first if the buds hold a custom EQ that this page did not send, so cannot restore. */
const mayReplace = async (yes) => status.eq !== CUSTOM_EQ || Boolean(curve) || ask(
  "Replace your custom EQ?",
  "This page cannot read the custom EQ from the earbuds. Only the Baseus app can set it again.", yes);

/** Custom EQ: always sent, because the buds report the same state for every curve. */
async function setEq(target, eq, gains) {
  if (eq !== CUSTOM_EQ) return change(target, "eq", eq, (s) => s.setEq(eq));
  const old = target.eq;
  target.eq = eq;
  render();
  try {
    await session.setEq(eq, gains);
    curve = gains;
    showCurve(gains);
    if (!save("custom-eq", gains)) toast("This browser blocks storage. It will forget this EQ.");
  } catch (error) {
    if (target.eq === eq) target.eq = old;
    toast(error.message);
  }
  render();
}

$("apply-eq").addEventListener("click", async () => {
  const gains = sliderGains();
  if (!(await mayReplace("Replace it")) || !status || applying) return;
  applying = true; // One at a time, so that the saved curve is the last one sent.
  await setEq(status, CUSTOM_EQ, gains);
  applying = false;
  render();
});
$("flat-eq").addEventListener("click", () => {
  showCurve(FLAT);
  render();
});

$("eq").addEventListener("change", async (event) => {
  const id = Number(event.target.value);
  render(); // Keep the tick on the old value until the user confirms.
  if (applying || (id === CUSTOM_EQ && !curve)) return;
  if (!(await mayReplace(`Use ${presetName(id)}`))) return;
  if (status) setEq(status, id, curve);
});
$("bass").addEventListener("change", ({ target }) => {
  change(status, "bass", target.checked, (s) => s.setBass(target.checked));
});
$("latency").addEventListener("change", ({ target }) => {
  change(status, "latency", target.checked, (s) => s.setLatency(target.checked));
});

async function applyScene(name) {
  if (!(await mayReplace(`Use ${name}`))) return;
  if (!status || applying) return;
  applying = true;
  const target = status; // A new connection makes a new object.
  const { eq, gains, bass, latency } = SCENES[name];
  await setEq(target, eq, gains);
  if (status === target) await change(target, "bass", bass, (s) => s.setBass(bass));
  if (status === target) await change(target, "latency", latency, (s) => s.setLatency(latency));
  if (status === target) {
    // One setting could change another, so show what the buds report at the end.
    try {
      Object.assign(target, await session.refresh());
    } catch (error) {
      toast(error.message);
    }
  }
  applying = false;
  render();
}

const canSaveScene = () => presetName(status.eq) || (status.eq === CUSTOM_EQ && curve);

$("save-scene").addEventListener("click", () => {
  if (!canSaveScene()) {
    toast("This page cannot read your current EQ. Select a preset or apply a custom EQ first.");
    return;
  }
  $("save-text").textContent = `${describe(status)}. This replaces the settings of the scene.`;
  $("save-dialog").returnValue = "";
  $("save-dialog").showModal();
});
$("save-dialog").addEventListener("close", () => {
  const name = $("save-dialog").returnValue;
  if (!name || !status || !canSaveScene()) return;
  const { eq, bass, latency } = status;
  SCENES[name] = { eq, gains: eq === CUSTOM_EQ ? curve : undefined, bass, latency };
  render();
  toast(save("scenes", SCENES) ? `${name} saved.`
    : `${name} saved until you close the page. This browser blocks storage.`);
});

// Find sound

async function playSound(side) {
  await stopSound();
  if (!status || ring) return;
  const current = session;
  let stop;
  const ended = new Promise((resolve) => { stop = resolve; });
  const timer = setTimeout(stop, RING_MS);
  const play = async () => {
    try {
      await current.setFindSound(side, true);
      await ended;
    } catch (error) {
      toast(error.message);
    }
    clearTimeout(timer);
    // Always send the stop command, even if the start was not confirmed.
    try {
      await current.setFindSound(side, false);
    } catch {
      toast("Could not confirm that the sound stopped. Put the earbuds in the case.");
    }
    ring = undefined;
    render();
  };
  ring = { side, stop };
  ring.finished = play();
  render();
}

async function stopSound() {
  ring?.stop();
  await ring?.finished;
}

SIDES.forEach((name, side) => {
  $(`ring-${side}`).addEventListener("click", async () => {
    if (ring?.side === side) return stopSound();
    if (await ask(
      "Is the earbud out of your ear?",
      `The ${name} earbud plays a loud sound for up to 10 seconds.`, "Play sound")) {
      await playSound(side);
    }
  });
});

// Buttons

$("find-buds").addEventListener("click", () => {
  choose({ filters: [{ namePrefix: "Bass BC1" }, { namePrefix: "Baseus Bass BC1" }] });
});
$("find-any").addEventListener("click", () => choose({ acceptAllDevices: true }));
$("disconnect").addEventListener("click", () => release(false));
async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Copy failed. Press and hold the text to copy it.");
  }
}
$("copy").addEventListener("click", () => copy(location.href, "Link copied."));
$("log").addEventListener("toggle", () => { $("log-text").value = logText(); });
$("copy-log").addEventListener("click", () => {
  $("log-text").value = logText();
  copy(logText(), "Log copied.");
});

render();
