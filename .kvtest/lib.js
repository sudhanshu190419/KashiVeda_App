// Local integration-test harness (temporary; deleted during cleanup).
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    })
);
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "admin.json"), "utf8"));

const URL = env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = keys.service_role;

const H = (token, extra = {}) => ({
  apikey: SERVICE,
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
  ...extra,
});

async function rest(pathname, { method = "GET", body, token = SERVICE, prefer } = {}) {
  const headers = H(token);
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${URL}/rest/v1/${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> ${res.status} ${text.slice(0, 400)}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

async function rpc(name, args, token = SERVICE) {
  return rest(`rpc/${name}`, { method: "POST", body: args, token });
}

async function fn(name, body, token) {
  const res = await fetch(`${URL}/functions/v1/${name}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function signIn(email, password) {
  const res = await fetch(`${URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`signin ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

const statePath = path.join(__dirname, "state.json");
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
}
function saveState(patch) {
  const next = { ...loadState(), ...patch };
  fs.writeFileSync(statePath, JSON.stringify(next, null, 2));
  return next;
}

module.exports = { URL, ANON, SERVICE, rest, rpc, fn, signIn, loadState, saveState, root };
