"""Activate a versioned console release and restore its resources on failure."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(os.environ.get('DAFEIYU_ROOT') or '/')
APP = ROOT / 'opt/cohabit-console'
CURRENT = APP / 'current'
DATA = ROOT / 'var/lib/cohabit-console'
PREVIOUS = DATA / 'previous-release'
UNIT = ROOT / 'etc/systemd/system/cohabit-console.service'
DROPINS = [UNIT.with_name(UNIT.name + '.d') / f'30-runtime-{role}.conf' for role in ('claude','gemini','grok')]
HISTORY = ROOT / 'var/backups/cohabit-console/releases'
NODE = ROOT / 'usr/local/node22bin/node'
MANAGED = [CURRENT, UNIT, *DROPINS, PREVIOUS]


def run(*args, check=True, **kwargs):
    return subprocess.run(list(map(str, args)), check=check, **kwargs)


def ctl(*args, check=True):
    return run('systemctl', *args, 'cohabit-console', check=check, stdout=subprocess.DEVNULL).returncode == 0


def inspect(path):
    if path.is_symlink():
        return {'link': os.readlink(path)}
    if path.exists():
        s = path.stat()
        if not stat.S_ISREG(s.st_mode):
            raise ValueError(f'Unexpected managed file type: {path}')
        return {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'mode': stat.S_IMODE(s.st_mode),
                'uid': s.st_uid, 'gid': s.st_gid}
    return None


def state():
    return [inspect(p) for p in MANAGED]


def replace(path, *, link=None, source=None, text=None, metadata=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as temp:
        staged = Path(temp) / 'file'
        if link is not None:
            staged.symlink_to(link)
        elif source is not None:
            shutil.copy2(source, staged)
            if metadata and os.getuid() == 0:
                os.chown(staged, metadata['uid'], metadata['gid'])
        else:
            staged.write_text(text)
        staged.replace(path)


def snapshot():
    folder = Path(tempfile.mkdtemp(prefix='switch-', dir=HISTORY))
    before = state()
    for i, (path, entry) in enumerate(zip(MANAGED, before)):
        if entry and 'sha256' in entry:
            shutil.copy2(path, folder / str(i))
    info = {'before': before, 'enabled': ctl('is-enabled','--quiet',check=False),
            'active': ctl('is-active','--quiet',check=False)}
    (folder/'state.json').write_text(json.dumps(info))
    return folder, info


def restore_files(folder, before):
    for i, (path, entry) in enumerate(zip(MANAGED, before)):
        if inspect(path) == entry:
            continue
        if entry is None:
            path.unlink(missing_ok=True)
        elif 'link' in entry:
            replace(path, link=entry['link'])
        else:
            replace(path, source=folder/str(i), metadata=entry)


def healthy():
    url = 'http://127.0.0.1:6380/api/health'
    if ROOT != Path('/'):
        url = os.environ.get('CONSOLE_TEST_HEALTH_URL', url)
    for _ in range(30):
        try:
            if ctl('is-active','--quiet',check=False):
                with urllib.request.urlopen(url, timeout=1) as response:
                    if json.load(response).get('ok') is True:
                        return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise RuntimeError('Console health check failed')


def restore(folder, info):
    if not info['active']:
        ctl('stop', check=False)
    if not info['enabled']:
        ctl('disable', check=False)
    restore_files(folder, info['before'])
    run('systemctl','daemon-reload')
    if info['enabled']:
        ctl('enable')
    if info['active']:
        ctl('restart')
        healthy()


def deploy(args):
    source = None
    if args.rollback:
        source = (HISTORY / args.rollback).resolve(strict=True)
        if source.parent != HISTORY.resolve() or not source.name.startswith('switch-'):
            raise ValueError('Unknown rollback receipt')
        old = json.loads((source/'state.json').read_text())
        if old.get('after') != state():
            raise ValueError('Deployment files changed since receipt creation')
    else:
        release = Path(args.release).resolve(strict=True)
        if release.parent != (APP/'releases').resolve() or not (release/'deploy/cohabit-console.service').is_file():
            raise ValueError('Expected a complete release below releases/')
        if args.code_only and not (CURRENT.is_symlink() and UNIT.is_file()):
            raise ValueError('Existing service required for code-only release')
        if CURRENT.exists() and not CURRENT.is_symlink():
            raise ValueError('current must be a release symlink')
        if not (release/'node_modules/qrcode').is_dir():
            run('npm','ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund',cwd=release)
        run(NODE,'--check',release/'server.mjs')
        if run('id','cohabit-console',check=False,stdout=subprocess.DEVNULL).returncode:
            run('useradd','--system','--no-create-home','--home-dir',DATA,'--shell','/usr/sbin/nologin','cohabit-console')
        run('install','-d','-m','700','-o','cohabit-console','-g','cohabit-console',DATA)
    folder, info = snapshot()
    print(f'Rollback receipt: {folder.name}', flush=True)
    try:
        if source:
            restore(source, old)
        else:
            previous = os.readlink(CURRENT) if CURRENT.is_symlink() else None
            if previous is None or CURRENT.resolve() != release:
                replace(CURRENT, link=str(release))
            if not args.code_only:
                replace(UNIT, source=release/'deploy/cohabit-console.service')
                run(NODE,release/'deploy/runtime-dropins.mjs')
            run('systemctl','daemon-reload')
            if not info['enabled']:
                ctl('enable')
            ctl('restart')
            healthy()
            if previous and Path(os.path.realpath(CURRENT.parent / previous)) != release:
                replace(PREVIOUS, text=previous+'\n')
        info['after'] = state()
        (folder/'state.json').write_text(json.dumps(info))
    except BaseException:
        restore(folder, info)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', nargs='?')
    parser.add_argument('--rollback', metavar='RECEIPT')
    parser.add_argument('--code-only', action='store_true', help='Retain installed unit and all drop-ins')
    args = parser.parse_args()
    if bool(args.release) == bool(args.rollback):
        parser.error('Specify one release directory or --rollback RECEIPT')
    if ROOT == Path('/') and os.getuid() != 0:
        parser.error('Run on the project server as root')
    os.environ['PATH'] = ':'.join(str(ROOT/p) for p in ('usr/local/node22bin','usr/local/nodejs22/bin','usr/local/bin')) + ':' + os.environ['PATH']
    HISTORY.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (HISTORY/'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(args)


if __name__ == '__main__':
    main()
