# Topping Control

A small Windows app for **TOPPING Home WEB** (https://home.toppingaudio.com), so the Topping DX5 II
(and other supported Topping devices) can be controlled from a PC without installing Chrome or Edge.
It's built with Electron, which bundles Chromium - the page needs it for USB device access.

Unofficial; not affiliated with Topping.

## Features
- **Tray volume control**: the keyboard / mouse volume keys change the DX5 II's own hardware volume
  (not Windows' volume), so a Logitech thumb wheel set to "Volume control" in Logi Options+ adjusts the DAC.
  Shows a small volume pop-up, has a configurable step size and a "loudest allowed" safety limit, and
  follows changes made with the DAC's knob. Volume keys go back to Windows when the DAC is disconnected.
- **Self-updating**: checks this repo's latest GitHub release, downloads the installer, checks its
  SHA-256 and installs it silently, then reopens.
- Opens TOPPING Home WEB in its own window.
- USB / HID / serial access is allowed **only** for `toppingaudio.com` (and the app's own volume bridge),
  and only for Topping devices (USB vendor ID `152a`).
- Device picker when the page asks to connect (auto-selects if there's only one device).
- Links to other sites open in your default browser; retry page if the site can't be reached.
- **Tools → Record USB log**: records the USB commands the page sends to the device
  (saved to `Topping USB log.txt` on the Desktop). `Ctrl+M` adds a marker line.
  Used to reverse engineer features such as hardware volume control.

## Install
Run `Topping-Control-Setup-<version>.exe`. It installs per-user (no admin needed) to
`%LOCALAPPDATA%\Programs\Topping Control`, adds Start menu and Desktop shortcuts, and appears in
Settings → Apps for uninstalling.

The installer isn't code-signed, so SmartScreen may warn the first time (More info → Run anyway).

## DX5 II USB protocol (volume)
Worked out from USB logs of TOPPING Home WEB (Tools → Record USB log). 16-byte HID reports, report ID 0:

| Bytes | Meaning |
|---|---|
| 0-1 | `22 33` header |
| 2 | `20` write / reply, `10` read request |
| 3-4 | part count, part index |
| 5 | `71` command group |
| 6 | command: `02` volume, `03` mute, `0c` read all settings (52 parts) |
| 7-10 | value, 32-bit big-endian |
| 11-12 | checksum (device fills it; host sends `00 00`) |
| 13-15 | `66 77 00` trailer |

Volume value = attenuation in 0.5 dB steps (`0` = 0 dB, `63` = -31.5 dB). Part 9 of the settings dump is
the volume. The DAC sends a `02` report by itself when its knob changes the volume.

## Releasing a new version
1. Bump `version` in `package.json` and commit.
2. `git tag vX.Y.Z && git push origin main --tags`
3. GitHub Actions (`.github/workflows/release.yml`) builds the installer on Windows and publishes the release.
   Installed copies pick it up automatically (or via tray → Check for updates).

The repo must be **public** for the app to see releases without a login.

## Development
```bash
npm install
npm start            # run from source
npm run build:win    # build release/Topping-Control-Setup-<version>.exe (needs NSIS: winget install NSIS.NSIS)
```

## Project layout
- `main.js` - Electron main process (window, device permissions, menus, USB logging)
- `usb-logger-hook.js` - script injected into the Topping page to log WebHID/WebUSB/Serial traffic
- `volume-bridge.html`, `bridge-preload.js` - hidden page that talks to the DAC over WebHID (volume/mute)
- `osd.html` - on-screen volume pop-up
- `assets/` - app and tray icons
- `scripts/set-exe-resources.js` - sets the .exe icon and version info (pure JS, no Wine)
- `installer/installer.nsi` - NSIS installer script
- `scripts/build-installer.js` - builds the installer (works on Windows, macOS and Linux)

