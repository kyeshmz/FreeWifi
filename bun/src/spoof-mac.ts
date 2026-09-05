#!/usr/bin/env bun
/**
 * spoof-mac.ts — Bun port of SpoofMAC
 * Manage MAC address spoofing on macOS / Linux
 *
 * Usage:
 *   spoof-mac                    # auto-detect Wi-Fi and randomize it
 *   spoof-mac list [--wifi]
 *   spoof-mac randomize [--local] [<devices>...]
 *   spoof-mac set <mac> <devices>...
 *   spoof-mac reset <devices>...
 *   spoof-mac normalize <mac>
 */

function eprint(...args: unknown[]) { console.error(...args); }

function printHelp() {
  console.log(`SpoofMAC (Bun port)

Usage:
    spoof-mac                    Auto-detect Wi-Fi and randomize it.
    spoof-mac list [--wifi]
    spoof-mac randomize [--local] [<devices>...]
    spoof-mac set <mac> <devices>...
    spoof-mac reset <devices>...
    spoof-mac normalize <mac>
    spoof-mac -h | --help
    spoof-mac --version

Options:
    -h --help       Shows this message.
    --version       Show package version.
    --wifi          Try to only show wireless interfaces.
    --local         Set the locally administered flag on randomized MACs.`);
}

async function exec(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}
async function execShell(cmd: string): Promise<string> {
  const proc = Bun.spawn(["sh", "-c", cmd], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

function normalizeMac(mac: string): string {
  // validate and return lower-case colon form
  const clean = mac.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length !== 12) throw new Error(`Invalid MAC: ${mac}`);
  return clean.match(/.{2}/g)!.join(":").toLowerCase();
}

function randomMac(locallyAdministered = false): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  // unicast: clear multicast bit
  bytes[0]! &= 0xfe;
  // locally administered if requested
  if (locallyAdministered) bytes[0]! |= 0x02;
  else bytes[0]! &= 0xfd;
  return Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join(":");
}

async function getWifiInterfaces(): Promise<string[]> {
  const interfaces: string[] = [];

  if (process.platform === "darwin") {
    const out = await exec(["networksetup", "-listallhardwareports"]);
    let isWifiPort = false;
    for (const line of out.split("\n")) {
      if (line.startsWith("Hardware Port:")) {
        isWifiPort = line.includes("Wi-Fi") || line.includes("AirPort");
      } else if (isWifiPort) {
        const match = line.match(/^Device:\s*(\S+)/);
        if (match) {
          interfaces.push(match[1]!);
          isWifiPort = false;
        }
      }
    }
    return interfaces;
  }

  try {
    const out = await exec(["nmcli", "-t", "-f", "DEVICE,TYPE", "device"]);
    for (const line of out.split("\n")) {
      const [device, type] = line.split(":");
      if (device && type === "wifi") interfaces.push(device);
    }
  } catch {}

  if (interfaces.length) return interfaces;

  try {
    const out = await exec(["iwconfig"]);
    for (const line of out.split("\n")) {
      if (line && !line.startsWith(" ") && !line.includes("no wireless extensions")) {
        const device = line.split(/\s+/)[0];
        if (device) interfaces.push(device);
      }
    }
  } catch {}

  return interfaces;
}

async function listInterfaces(wifiOnly: boolean): Promise<void> {
  // Try macOS networksetup for wifi filter
  if (wifiOnly) {
    try {
      const wifiDevices = await getWifiInterfaces();
      if (wifiDevices.length) {
        // get mac via ifconfig
        for (const wifiDev of wifiDevices) {
          try {
            const ifOut = await exec(["ifconfig", wifiDev]);
            const m = ifOut.match(/ether\s+([0-9a-f:]+)/i);
            const mac = m ? m[1]! : "unknown";
            console.log(`${wifiDev}\t${mac}\tWi-Fi`);
          } catch {
            console.log(wifiDev);
          }
        }
        return;
      }
    } catch {}
  }

  // General: ifconfig -a or ip link
  try {
    const out = await exec(["ifconfig", "-a"]);
    const blocks = out.split("\n\n");
    for (const block of blocks) {
      const nameM = block.match(/^(\w+):/);
      if (!nameM) continue;
      const name = nameM[1]!;
      if (wifiOnly && !name.startsWith("en") && !name.startsWith("wl")) continue;
      const macM = block.match(/ether\s+([0-9a-f:]+)/i);
      if (macM) console.log(`${name}\t${macM[1]}`);
      else console.log(name);
    }
    return;
  } catch {}
  try {
    const out = await exec(["ip", "link", "show"]);
    for (const line of out.split("\n")) {
      const m = line.match(/^\d+:\s+(\w+):.*link\/ether\s+([0-9a-f:]+)/i);
      if (m) {
        const [, name, mac] = m;
        if (wifiOnly && !name!.startsWith("wl") && !name!.startsWith("en")) continue;
        console.log(`${name}\t${mac}`);
      }
    }
  } catch (e) {
    eprint("Failed to list interfaces:", e);
  }
}

