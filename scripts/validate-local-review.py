"""Run current-source regression suites with loopback-only Node networking."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]


def node_tests():
    paths = subprocess.check_output(['git','ls-files','--cached','--others','--exclude-standard','-z'], cwd=ROOT).decode().split('\0')
    tests = sorted({p for p in paths if p.endswith('.test.mjs') and not p.startswith('docs/') and (ROOT/p).is_file()})
    if not tests:
        raise RuntimeError('No current Node tests found')
    return [*tests, 'dafeiyu-social-understanding/test.mjs']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['node','other','browser','all'])
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    guard = (ROOT/'scripts/test-network-guard.mjs').as_uri()
    env = {**os.environ, 'NODE_OPTIONS':os.environ.get('NODE_OPTIONS','') + ' --import=' + guard}
    commands = []
    if args.mode in ('node','all'):
        commands.append(('node-all',['node','--test','--test-timeout=30000',*node_tests()]))
    if args.mode in ('other','all'):
        commands += [('installers',[sys.executable,'scripts/test_installers.py']),
                     ('python-bridge',[sys.executable,'-m','unittest','discover','-s','bili-video','-p','*test.py']),
                     ('release-verifier',[sys.executable,'scripts/test_quality_release.py'])]
    results = []
    shots = ROOT/'ai-character-console/test-results'
    if args.mode in ('browser','all'):
        commands.extend((p.stem,[sys.executable,str(p)]) for p in sorted((ROOT/'ai-character-console/test').glob('browser*qa.py')))
        commands.append(('presentation',[sys.executable,'ai-character-console/test/browser_presentation_offline.py','--output',str(out/'presentation')]))
    old = {p.name:p.read_bytes() for p in shots.glob('*.png')} if args.mode in ('browser','all') else {}
    try:
        for name, command in commands:
            start = time.monotonic()
            with (out/(name+'.txt')).open('w') as log:
                try:
                    code = subprocess.run(command,cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=180).returncode
                except (OSError,subprocess.TimeoutExpired) as error:
                    log.write(str(error)); code = -1
            results.append(dict(name=name,command=command,exit_code=code,seconds=round(time.monotonic()-start,2)))
            (out/(args.mode+'-results.json')).write_text(json.dumps(results,indent=2))
            print(name, code, flush=True)
    finally:
        if args.mode in ('browser','all'):
            saved = out/'screenshots'
            saved.mkdir(exist_ok=True)
            for p in shots.glob('*.png'):
                (saved/p.name).write_bytes(p.read_bytes())
                if p.name in old:
                    p.write_bytes(old[p.name])
                else:
                    p.unlink()
    return int(any(r['exit_code'] for r in results))


if __name__ == '__main__':
    sys.exit(main())
