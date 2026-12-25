// Sets the icon and version details on the built "Topping Control.exe" using pure JavaScript
// (resedit), so no Wine is needed when building on Linux.
// Usage: node scripts/set-exe-resources.js <path-to-exe> <icon.ico> <version>
const fs = require('fs');
const ResEdit = require('resedit');

const [exePath, icoPath, version] = process.argv.slice(2);
if (!exePath || !icoPath || !version) {
  console.error('Usage: node scripts/set-exe-resources.js <exe> <ico> <version>');
  process.exit(1);
}

const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);

// Icon: replace the main icon group (Electron's default) with ours.
const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups.length ? groups[0].id : 1;
const lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
  res.entries, groupId, lang, iconFile.icons.map((i) => i.data)
);

// Version info shown in file properties and Task Manager.
const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
while (parts.length < 4) parts.push(0);
let vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
if (!vi) vi = ResEdit.Resource.VersionInfo.createEmpty();
vi.setFileVersion(...parts);
vi.setProductVersion(...parts);
const langs = vi.getAllLanguagesForStringValues();
const target = langs.length ? langs[0] : { lang: 1033, codepage: 1200 };
vi.setStringValues(target, {
  FileDescription: 'Topping Control',
  ProductName: 'Topping Control',
  CompanyName: 'Rowan Shields (unofficial)',
  LegalCopyright: 'Unofficial app for TOPPING Home WEB',
  OriginalFilename: 'Topping Control.exe',
  InternalName: 'Topping Control',
  FileVersion: version,
  ProductVersion: version,
});
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`Set icon and version ${version} on ${exePath}`);
