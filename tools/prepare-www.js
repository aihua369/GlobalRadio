/* Copy the web assets into www/ before Capacitor syncs them into Android.
 * Keeping the App source at the repository root lets GitHub Pages serve it
 * directly, while Capacitor only packages what the app actually needs.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'www');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'icons'), { recursive: true });

['index.html', 'style.css', 'app.js', 'manifest.json', 'sw.js'].forEach(function (file) {
  fs.copyFileSync(path.join(root, file), path.join(out, file));
});

fs.readdirSync(path.join(root, 'icons'))
  .filter(function (file) { return file.endsWith('.png'); })
  .forEach(function (file) {
    fs.copyFileSync(path.join(root, 'icons', file), path.join(out, 'icons', file));
  });

console.log('www/ is ready for Capacitor.');
