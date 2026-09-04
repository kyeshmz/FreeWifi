#!/usr/bin/env bun
/**
 * wifi-users.ts — Bun port of wifi-users.py
 * Find active users on the current wireless network via tcpdump.
 *
 * Usage: bun src/wifi-users.ts [-p packets] [-i interface] [-s ssid] [-r results]
 *   or compiled: ./wifi-users [-p packets] ...
 */

import { spawn } from "bun";

const NO_SSID = "No SSID is currently available. Connect to the network first.";
const NO_WIRELESS = "Error getting wireless interface.";
const NO_GATEWAY_MAC = "Error getting gateway MAC address.";

function eprint(...args: unknown[]) {
  console.error(...args);
}

// ---------- arg parsing ----------
interface Args {
  packets: number;
  interface: string | null;
  ssid: string | null;
  results: number | null;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { packets: 1000, interface: null, ssid: null, results: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") out.help = true;
    else if (a === "-p" || a === "--packets") out.packets = parseInt(argv[++i]!, 10);
    else if (a === "-i" || a === "--interface") out.interface = argv[++i]!;
    else if (a === "-s" || a === "--ssid") out.ssid = argv[++i]!;
    else if (a === "-r" || a === "--results") out.results = parseInt(argv[++i]!, 10);
    else if (a.startsWith("--packets=")) out.packets = parseInt(a.split("=")[1]!, 10);
    else if (a.startsWith("--interface=")) out.interface = a.split("=").slice(1).join("=");
    else if (a.startsWith("--ssid=")) out.ssid = a.split("=").slice(1).join("=");
    else if (a.startsWith("--results=")) out.results = parseInt(a.split("=")[1]!, 10);
  }
  return out;
}

function printHelp() {
  console.log(`usage: wifi-users [-h] [-p PACKETS] [-i INTERFACE] [-s SSID] [-r RESULTS]

Find active users on the current wireless network.

options:
  -h, --help            show this help message and exit
  -p, --packets PACKETS How many packets to capture. (default: 1000)
  -i, --interface INTERFACE Which wireless interface to use.
  -s, --ssid SSID       Which SSID to use.
  -r, --results RESULTS How many results to show.`);
}

