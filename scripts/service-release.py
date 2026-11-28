"""Install the two model gateways and DSH with a checked rollback boundary."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(os.environ.get('DAFEIYU_ROOT') or '/')
REPO = Path(__file__).resolve().parents[1]
UNITS = ('wb-proxy', 'wb-proxy-cn', 'dsh-web')
PORTS = dict(zip(UNITS, (8377, 8378, 63482)))
SYSTEM = ROOT / 'etc/systemd/system'
GATEWAY = ROOT / 'opt/llm-gateway'
FILES = {GATEWAY / 'wb-proxy.mjs': REPO / 'gateway/wb-proxy.mjs',
         **{SYSTEM / (u + '.service'): REPO / 'services' / (u + '.service') for u in UNITS}}


def digest(path):
    if path.is_symlink():
        raise ValueError(f'Review managed symlink first: {path}')
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def manifest():
    files = dict(FILES)
    for unit in UNITS:
        for path in (SYSTEM / (unit + '.service.d')).glob('*.conf'):
            files[path] = None
    return {str(p.relative_to(ROOT)): digest(p) for p in files}


def candidate():
    return {p.name: digest(source) for p, source in FILES.items()}


def fingerprint(installed, proposed):
    return hashlib.sha256(json.dumps([installed, proposed], sort_keys=True).encode()).hexdigest()


def ctl(*args, check=True):
    return subprocess.run(['systemctl', *args], check=check, stdout=subprocess.DEVNULL).returncode == 0


def ready(unit):
    ctl('is-active', '--quiet', unit)
    for attempt in range(30):
        if subprocess.check_output(['ss', '-H', '-ltn', f'sport = :{PORTS[unit]}']).strip():
            return
        subprocess.run(['sleep', '1'], check=True)
    raise RuntimeError(f'Expected listener missing: {PORTS[unit]}')


def atomic_copy(source, target, preserve_owner=False):
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=target.parent)
    os.close(fd)
    stage = Path(name)
    try:
        shutil.copy2(source, stage)
        if preserve_owner and os.getuid() == 0:
            stat = source.stat()
            os.chown(stage, stat.st_uid, stat.st_gid)
        stage.replace(target)
    finally:
        stage.unlink(missing_ok=True)


def install(expected):
    initial = manifest()
    proposed = candidate()
    changes = [p for p, src in FILES.items() if digest(p) != digest(src)]
    if expected is not None and expected != fingerprint(initial, proposed):
        raise ValueError('Installed files changed since --plan')
    if expected is None and any(initial[str(p.relative_to(ROOT))] is not None for p in changes):
        raise ValueError('Existing file differs. Review --plan and pass --upgrade with its fingerprint.')
    enabled = {u: ctl('is-enabled', '--quiet', u, check=False) for u in UNITS}
    active = {u: ctl('is-active', '--quiet', u, check=False) for u in UNITS}
    for directory in (GATEWAY / 'auth', GATEWAY / 'logs', ROOT / 'srv/dsh/logs', SYSTEM):
        directory.mkdir(parents=True, exist_ok=True)
    backups = GATEWAY / 'backups'
    backups.mkdir(mode=0o700, exist_ok=True)
    snapshot = Path(tempfile.mkdtemp(prefix='upgrade.', dir=backups)) if changes else None
    if snapshot:
        modes = {}
        for target in changes:
            if target.exists():
                modes[target.name] = target.stat().st_mode & 0o7777
                atomic_copy(target, snapshot / target.name, preserve_owner=True)
                (snapshot / target.name).chmod(0o600)
        (snapshot / 'before.json').write_text(json.dumps(dict(files=initial, active=active, enabled=enabled, modes=modes), indent=2))
        print(f'Rollback files: {snapshot}', flush=True)
    written, touched, enabled_now = [], [], []
    try:
        if manifest() != initial or candidate() != proposed:
            raise ValueError('Installed files changed during preparation')
        for target in changes:
            atomic_copy(FILES[target], target)
            written.append(target)
        if changes:
            ctl('daemon-reload')
        for unit in UNITS:
            if not enabled[unit]:
                enabled_now.append(unit)
                ctl('enable', unit)
            needs_restart = SYSTEM / (unit + '.service') in changes or (
                unit.startswith('wb-proxy') and GATEWAY / 'wb-proxy.mjs' in changes)
            if needs_restart or not active[unit]:
                touched.append(unit)
                ctl('restart' if active[unit] else 'start', unit)
            ready(unit)
    except BaseException as cause:
        failures = []
        def attempt(action, *args, **kwargs):
            try:
                action(*args, **kwargs)
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                failures.append(str(error))

        # Attempt every independent restoration even if the service manager is unavailable.
        for unit in reversed(touched):
            if not active[unit]:
                attempt(ctl, 'stop', unit)
        for unit in reversed(enabled_now):
            attempt(ctl, 'disable', unit)
        for target in reversed(written):
            old = snapshot / target.name
            if old.exists():
                attempt(atomic_copy, old, target, preserve_owner=True)
                attempt(target.chmod, modes[target.name])
            else:
                attempt(target.unlink, missing_ok=True)
        if written:
            attempt(ctl, 'daemon-reload')
        for unit in touched:
            if active[unit]:
                attempt(ctl, 'restart', unit)
        if failures:
            raise RuntimeError(f'Rollback incomplete. Backup {snapshot}. ' + ' / '.join(failures)) from cause
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--plan', action='store_true')
    group.add_argument('--upgrade', metavar='REVIEWED_FINGERPRINT')
    args = parser.parse_args()
    if args.plan:
        current = manifest()
        proposed = candidate()
        print(json.dumps({'installed': current, 'candidate': proposed,
                          'fingerprint': fingerprint(current, proposed)}, indent=2))
        return
    lock = ROOT / 'run/lock/dsh-service-release.lock'
    lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open('a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        install(args.upgrade)


if __name__ == '__main__':
    main()
