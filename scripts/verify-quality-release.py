"""Verify a P0 candidate in its complete repository; never install or deploy it."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def check_manifest(root, manifest):
    files = manifest.get('files')
    if not isinstance(files, dict) or not files:
        return ['empty or invalid file manifest']
    errors = []
    for name, expected in files.items():
        path = root / name
        if Path(name).is_absolute() or '..' in Path(name).parts or not path.resolve().is_relative_to(root.resolve()):
            errors.append(f'unsafe path: {name}')
        elif not path.is_file() or path.is_symlink():
            errors.append(f'missing or symlink: {name}')
        elif hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            errors.append(f'changed: {name}')
    return errors


def run_checks(root, output, manifest, commands, runner=subprocess.run):
    report = {'status': 'running', 'productionVerified': False, 'commands': []}

    def finish(status, **extra):
        report.update(status=status, **extra)
        (output / 'result.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        return report

    errors = check_manifest(root, manifest)
    if errors:
        return finish('source_mismatch', errors=errors)
    for name, command in commands:
        try:
            result = runner(command, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, timeout=900)
            code, log = result.returncode, result.stdout
        except (OSError, subprocess.TimeoutExpired) as error:
            code, log = -1, str(error)
        (output / f'{name}.txt').write_text(log)
        report['commands'].append({'name': name, 'argv': command, 'exit': code})
        if code:
            return finish('environment_blocked' if name == 'loopback' else 'failed')
    errors = check_manifest(root, manifest)
    if errors:
        return finish('source_changed_during_checks', errors=errors)
    return finish('local_suites_passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True, help='New evidence directory; existing paths are refused')
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    args.output.mkdir(parents=True, exist_ok=False)
    # Git discovery includes new test files while respecting ignored private copies.
    listed = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=ROOT).decode().split('\0')
    tests = sorted({p for p in listed if p.endswith('.test.mjs') and not p.startswith('docs/')})
    if not tests:
        raise RuntimeError('No Node tests discovered')
    tests.append('dafeiyu-social-understanding/test.mjs')
    commands = [
        ('loopback', ['node', '-e', "const s=require('node:net').createServer();s.on('error',e=>{console.error(e.code);process.exitCode=1});s.listen(0,'127.0.0.1',()=>s.close())"]),
        ('node-all', ['node', '--import', './scripts/test-network-guard.mjs', '--test', '--test-timeout=20000', *tests]),
        ('installers', [sys.executable, 'scripts/test_installers.py']),
        ('release-verifier', [sys.executable, 'scripts/test_quality_release.py']),
    ]
    report = run_checks(ROOT, args.output, manifest, commands)
    print(json.dumps({'status': report['status'], 'evidence': str(args.output.resolve()), 'productionVerified': False}))
    return 0 if report['status'] == 'local_suites_passed' else 1


if __name__ == '__main__':
    sys.exit(main())
