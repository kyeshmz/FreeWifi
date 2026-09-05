# FreeWifi — Bun Spin-off with Compiled Executable

> **Bun spin-off with compiled executable** — fork of [kylemcdonald/FreeWifi](https://github.com/kylemcdonald/FreeWifi) rewritten in Bun + `bun build --compile` to two standalone Mach-O binaries (no Python/pip).

This is **not** the original repo. Original Python implementation lives at [`kylemcdonald/FreeWifi`](https://github.com/kylemcdonald/FreeWifi) (MIT, 2017). This `bun/` directory is an independent port that ships as **two compiled executables** (`wifi-users` + `spoof-mac`, 60M each, `dist/` via `bun --compile`, distributables in `release/` as `tar.gz`/`zip` ~22M). Python version in `../wifi-users.py` is untouched. See [Releases](https://github.com/kyeshmz/FreeWifi/releases/tag/v1.0.0).

*Dedicated to Lauren McCarthy, as the original was — plus every café with a 30-minute timer.*

---

## Why a fork?

| Original (`python wifi-users.py`) | This fork (`bun` + compiled) |
|---|---|
| `python`, `pip`, `netifaces` C extension, `SpoofMAC` | `bun` at build time only; end-user gets a single `~60M` Mach-O binary |
| `sudo pip install -r requirements.txt` | `curl -LO` a tarball, `chmod +x`, run |
| macOS/Linux only with Python dev headers | Same platforms, but no headers — `tcpdump` + `networksetup`/`ip` only |
| `tqdm` progress bar | Tiny stderr bar, same regexes |
| One script | **Two distributables**: `wifi-users` (scanner) + `spoof-mac` (MAC spoofer) |

---

## Layout

```
FreeWifi/                  # original repo (python)
  wifi-users.py
  requirements.txt
  bun/                     # <-- this fork lives here
    src/
      wifi-users.ts        # port of wifi-users.py — finds active MACs via tcpdump
      spoof-mac.ts         # port of SpoofMAC — list / randomize / set / reset
    dist/                  # compiled binaries (gitignored, built via `bun run build`)
      wifi-users           # darwin-arm64, 60M, Mach-O
      spoof-mac
    release/               # distributable archives (tar.gz + zip) — 2 distributables
      freewifi-wifi-users-darwin-arm64.tar.gz
      freewifi-wifi-users-darwin-arm64.zip
      freewifi-spoof-mac-darwin-arm64.tar.gz
      freewifi-spoof-mac-darwin-arm64.zip
    package.json
    README.md              # this file
    LICENSE                # MIT, same as upstream
```

---

## Quick start (fork user)

### Option A — Distributable (no Bun, no Python)

Grab one of the two distributables from `release/` (or [Releases](../../releases)):

```bash
# 1. wifi-users — scan for heavy users on the AP
curl -LO https://github.com/YOU/FreeWifi-bun/releases/latest/download/freewifi-wifi-users-darwin-arm64.tar.gz
tar -xzf freewifi-wifi-users-darwin-arm64.tar.gz
chmod +x wifi-users
sudo chmod o+r /dev/bpf*          # macOS, once per reboot
sudo ./wifi-users -p 1000

# 2. spoof-mac — change your MAC
curl -LO https://github.com/YOU/FreeWifi-bun/releases/latest/download/freewifi-spoof-mac-darwin-arm64.tar.gz
tar -xzf freewifi-spoof-mac-darwin-arm64.tar.gz
chmod +x spoof-mac
./spoof-mac list --wifi
sudo ./spoof-mac randomize Wi-Fi
sudo ./spoof-mac set aa:bb:cc:dd:ee:ff en0
sudo ./spoof-mac reset en0
```

For the simplest workflow, just run `sudo ./spoof-mac`. It automatically finds
your Wi-Fi interface, chooses a locally administered MAC address, and retries
with another address if the change fails. `sudo ./spoof-mac randomize` is an
equivalent shortcut.

Each `tar.gz` is ~20M, `zip` is same. Linux? Use the `-linux-x64` variant (cross-compiled from macOS).

### Option B — Run from source (Bun)

```bash
cd bun
bun install

# live TS, no compile
bun src/wifi-users.ts --help
bun src/wifi-users.ts -p 1000 -i en0 -s "MySSID" -r 10
bun src/spoof-mac.ts list --wifi
bun src/spoof-mac.ts normalize AA-BB-CC-DD-EE-FF

# needs sudo for real use
sudo bun src/wifi-users.ts -p 1000
sudo bun src/spoof-mac.ts
sudo bun src/spoof-mac.ts randomize Wi-Fi
```

---

## Building the 2 distributables

This fork ships **two independent distributables** — they version and release separately:

1. **`wifi-users`** — passive scanner (`tcpdump` wrapper)
2. **`spoof-mac`** — MAC spoofer (`ifconfig`/`ip link` wrapper)

```bash
cd bun

# current arch only (darwin-arm64 on Apple Silicon, 60M each)
bun run build              # → dist/wifi-users + dist/spoof-mac

# cross-compile + archives
bun run dist               # build + tar.gz + zip → release/ (4 files, 2 distributables)
bun run dist:all           # also linux-x64 + darwin-x64 binaries (needs cross toolchain)
bun run dist:clean         # remove release/

# manual
bun build --compile --target=bun-darwin-arm64 src/wifi-users.ts --outfile dist/wifi-users
bun build --compile --target=bun-linux-x64   src/wifi-users.ts --outfile dist/wifi-users-linux-x64
tar -czf release/freewifi-wifi-users-darwin-arm64.tar.gz -C dist wifi-users
zip -j release/freewifi-wifi-users-darwin-arm64.zip dist/wifi-users
```

| Script | Output | Size |
|---|---|---|
| `bun run build` | `dist/wifi-users`, `dist/spoof-mac` | 60M each |
| `bun run dist` | `release/*.tar.gz` + `release/*.zip` | ~20M each (compressed) |
| `bun run build:all` | plus `-linux-x64`, `-darwin-x64` variants | 4 binaries |

`dist/` is gitignored; `release/` is not — commit or upload `release/*` as GitHub Release assets.

---

## How to fork this fork

Want your own copy?

```bash
# 1. Fork on GitHub: click Fork on kylemcdonald/FreeWifi, then
#    push this bun/ port to your fork, or fork this repo directly if mirrored.

# 2. Clone your fork
git clone https://github.com/YOURNAME/FreeWifi
cd FreeWifi/bun

# 3. Make it yours
# edit package.json: name, repository.url, version
# edit README.md: replace YOU/FreeWifi-bun links

# 4. Publish distributables
bun install
bun run dist          # creates release/*.tar.gz
gh release create v1.0.0 release/*.tar.gz release/*.zip --title "v1.0.0"
```

Or extract just the Bun fork as a standalone repo:

```bash
git subtree split -P bun -b bun-fork
git push https://github.com/YOURNAME/FreeWifi-bun bun-fork:main
```

---

## Compatibility notes vs upstream

- `wireless` → `networksetup -listallhardwareports` / `-getairportnetwork` (macOS), `nmcli`/`iwconfig` on Linux.
- `netifaces` → `netstat -rn` / `route -n get default`.
- `netaddr.EUI` → lowercase colon normalization only.
- `tqdm` → manual stderr bar, same ` {n}/{total} {bar} {pct}` feel.
- `tcpdump` regexes identical: ` BSSID:(\S+) `, `(SA|DA|BSSID):(mac)`, ` length (\d+)`.
- Sorting matches Python: `reversed(sorted_desc[:N])` so top-N prints smallest-first.
- Requires `tcpdump` (`brew install tcpdump` / `apt install tcpdump`) and optionally `sudo`.
- Not tested on Windows (same as original).

---

## License

MIT, same as upstream.

> Copyright (c) 2017 Kyle McDonald — original FreeWifi  
> Bun port (c) 2026 contributors — MIT

See [`LICENSE`](./LICENSE) and [`../license.md`](../license.md).

---

## Upstream

- Original: https://github.com/kylemcdonald/FreeWifi
- Issues/PRs for Python behavior → upstream. Issues/PRs for Bun port → this `bun/` subtree.