// ---------- shell helpers ----------
async function exec(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

async function execShell(shellCmd: string): Promise<string> {
  const proc = Bun.spawn(["sh", "-c", shellCmd], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

// ---------- wireless helpers (macOS networksetup + fallbacks) ----------
async function getWirelessInterfaces(): Promise<string[]> {
  // Try macOS networksetup
  try {
    const out = await exec(["networksetup", "-listallhardwareports"]);
    const interfaces: string[] = [];
    let expectDevice = false;
    for (const line of out.split("\n")) {
      if (expectDevice) {
        const m = line.match(/Device:\s*(\S+)/);
        if (m) interfaces.push(m[1]!);
        expectDevice = false;
      } else if (line.includes("Wi-Fi") || line.includes("AirPort")) {
        expectDevice = true;
      }
    }
    if (interfaces.length) return interfaces;
  } catch {}

  // Linux: nmcli
  try {
    const out = await execShell("which nmcli && nmcli dev 2>/dev/null");
    if (out) {
      const ifs: string[] = [];
      for (const line of out.split("\n")) {
        if (line.includes("wifi") || line.includes("wireless")) {
          const name = line.trim().split(/\s+/)[0];
          if (name) ifs.push(name);
        }
      }
      if (ifs.length) return ifs;
    }
  } catch {}

  // Linux: iwconfig
  try {
    const out = await execShell("iwconfig 2>/dev/null");
    const ifs: string[] = [];
    for (const line of out.split("\n")) {
      if (line && !line.startsWith(" ") && !line.includes("no wireless extensions")) {
        const name = line.split(/\s+/)[0];
        if (name) ifs.push(name);
      }
    }
    if (ifs.length) return ifs;
  } catch {}

  // Fallback: os.networkInterfaces keys, filter en*/wl*
  const nets = await import("os").then((m) => m.networkInterfaces());
  const keys = Object.keys(nets);
  const wifiLike = keys.filter((k) => /^en\d+$/.test(k) || /^wlan\d+$/.test(k) || /^wlp/.test(k));
  if (wifiLike.length) return wifiLike;
  return keys;
}

async function getCurrentSSID(iface: string): Promise<string | null> {
  // macOS
  try {
    const out = await exec(["networksetup", "-getairportnetwork", iface]);
    const phrase = "Current Wi-Fi Network: ";
    if (out.includes(phrase)) {
      const ssid = out.replace(phrase, "").trim();
      if (ssid && !ssid.includes("not associated") && !ssid.includes("You are not associated")) {
        return ssid;
      }
    }
    if (out.includes("You are not associated")) return null;
  } catch {}

  // Alternative macOS airport
  try {
    const out = await execShell(`/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I 2>/dev/null | grep " SSID"`);
    const m = out.match(/SSID:\s*(.+)/);
    if (m) return m[1]!.trim();
  } catch {}

  // Linux nmcli
  try {
    const out = await execShell(`nmcli con status 2>/dev/null | grep ${iface} || nmcli con show 2>/dev/null | grep ${iface} || true`);
    for (const line of out.split("\n")) {
      if (line.trim()) return line.trim().split(/\s+/)[0]!;
    }
  } catch {}
  // Linux iwconfig
  try {
    const out = await exec(["sh", "-c", `iwconfig ${iface} 2>/dev/null | head -1`]);
    const m = out.match(/ESSID:"(.+?)"/);
    if (m && m[1] !== "off/any") return m[1]!;
  } catch {}
  return null;
}

// ---------- gateway helpers ----------
interface Gateway { ip: string; iface: string; }

async function getGateways(): Promise<Gateway[]> {
  // Try netstat -rn -f inet (macOS) or ip route
  try {
    const out = await exec(["netstat", "-rn", "-f", "inet"]);
    const gws: Gateway[] = [];
    for (const line of out.split("\n")) {
      if (line.startsWith("default") || line.startsWith("0.0.0.0")) {
        const parts = line.trim().split(/\s+/);
        // default  10.0.1.1  UGSc  en0
        if (parts.length >= 4) {
          const ip = parts[1]!;
          const iface = parts[parts.length - 1]!;
          if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) gws.push({ ip, iface });
        }
      }
    }
    if (gws.length) return gws;
  } catch {}
  try {
    const out = await exec(["route", "-n", "get", "default"]);
    const ipM = out.match(/gateway:\s*(\S+)/);
    const ifaceM = out.match(/interface:\s*(\S+)/);
    if (ipM && ifaceM) return [{ ip: ipM[1]!, iface: ifaceM[1]! }];
  } catch {}
  try {
    const out = await exec(["ip", "route", "show", "default"]);
    const m = out.match(/default via (\S+).*dev (\S+)/);
    if (m) return [{ ip: m[1]!, iface: m[2]! }];
  } catch {}
  // Fallback: parse os.networkInterfaces? not gateway.
  return [];
}

function normalizeMac(mac: string): string {
  // expand to lower-colon format like EUI(mac_unix_expanded)
  return mac.toLowerCase();
}

const MAC_RE_STR = "([\\dA-F]{2}:){5}[\\dA-F]{2}";
const MAC_RE = new RegExp(MAC_RE_STR, "i");
const BSSID_RE = / BSSID:(\S+) /;
const TCPDUMP_MAC_RE = new RegExp(`(SA|DA|BSSID):(${MAC_RE_STR})`, "gi");
const LENGTH_RE = / length (\d+)/;

// ---------- progress bar (tqdm-like) ----------
function renderBar(n: number, total: number): string {
  const width = 20;
  const filled = Math.round((n / total) * width);
  const bar = "█".repeat(filled) + "░".repeat(width - filled);
  const pct = ((n / total) * 100).toFixed(0).padStart(3);
  return `${String(n).padStart(4)}/${total} ${bar} ${pct}%`;
}

// ---------- main ----------
async function main() {
  const rawArgs = process.argv.slice(2);
  const args = parseArgs(rawArgs);

  if (args.help) {
    printHelp();
    return;
  }

  let iface: string;
  let ssid: string;

  try {
    if (args.interface) {
      iface = args.interface;
    } else {
      const ifaces = await getWirelessInterfaces();
      eprint(`Available interfaces: ${ifaces.join(", ")}`);
      if (!ifaces.length) throw new Error(NO_WIRELESS);
      iface = ifaces[ifaces.length - 1]!;
    }
    eprint(`Interface: ${iface}`);

    if (args.ssid) {
      ssid = args.ssid;
    } else {
      const cur = await getCurrentSSID(iface);
      if (!cur) {
        eprint(NO_SSID);
        return;
      }
      ssid = cur;
    }
    eprint(`SSID: ${ssid}`);
  } catch (e) {
    eprint(NO_WIRELESS);
    throw e;
  }

  // gateway
  const networkMacs = new Set<string>();
  try {
    const gws = await getGateways();
    const gwIfaces = gws.map((g) => g.iface).join(", ");
    if (gwIfaces) eprint(`Available gateways: ${gwIfaces}`);
    else eprint(`Available gateways: `);

    const gw = gws.find((g) => g.iface === iface) ?? gws[0];
    if (!gw) {
      eprint(`No gateway for ${iface}`);
    } else {
      eprint(`Gateway IP: ${gw.ip}`);
      // arp -n <ip> (linux) or arp -n <ip> / arp <ip> (mac)
      let arpOut = "";
      try {
        arpOut = await exec(["arp", "-n", gw.ip]);
      } catch {
        try {
          arpOut = await exec(["arp", gw.ip]);
        } catch {}
      }
      const m = MAC_RE.exec(arpOut);
      if (m) {
        const mac = normalizeMac(m[0]);
        networkMacs.add(mac);
        eprint(`Gateway MAC: ${mac}`);
      } else {
        // try arp -a
        try {
          const aOut = await exec(["arp", "-a"]);
          const m2 = aOut.match(new RegExp(gw.ip.replace(".", "\\.") + ".*?" + MAC_RE_STR, "i"));
          if (m2) {
            const macM = MAC_RE.exec(m2[0]);
            if (macM) {
              networkMacs.add(normalizeMac(macM[0]));
              eprint(`Gateway MAC: ${normalizeMac(macM[0])}`);
            }
          }
        } catch {}
      }
    }
  } catch (e) {
    eprint(NO_GATEWAY_MAC);
  }

  const dataTotals = new Map<string, number>();

  const cmd = ["tcpdump", "-i", iface, "-Ile", "-c", String(args.packets), "-s", "0"];
  // Check tcpdump exists
  try {
    await exec(["which", "tcpdump"]);
  } catch {
    eprint("tcpdump not found. Install with: brew install tcpdump  (macOS) or apt install tcpdump");
    process.exit(1);
  }

  eprint(`Capturing ${args.packets} packets on ${iface} ... (needs sudo, Ctrl-C to stop early)`);

  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let captured = 0;
  let finishedEarly = false;

  // Handle Ctrl-C
  let interrupted = false;
  process.on("SIGINT", () => {
    interrupted = true;
    if (proc) try { proc.kill(); } catch {}
  });

  try {
    proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "ignore",
    });

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    // simple progress rendering
    const total = args.packets;
    let lastRender = 0;

    function maybeRender() {
      const now = Date.now();
      if (now - lastRender > 80) {
        Bun.stderr.write(`\r${renderBar(captured, total)}`);
        lastRender = now;
      }
    }

    while (true) {
      if (interrupted) break;
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = decoder.decode(value, { stream: true });
      buf += chunk;
      // process full lines
      let lines = buf.split("\n");
      buf = lines.pop() ?? "";

      for (const line of lines) {
        captured++;
        maybeRender();

        // BSSID detection
        if (line.includes(ssid)) {
          const bssidMatch = BSSID_RE.exec(line);
          if (bssidMatch) {
            const bssid = bssidMatch[1]!;
            if (!bssid.includes("Broadcast")) {
              const norm = normalizeMac(bssid);
              networkMacs.add(norm);
            }
          }
        }

        const lengthMatch = LENGTH_RE.exec(line);
        if (lengthMatch) {
          const len = parseInt(lengthMatch[1]!, 10);
          // findAll MACs
          TCPDUMP_MAC_RE.lastIndex = 0;
          const macs = new Set<string>();
          let m: RegExpExecArray | null;
          while ((m = TCPDUMP_MAC_RE.exec(line)) !== null) {
            macs.add(normalizeMac(m[2]!));
          }
          if (macs.size) {
            const leftover = [...macs].filter((x) => !networkMacs.has(x));
            if (leftover.length < macs.size) {
              for (const mac of leftover) {
                dataTotals.set(mac, (dataTotals.get(mac) ?? 0) + len);
              }
            }
          }
        }

        if (captured >= total) break;
      }
      if (captured >= total) break;
    }

    // flush remaining buf as line if any
    if (buf && !interrupted) {
      const line = buf;
      // same processing for last line without newline
      if (line.includes(ssid)) {
        const bm = BSSID_RE.exec(line);
        if (bm && !bm[1]!.includes("Broadcast")) networkMacs.add(normalizeMac(bm[1]!));
      }
      const lm = LENGTH_RE.exec(line);
      if (lm) {
        const len = parseInt(lm[1]!, 10);
        TCPDUMP_MAC_RE.lastIndex = 0;
        const macs = new Set<string>();
        let mm: RegExpExecArray | null;
        while ((mm = TCPDUMP_MAC_RE.exec(line)) !== null) macs.add(normalizeMac(mm[2]!));
        if (macs.size) {
          const leftover = [...macs].filter((x) => !networkMacs.has(x));
          if (leftover.length < macs.size) for (const mc of leftover) dataTotals.set(mc, (dataTotals.get(mc) ?? 0) + len);
        }
      }
    }

    try { await proc.exited; } catch {}
    if (captured < total && !interrupted) {
      finishedEarly = true;
    }
    Bun.stderr.write("\n");
    if (finishedEarly) eprint("Sniffing finished early.");
    if (interrupted) eprint("Interrupted.");
  } catch (err) {
    Bun.stderr.write("\n");
    eprint("Error collecting packets.");
    throw err;
  } finally {
    if (proc) try { proc.kill(); } catch {}
  }

  const sorted = [...dataTotals.entries()].sort((a, b) => b[1] - a[1]);
  eprint(`Total of ${sorted.length} user(s):`);

  let toShow = sorted;
  if (args.results != null) toShow = sorted.slice(0, args.results);
  // original python reversed slice: for mac, total in reversed(totals_sorted[:args.results]):
  // That prints ascending among top N; we mimic descending as more intuitive but keep original behavior if results specified?
  // Python: reversed(totals_sorted[:results]) => smallest of top N first. We'll keep that to stay faithful.
  if (args.results != null) toShow = [...toShow].reverse();
  // else keep descending (empty results => all reversed? Python reversed(totals_sorted[:None]) = reversed(all) => ascending.
  // Actually python code: reversed(totals_sorted[:args.results]) -> if results is None, slice is [:None] = all, reversed = ascending.
  // The python prints ascending. We'll match python: always ascending output (smallest first).
  // So if no results limit, reverse to ascending as well.
  if (args.results == null) toShow = [...toShow].reverse();

  for (const [mac, total] of toShow) {
    if (total > 0) console.log(`${mac}\t${total} bytes`);
  }
}

main().catch((e) => {
  if (e?.message) eprint(e.message);
  process.exit(1);
});