async function getOriginalMac(device: string): Promise<string | null> {
  // On macOS, networksetup doesn't store original; we just read current via ifconfig
  // For reset, we use `networksetup` to detect hardware port? Simpler: use ifconfig ether.
  try {
    const out = await exec(["ifconfig", device]);
    const m = out.match(/ether\s+([0-9a-f:]+)/i);
    return m ? m[1]!.toLowerCase() : null;
  } catch { return null; }
}

async function setMac(device: string, mac: string): Promise<void> {
  const isMacOS = process.platform === "darwin";
  if (isMacOS) {
    // sudo ifconfig en0 ether <mac>
    const proc = Bun.spawn(["ifconfig", device, "ether", mac], { stdout: "pipe", stderr: "pipe" });
    const err = await new Response(proc.stderr).text();
    const code = await proc.exited;
    if (code !== 0) throw new Error(err || `ifconfig failed for ${device}`);
    eprint(`Set ${device} to ${mac} (may need: sudo bun ... and/or disconnect/reconnect Wi-Fi)`);
  } else {
    // Linux: ip link set dev <device> address <mac>
    let proc = Bun.spawn(["ip", "link", "set", "dev", device, "down"], { stdout: "pipe", stderr: "pipe" });
    await proc.exited;
    proc = Bun.spawn(["ip", "link", "set", "dev", device, "address", mac], { stdout: "pipe", stderr: "pipe" });
    const err = await new Response(proc.stderr).text();
    const code = await proc.exited;
    if (code !== 0) throw new Error(err || `ip link failed`);
    proc = Bun.spawn(["ip", "link", "set", "dev", device, "up"], { stdout: "pipe", stderr: "pipe" });
    await proc.exited;
    eprint(`Set ${device} to ${mac}`);
  }
}

async function autoRandomize(): Promise<void> {
  const devices = await getWifiInterfaces();
  if (!devices.length) {
    throw new Error("Could not find a Wi-Fi interface. Connect to Wi-Fi and try again.");
  }

  const failures: string[] = [];
  for (const device of devices) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const mac = randomMac(true);
      eprint(`Trying ${device} with ${mac} (attempt ${attempt}/5) ...`);
      try {
        await setMac(device, mac);
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${device}: ${message}`);
      }
    }
  }

  throw new Error(`Could not change any Wi-Fi interface.\n${failures.join("\n")}`);
}

async function resetMac(device: string): Promise<void> {
  // On macOS, resetting is `ifconfig <dev> ether` without mac doesn't work.
  // We use `networksetup` or just tell user to use original per `ifconfig`? The true hardware MAC can be fetched via `networksetup -getmacaddress`?
  // We'll try:
  try {
    // macOS hardware MAC via networksetup
    const out = await exec(["networksetup", "-getmacaddress", device]);
    const m = out.match(/([0-9a-f:]{17})/i);
    if (m) {
      await setMac(device, m[1]!.toLowerCase());
      eprint(`Reset ${device} to ${m[1]}`);
      return;
    }
  } catch {}
  eprint(`Could not determine original MAC for ${device}. Try: sudo spoof-mac set <original> ${device}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    await autoRandomize();
    return;
  }
  if (args.includes("-h") || args.includes("--help")) {
    printHelp();
    return;
  }
  if (args.includes("--version")) {
    console.log("2.1.1-bun");
    return;
  }

  const cmd = args[0]!;
  if (cmd === "list") {
    const wifi = args.includes("--wifi");
    await listInterfaces(wifi);
  } else if (cmd === "normalize") {
    const mac = args[1];
    if (!mac) { eprint("normalize requires <mac>"); process.exit(1); }
    console.log(normalizeMac(mac));
  } else if (cmd === "randomize") {
    const local = args.includes("--local");
    const devices = args.slice(1).filter(a => a !== "--local" && a !== "randomize");
    if (!devices.length) {
      await autoRandomize();
      return;
    }
    for (const dev of devices) {
      const mac = randomMac(local);
      eprint(`Randomizing ${dev} to ${mac} ...`);
      await setMac(dev, mac);
    }
  } else if (cmd === "set") {
    const mac = args[1];
    const devices = args.slice(2);
    if (!mac || !devices.length) { eprint("Usage: spoof-mac set <mac> <devices>..."); process.exit(1); }
    const norm = normalizeMac(mac);
    for (const dev of devices) {
      eprint(`Setting ${dev} to ${norm} ...`);
      await setMac(dev, norm);
    }
  } else if (cmd === "reset") {
    const devices = args.slice(1);
    if (!devices.length) { eprint("reset requires <devices>"); process.exit(1); }
    for (const dev of devices) await resetMac(dev);
  } else {
    eprint(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
}

main().catch(e => { eprint(e.message ?? e); process.exit(1); });
