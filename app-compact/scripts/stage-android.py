#!/usr/bin/env python3
"""Stage a native Compact build from the Git index. No keys, installs or network."""
import argparse
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'app-compact'
SHELL = '2fad581130b219727311ddece253cdb786a560f4'
MODULES = ('android', 'app', 'browser', 'camera', 'core', 'filesystem', 'share', 'cli', 'synapse')


def git(*args, input_data=None):
    return subprocess.check_output(['git', *args], cwd=ROOT, input=input_data)


def replace_once(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f'Expected one {old!r} in {path.name}')
    path.write_text(text.replace(old, new, 1))


def stage_template(stage_dir):
    """Copy only pinned native blobs, in one batch and without filters."""
    rows = git('ls-tree', '-rz', SHELL, '--', 'app-compact/android',
               'app-compact/capacitor.config.ts').split(b'\0')
    entries = []
    for row in rows:
        if not row:
            continue
        header, raw = row.split(b'\t', 1)
        mode, kind, oid = header.split()
        name = Path(os.fsdecode(raw))
        if (mode not in (b'100644', b'100755') or kind != b'blob' or '..' in name.parts
                or not (name.parts[:2] == ('app-compact', 'android')
                        or name.as_posix() == 'app-compact/capacitor.config.ts')):
            raise ValueError('Unexpected entry in pinned native shell')
        entries.append((oid, name, mode))
    if not entries:
        raise ValueError('Missing pinned native shell')

    # Never delimit binary bodies by a newline or rely on the working tree.
    source = io.BytesIO(git('cat-file', '--batch', input_data=b''.join(
        oid + b'\n' for oid, _, _ in entries)))
    for oid, name, mode in entries:
        parts = source.readline().split()
        if len(parts) != 3 or parts[:2] != [oid, b'blob'] or not parts[2].isdigit():
            raise ValueError('Unexpected pinned blob header')
        size = int(parts[2])
        data = source.read(size)
        if len(data) != size or source.read(1) != b'\n':
            raise ValueError('Incomplete pinned blob')
        dest = stage_dir / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb') as f:
            f.write(data)
        if mode == b'100755':
            dest.chmod(0o755)
    if source.read(1):
        raise ValueError('Unexpected data after native shell')


def stage(modules):
    # Only the tracked build inputs go into the staging tree. In particular,
    # never copy a whole checkout with local env, credentials or old dist.
    paths = ['contracts', 'app-compact/src', 'app-compact/public', 'app-compact/index.html',
             'app-compact/package.json', 'app-compact/tsconfig.json', 'app-compact/vite.config.ts',
             'app-compact/scripts/android-webview-insets.patch', 'app-compact/scripts/android']
    files = git('ls-files', '-z', '--', *paths)
    if git('ls-files', '--unmerged', '--', *paths) or git('diff', '--name-only', '--', *paths):
        raise ValueError('Unmerged or unstaged build inputs; stage the intended revision first')
    for item in files.rstrip(b'\0').split(b'\0'):
        path = ROOT / os.fsdecode(item)
        if path.is_symlink() or re.search(r'(^|/)(\.env|secrets\.|\.dev\.vars)|\.(jks|keystore|pem|p12)$', path.as_posix()):
            raise ValueError('Unexpected file in client build inputs')
    shell_lock = json.loads(git('show', f'{SHELL}:app-compact/package-lock.json'))['packages']
    modules = modules.resolve(strict=True)
    stage_dir = Path(tempfile.mkdtemp(prefix='travel-compact-android-'))
    app = stage_dir / 'app-compact'
    subprocess.run(['git', 'checkout-index', '--prefix=' + str(stage_dir) + '/', '-z', '--stdin'],
                   input=files, cwd=ROOT, check=True)
    # Reuse the reviewed native template, never its stale web sources.
    stage_template(stage_dir)
    for patch in ('android-webview-insets.patch', 'android/bridges.patch'):
        subprocess.run(['git', 'apply', '--no-index', '--whitespace=error', str(app / 'scripts' / patch)],
                       cwd=app, check=True)
    shutil.copyfile(app / 'scripts/android/androidMedia.ts', app / 'src/lib/androidMedia.ts')

    package = app / 'android/app/src/main/java/com/ftjdfr/travelexpensecompact'
    shutil.copyfile(app / 'scripts/android/ReceiptReader.java', package / 'ReceiptReader.java')
    replace_once(package / 'MainActivity.java', 'extends BridgeActivity {}', """extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle state) {
        registerPlugin(ReceiptReader.class);
        super.onCreate(state);
    }
}""")
    replace_once(app / 'android/app/build.gradle', 'dependencies {',
                 "dependencies {\n    implementation 'com.google.mlkit:text-recognition-chinese:16.0.1'")

    manifest = json.loads((app / 'package.json').read_text())
    version = manifest['version']
    major, minor, patch = map(int, version.split('.'))
    if not (0 <= minor < 100 and 0 <= patch < 100) or f"APP_VERSION = '{version}'" not in (app / 'src/lib/constants.ts').read_text():
        raise ValueError('Compact version mismatch or invalid build number')
    code = major * 10000 + minor * 100 + patch
    gradle = app / 'android/app/build.gradle'
    replace_once(gradle, 'versionCode 2405', f'versionCode {code}')
    replace_once(gradle, 'versionName "0.24.5"', f'versionName "{version}"')
    replace_once(gradle, "rootProject.file('keystore.properties')",
                 "new File(System.getenv('TRAVEL_RELEASE_PROPS') ?: 'keystore.properties')")
    replace_once(gradle, "rootProject.file(keystoreProps['storeFile'])",
                 "new File(keystorePropsFile.parentFile, keystoreProps['storeFile'])")

    # Reuse installed dependencies, but don't let native Gradle write into
    # the web project or the template's node_modules.
    shutil.copytree(WEB / 'node_modules', app / 'node_modules', symlinks=True,
                    ignore=shutil.ignore_patterns('@capacitor', '.vite*', '.compact-smoke-*', '.cache', '.env*'))
    for name in MODULES:
        package = '@capacitor/' + name
        source = modules / package
        expected = shell_lock['node_modules/' + package]['version']
        if json.loads((source / 'package.json').read_text())['version'] != expected:
            raise ValueError('Wrong installed version of ' + package)
        if name != 'synapse':  # Transitive bridge used by Filesystem, not a native plugin.
            manifest['devDependencies' if name == 'cli' else 'dependencies'][package] = expected
        shutil.copytree(source, app / 'node_modules' / package, symlinks=True,
                        ignore=shutil.ignore_patterns('build', '.gradle', '.env*'))
    (app / 'package.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(app)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('native_modules', type=Path, help='node_modules of the pinned Capacitor shell')
    stage(parser.parse_args().native_modules)
