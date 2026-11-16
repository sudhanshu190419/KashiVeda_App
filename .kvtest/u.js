// UI driver helpers for the Android emulator (temporary).
const { execSync } = require("child_process");

function sh(cmd, opts = {}) {
  return execSync(cmd, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, ...opts });
}

function dump() {
  let out = "";
  try {
    out = sh("adb exec-out uiautomator dump /dev/tty");
  } catch (e) {
    out = (e.stdout || "") + "";
  }
  const start = out.indexOf("<?xml");
  return start >= 0 ? out.slice(start) : out;
}

function nodes(xml) {
  const out = [];
  const re = /<node\b([^>]*)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = {};
    const are = /([a-zA-Z_-]+)="([^"]*)"/g;
    let a;
    while ((a = are.exec(m[1]))) attrs[a[1]] = a[2];
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attrs.bounds || "");
    out.push({
      text: attrs.text || "",
      desc: attrs["content-desc"] || "",
      id: attrs["resource-id"] || "",
      cls: (attrs.class || "").split(".").pop(),
      clickable: attrs.clickable === "true",
      focused: attrs.focused === "true",
      selected: attrs.selected === "true",
      x: b ? Math.round((+b[1] + +b[3]) / 2) : null,
      y: b ? Math.round((+b[2] + +b[4]) / 2) : null,
    });
  }
  return out;
}

function show(filter) {
  const xml = dump();
  const list = nodes(xml).filter((n) => {
    const label = n.text || n.desc;
    if (!label) return n.focused;
    return filter ? new RegExp(filter, "i").test(label) : true;
  });
  for (const n of list) {
    console.log(
      `${n.clickable ? "[clic]" : "      "} ${JSON.stringify(n.text || n.desc)} @ ${n.x},${n.y} ${n.id ? "id=" + n.id : ""} ${n.cls}`
    );
  }
  return { xml, nodes: nodes(xml) };
}

function tapText(label, { exact = false } = {}) {
  const xml = dump();
  const list = nodes(xml);
  const hit = list.find((n) => (exact ? n.text === label : n.text.includes(label)) && n.x != null);
  if (!hit) throw new Error("not found: " + label);
  sh(`adb shell input tap ${hit.x} ${hit.y}`);
  return hit;
}

function tapDesc(desc) {
  const xml = dump();
  const hit = nodes(xml).find((n) => n.desc.includes(desc) && n.x != null);
  if (!hit) throw new Error("not found desc: " + desc);
  sh(`adb shell input tap ${hit.x} ${hit.y}`);
  return hit;
}

function tapId(id) {
  const xml = dump();
  const hit = nodes(xml).find((n) => n.id === id && n.x != null);
  if (!hit) throw new Error("not found id: " + id);
  sh(`adb shell input tap ${hit.x} ${hit.y}`);
  return hit;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { sh, dump, nodes, show, tapText, tapDesc, tapId, sleep };
