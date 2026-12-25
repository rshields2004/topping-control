// Injected into Topping's page (main world) by the logging build.
// Wraps WebHID / WebUSB / Web Serial calls and prints them to the console with a
// "[TOPPING-USB]" prefix; the main process copies those lines into a log file.
module.exports = String.raw`
(() => {
  if (window.__toppingUsbHooked) return;
  window.__toppingUsbHooked = true;
  const TAG = '[TOPPING-USB]';
  const t0 = performance.now();
  const ts = () => ((performance.now() - t0) / 1000).toFixed(3).padStart(9, ' ');
  const hex = (data) => {
    try {
      let u8;
      if (data instanceof ArrayBuffer) u8 = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) u8 = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      else return String(data);
      return Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join(' ');
    } catch (e) { return '<' + e + '>'; }
  };
  const log = (...parts) => console.log(TAG, ts(), ...parts);
  const id = (d) => {
    if (!d) return '?';
    const v = (n) => (typeof n === 'number' ? n.toString(16).padStart(4, '0') : '?');
    return (d.productName || 'device') + ' [' + v(d.vendorId) + ':' + v(d.productId) + ']';
  };

  // ---------- WebHID ----------
  if (window.HIDDevice) {
    const P = HIDDevice.prototype;
    const listened = new WeakSet();
    const listen = (dev) => {
      if (listened.has(dev)) return;
      listened.add(dev);
      dev.addEventListener('inputreport', (e) => log('HID IN   ', id(dev), 'reportId=' + e.reportId, hex(e.data)));
    };
    const describe = (dev) => {
      try {
        const cols = (dev.collections || []).map((c) => ({
          usagePage: c.usagePage, usage: c.usage,
          input: (c.inputReports || []).map((r) => r.reportId),
          output: (c.outputReports || []).map((r) => r.reportId),
          feature: (c.featureReports || []).map((r) => r.reportId),
        }));
        log('HID DEVICE', id(dev), JSON.stringify(cols));
      } catch (e) { log('HID DEVICE', id(dev), '<' + e + '>'); }
    };
    const open = P.open;
    P.open = async function (...a) {
      const r = await open.apply(this, a);
      log('HID OPEN ', id(this)); describe(this); listen(this);
      return r;
    };
    const sendReport = P.sendReport;
    P.sendReport = function (reportId, data) {
      log('HID OUT  ', id(this), 'reportId=' + reportId, hex(data)); listen(this);
      return sendReport.call(this, reportId, data);
    };
    const sendFeature = P.sendFeatureReport;
    P.sendFeatureReport = function (reportId, data) {
      log('HID FEAT>', id(this), 'reportId=' + reportId, hex(data));
      return sendFeature.call(this, reportId, data);
    };
    const recvFeature = P.receiveFeatureReport;
    P.receiveFeatureReport = async function (reportId) {
      const r = await recvFeature.call(this, reportId);
      log('HID FEAT<', id(this), 'reportId=' + reportId, hex(r));
      return r;
    };
    if (navigator.hid) {
      navigator.hid.getDevices().then((ds) => ds.forEach((d) => { describe(d); if (d.opened) listen(d); })).catch(() => {});
      navigator.hid.addEventListener('connect', (e) => log('HID CONNECT', id(e.device)));
      navigator.hid.addEventListener('disconnect', (e) => log('HID DISCONNECT', id(e.device)));
    }
  }

  // ---------- WebUSB ----------
  if (window.USBDevice) {
    const P = USBDevice.prototype;
    const setup = (s) => s ? JSON.stringify({ type: s.requestType, rcpt: s.recipient, req: s.request, val: s.value, idx: s.index }) : '';
    const wrap = (name, fmt) => {
      const orig = P[name];
      if (!orig) return;
      P[name] = async function (...a) {
        const r = await orig.apply(this, a);
        try { log('USB ' + name.padEnd(17), id(this), fmt(a, r)); } catch (e) { log('USB ' + name, '<' + e + '>'); }
        return r;
      };
    };
    wrap('open', () => '');
    wrap('selectConfiguration', (a) => 'config=' + a[0]);
    wrap('claimInterface', (a) => 'iface=' + a[0]);
    wrap('selectAlternateInterface', (a) => 'iface=' + a[0] + ' alt=' + a[1]);
    wrap('controlTransferOut', (a, r) => setup(a[0]) + ' data=' + (a[1] ? hex(a[1]) : '') + ' status=' + (r && r.status));
    wrap('controlTransferIn', (a, r) => setup(a[0]) + ' len=' + a[1] + ' -> ' + (r && r.data ? hex(r.data) : '') + ' status=' + (r && r.status));
    wrap('transferOut', (a, r) => 'ep=' + a[0] + ' data=' + hex(a[1]) + ' status=' + (r && r.status));
    wrap('transferIn', (a, r) => 'ep=' + a[0] + ' len=' + a[1] + ' -> ' + (r && r.data ? hex(r.data) : '') + ' status=' + (r && r.status));
  }

  // ---------- Web Serial ----------
  if (window.SerialPort) {
    const P = SerialPort.prototype;
    const open = P.open;
    P.open = async function (opts) {
      const r = await open.call(this, opts);
      let info = {}; try { info = this.getInfo(); } catch {}
      log('SERIAL OPEN', JSON.stringify(info), JSON.stringify(opts));
      return r;
    };
    const W = WritableStreamDefaultWriter.prototype;
    const write = W.write;
    W.write = function (chunk) {
      if (chunk instanceof Uint8Array || chunk instanceof ArrayBuffer) log('SERIAL OUT', hex(chunk));
      return write.call(this, chunk);
    };
    const R = ReadableStreamDefaultReader.prototype;
    const read = R.read;
    R.read = async function () {
      const r = await read.call(this);
      if (r && r.value && (r.value instanceof Uint8Array)) log('SERIAL IN ', hex(r.value));
      return r;
    };
  }

  log('hooks installed', 'hid=' + !!window.HIDDevice, 'usb=' + !!window.USBDevice, 'serial=' + !!window.SerialPort);
})();
`;
