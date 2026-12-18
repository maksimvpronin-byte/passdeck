const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (process.platform !== 'darwin') process.exit(0);

const source = path.resolve(__dirname, '../apps/desktop/src/main/native/auto-type-macos.swift');
const output = path.resolve(__dirname, '../apps/desktop/build/passdeck-autotype-macos');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-autotype-'));
const run = (bin, args) => execFileSync(bin, args, { stdio: 'inherit' });

try {
  const architectures = process.argv.includes('--host')
    ? [process.arch === 'arm64' ? 'arm64' : 'x86_64']
    : ['arm64', 'x86_64'];
  const binaries = architectures.map((arch) => {
    const binary = path.join(temp, arch);
    run('/usr/bin/xcrun', [
      'swiftc', '-O', '-target', arch + '-apple-macos13.0', source, '-o', binary,
    ]);
    return binary;
  });
  const compiled = path.join(temp, 'passdeck-autotype-macos');
  if (binaries.length === 1) {
    fs.renameSync(binaries[0], compiled);
  } else {
    run('/usr/bin/lipo', ['-create', ...binaries, '-output', compiled]);
  }
  run('/usr/bin/codesign', ['--force', '--sign', '-', compiled]);
  fs.copyFileSync(compiled, output);
  fs.chmodSync(output, 0o755);
} finally {
  fs.rmSync(temp, { force: true, recursive: true });
}
