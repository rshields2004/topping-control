# Topping Control

A small Windows app for **TOPPING Home WEB** (https://home.toppingaudio.com), so the Topping DX5 II
(and other supported Topping devices) can be controlled from a PC without installing Chrome or Edge.
It's built with Electron, which bundles Chromium - the page needs it for USB device access.

Unofficial; not affiliated with Topping.

## Features
- Opens TOPPING Home WEB in its own window.
- USB / HID / serial access is allowed **only** for `toppingaudio.com`.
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

## Development
```bash
npm install
npm start            # run from source
npm run build:win    # build release/Topping-Control-Setup-<version>.exe (needs NSIS: winget install NSIS.NSIS)
```

## Project layout
- `main.js` - Electron main process (window, device permissions, menus, USB logging)
- `usb-logger-hook.js` - script injected into the Topping page to log WebHID/WebUSB/Serial traffic
- `installer/installer.nsi` - NSIS installer script
- `scripts/build-installer.js` - builds the installer (works on Windows, macOS and Linux)

## Roadmap
- Tray mode with DAC hardware volume control from media keys / mouse thumb wheel.
