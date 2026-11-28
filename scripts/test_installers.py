"""Exercise installer control flow entirely inside temporary paths and command stubs."""
import os
import shutil
import shlex
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]


class Installers(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='dafeiyu-install-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / 'staged root'
        self.bin = self.base / 'commands'
        self.bin.mkdir()
        self.log = self.base / 'calls'
        self.env = {**os.environ, 'DAFEIYU_ROOT': str(self.root),
                    'PATH': str(self.bin) + ':' + os.environ['PATH'], 'FIXTURE_LOG': str(self.log)}

    def executable(self, path, source):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('#!/bin/bash\nset -eu\n' + source)
        path.chmod(0o755)

    def run_script(self, name, *args):
        return subprocess.run(['bash', str(REPO / 'scripts' / name), *args],
                              env=self.env, capture_output=True, text=True)

    def node_archive(self):
        package = self.base / 'archive' / 'node-v22.20.0-linux-x64'
        self.executable(package / 'bin/node', 'if [ "${1:-}" = -v ]; then echo v22.20.0; fi\n')
        self.executable(package / 'bin/npx', 'exit 0\n')
        self.executable(package / 'bin/npm', '''prefix=""
while [ "$#" -gt 0 ]; do
 if [ "$1" = --prefix ]; then prefix="$2"; shift; fi
 shift
done
test -n "$prefix"
mkdir -p "$prefix/lib/node_modules/pnpm/bin"
printf '#!/bin/sh\\necho 11.0.0\\n' > "$prefix/lib/node_modules/pnpm/bin/pnpm.mjs"
chmod +x "$prefix/lib/node_modules/pnpm/bin/pnpm.mjs"
ln -s "$prefix/lib/node_modules/pnpm/bin/pnpm.mjs" "$prefix/bin/pnpm"
''')
        archive = self.base / 'node.tar.xz'
        with tarfile.open(archive, 'w:xz') as tar:
            tar.add(package, arcname=package.name)
        self.env['FIXTURE_ARCHIVE'] = str(archive)
        self.executable(self.bin / 'curl', '''echo curl >> "$FIXTURE_LOG"
while [ "$#" -gt 0 ]; do
 if [ "$1" = -o ]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi
 shift
done
exit 1
''')

    def test_fixed_node_paths_exist_even_when_unrelated_system_node_exists(self):
        self.node_archive()
        self.executable(self.bin / 'node', 'echo v18.0.0; exit 1\n')
        result = self.run_script('00-deps.sh', '--node-only')
        self.assertEqual(result.returncode, 0, result.stderr)
        # Ignore local snapshots/review copies excluded from the project.
        units = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '--', '*.service'], cwd=REPO, text=True).splitlines()
        for name in units:
            unit = REPO / name
            for line in unit.read_text().splitlines():
                if line.startswith('ExecStart=') and 'node' in line.split()[0]:
                    executable = line.split('=', 1)[1].split()[0]
                    self.assertTrue(os.access(self.root / executable.lstrip('/'), os.X_OK), (unit, executable))
        self.assertTrue(os.access(self.root / 'usr/local/bin/pnpm', os.X_OK))
        self.assertEqual(self.log.read_text().splitlines(), ['curl'])
        result = self.run_script('00-deps.sh', '--node-only')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.log.read_text().splitlines(), ['curl'])

    def test_old_managed_node_is_replaced_and_preserved(self):
        self.node_archive()
        self.executable(self.root / 'usr/local/nodejs22/bin/node', 'exit 1\n')
        result = self.run_script('00-deps.sh', '--node-only')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((self.root / 'usr/local').glob('nodejs22.previous.*/runtime/bin/node'))), 1)

    def pinned_git(self):
        commits = {name: sha for _, name, sha in (line.split() for line in
                   (REPO / 'scripts/plugins.lock').read_text().splitlines())}
        cases = '\n'.join(f'{name}) echo {sha};;' for name, sha in commits.items())
        self.executable(self.bin / 'git', 'test "$1" = -C && test "$3" = rev-parse || exit 1\ncase "$2" in\n'+cases+'\n*) exit 1;; esac')

    def test_plugin_rerun_preserves_config_persona_sessions_and_profiles(self):
        self.pinned_git()
        self.executable(self.bin / 'node', 'exit 0\n')
        self.executable(self.bin / 'pnpm', 'echo "pnpm $*" >> "$FIXTURE_LOG"\n')
        home = self.root / 'srv/dsh'
        for name in ['aurabot', 'dsh-fish', 'heybox']:
            (home / 'plugins' / name / '.git').mkdir(parents=True)
        for part in ['chat', 'core']:
            (home / 'plugins/aurabot/src' / part).mkdir(parents=True)
        result = self.run_script('02-plugins.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in ['index.mjs', 'experience.mjs', 'selection.mjs', 'live.mjs']:
            self.assertEqual((home / 'plugins-data/aurabot/modules/autonomous-experience' / name).read_bytes(),
                             (REPO / 'autonomous-experience' / name).read_bytes())
        for name in ['index.mjs', 'autonomous.mjs']:
            self.assertEqual((home / 'plugins-data/aurabot/modules/speakup' / name).read_bytes(),
                             (REPO / 'modules/speakup' / name).read_bytes())
        for name in ['index.mjs', 'store.mjs', 'policy.mjs', 'timeline.mjs', 'events.mjs']:
            self.assertEqual((home / 'plugins-data/aurabot/modules/conversation-followup' / name).read_bytes(),
                             (REPO / 'conversation-followup' / name).read_bytes())
        # Resolve the copied dependency graph using real Node, without setup,
        # model calls, servers or the command stubs used by the installer.
        modules = home / 'plugins-data/aurabot/modules'
        imported = subprocess.run([shutil.which('node'), '--input-type=module', '-e',
                                   "import {pathToFileURL} from 'node:url'; for(const p of process.argv.slice(1)){const m=await import(pathToFileURL(p));if(!m.default?.setup)throw Error('missing setup');}",
                                   str(modules / 'autonomous-experience/index.mjs'),
                                   str(modules / 'speakup/index.mjs'),
                                   str(modules / 'conversation-followup/index.mjs')], capture_output=True, text=True)
        self.assertEqual(imported.returncode, 0, imported.stderr)
        for name in ['delivery-store.mjs', 'context-budget.mjs']:
            self.assertEqual((home / 'plugins/aurabot/src/features' / name).read_bytes(),
                             (REPO / ('claude-world' if name == 'context-budget.mjs' else 'runtime-quality') / name).read_bytes())
        self.assertEqual((home / 'plugins/aurabot/src/onebot/client.js').read_bytes(),
                         (REPO / 'dafeiyu-recovery/onebot-client.mjs').read_bytes())
        for name in ['index.mjs']:
            self.assertEqual((home / 'plugins-data/aurabot/modules/runtime-quality' / name).read_bytes(),
                             (REPO / 'runtime-quality' / name).read_bytes())
        paths = ['plugins-data/aurabot/config.json', 'plugins-data/aurabot/personas/dafeiyu.md',
                 'plugins-data/aurabot/sessions.json', 'profiles/web/package.json',
                 'profiles/web/cordis.patch.yml', 'profiles/web/pnpm-workspace.yaml',
                 'profiles/headless/cordis.patch.yml']
        for path in paths:
            (home / path).write_bytes(('private edited contents: ' + path).encode())
        expected = {path: (home / path).read_bytes() for path in paths}
        result = self.run_script('02-plugins.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        for path, content in expected.items():
            self.assertEqual((home / path).read_bytes(), content, path)
        for name in ['index.mjs', 'experience.mjs', 'selection.mjs', 'live.mjs']:
            self.assertEqual((home / 'plugins-data/aurabot/modules/autonomous-experience' / name).read_bytes(),
                             (REPO / 'autonomous-experience' / name).read_bytes())
        self.assertEqual(self.log.read_text().splitlines(), ['pnpm install', 'pnpm install'])

    def test_heybox_refresh_patch_is_applied_and_preserved_by_plugin_entry(self):
        actual_node = shutil.which('node')
        helper = REPO / 'plugins/heybox-refresh/apply.mjs'
        self.executable(self.bin / 'node',
                        'if [ "$1" = ' + shlex.quote(str(helper)) + ' ]; then exec '
                        + shlex.quote(actual_node) + ' "$@"; fi\nexit 0\n')
        self.pinned_git()
        for command in ['pnpm']:
            self.executable(self.bin / command, 'exit 0\n')
        home = self.root / 'srv/dsh'
        for name in ['aurabot', 'dsh-fish', 'heybox']:
            (home / 'plugins' / name / '.git').mkdir(parents=True)
        for part in ['chat', 'core']:
            (home / 'plugins/aurabot/src' / part).mkdir(parents=True)
        target = home / 'plugins/heybox/lib/automation.js'
        target.parent.mkdir(parents=True)
        shutil.copyfile(REPO / 'plugins/heybox-refresh/fixtures/automation.js', target)
        target.chmod(0o640)
        config = home / 'heybox/config.json'
        config.parent.mkdir()
        config.write_text('{"enabled":true,"autoComment":false,"privateOverride":"fixture-only"}')
        preserved = config.read_bytes()
        first = self.run_script('02-plugins.sh')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        self.assertIn('"status":"patched"', first.stdout)
        patched = target.read_bytes()
        self.assertIn(b'a.offset = 0;', patched)
        self.assertEqual(target.stat().st_mode & 0o777, 0o640)
        second = self.run_script('02-plugins.sh')
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertIn('"status":"already-patched"', second.stdout)
        self.assertEqual(target.read_bytes(), patched)
        self.assertEqual(config.read_bytes(), preserved)
        target.write_bytes(patched + b'\n// administrator change\n')
        unknown = target.read_bytes()
        third = self.run_script('02-plugins.sh')
        self.assertNotEqual(third.returncode, 0)
        self.assertEqual(target.read_bytes(), unknown)
        self.assertEqual(config.read_bytes(), preserved)

    def test_installed_hub_keeps_source_metadata_and_drives_learning(self):
        self.pinned_git()
        for command in ['node', 'pnpm']:
            self.executable(self.bin / command, 'exit 0\n')
        home = self.root / 'srv/dsh'
        for name in ['aurabot', 'dsh-fish', 'heybox']:
            (home / 'plugins' / name / '.git').mkdir(parents=True)
        for part in ['chat', 'core']:
            (home / 'plugins/aurabot/src' / part).mkdir(parents=True)
        installed = home / 'plugins/aurabot/src/chat/hub.js'
        installed.write_bytes((REPO / 'dafeiyu-recovery/hub-learning.mjs').read_bytes())
        actual_node = shutil.which('node')
        for _ in range(2):
            result = self.run_script('02-plugins.sh')
            self.assertEqual(result.returncode, 0, result.stderr)
            check = subprocess.run([actual_node, '--test', str(REPO / 'dafeiyu-recovery/hub-sources.test.mjs')],
                                   cwd=REPO, env={**os.environ, 'HUB_SOURCE_FILE': str(installed)},
                                   capture_output=True, text=True)
            self.assertEqual(check.returncode, 0, check.stdout + check.stderr)

    def napcat_stubs(self):
        self.executable(self.bin / 'docker', 'echo "docker $*" >> "$FIXTURE_LOG"\n')
        self.executable(self.bin / 'sleep', 'exit 0\n')
        self.executable(self.bin / 'openssl', 'echo openssl >> "$FIXTURE_LOG"; echo fixture-token-only\n')

    def test_napcat_rerun_preserves_compose_pinned_image_ports_and_credentials(self):
        self.napcat_stubs()
        result = self.run_script('04-napcat.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        config = self.root / 'srv/dsh/napcat/docker-compose.yml'
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        config.write_text(config.read_text().replace(':latest', ':operator-pinned').replace('6099:6099', '6100:6099').replace('fixture-token-only', 'existing-fixture-token'))
        before = config.read_bytes()
        first_calls = self.log.read_text().splitlines()
        result = self.run_script('04-napcat.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(config.read_bytes(), before)
        calls = self.log.read_text().splitlines()[len(first_calls):]
        self.assertNotIn('openssl', calls)
        self.assertNotIn('docker compose pull', calls)
        self.assertIn('docker compose up -d --pull missing', calls)
        self.assertNotIn('existing-fixture-token', result.stdout)

    def test_napcat_existing_compose_yaml_is_not_shadowed(self):
        self.napcat_stubs()
        directory = self.root / 'srv/dsh/napcat'
        directory.mkdir(parents=True)
        config = directory / 'compose.yaml'
        config.write_text('services: {napcat: {image: operator-pinned}}')
        before = config.read_bytes()
        result = self.run_script('04-napcat.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(config.read_bytes(), before)
        self.assertFalse((directory / 'docker-compose.yml').exists())
        self.assertNotIn('openssl', self.log.read_text())

    def service_stubs(self):
        self.executable(self.bin / 'systemctl', '''echo "systemctl $*" >> "$FIXTURE_LOG"
if [ "${1:-}" = is-active ] && [ "${3:-}" = "${INACTIVE_SERVICE:-none}" ]; then exit 1; fi
''')
        self.executable(self.bin / 'sleep', 'exit 0\n')
        self.executable(self.bin / 'ss', '''echo "ss $*" >> "$FIXTURE_LOG"
if [ "${3:-}" != "sport = :${MISSING_PORT:-none}" ]; then echo 'LISTEN 0 128 127.0.0.1:fixture'; fi
''')

    def test_both_gateways_enabled_and_all_listeners_verified(self):
        self.service_stubs()
        result = self.run_script('03-services.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.log.read_text()
        for service in ['wb-proxy','wb-proxy-cn','dsh-web']:
            self.assertIn('restart ' + service, calls)
        for service in ['wb-proxy', 'wb-proxy-cn', 'dsh-web']:
            self.assertIn('is-active --quiet ' + service, calls)
        for port in ['8377', '8378', '63482']:
            self.assertIn('sport = :' + port, calls)

    def test_service_upgrade_backs_up_code_and_preserves_credentials(self):
        self.service_stubs()
        gateway = self.root / 'opt/llm-gateway'
        (gateway / 'auth').mkdir(parents=True)
        (gateway / 'wb-proxy.mjs').write_text('old locally installed gateway')
        (gateway / 'auth/auth.json').write_text('private-test-credential')
        refused = self.run_script('03-services.sh')
        self.assertNotEqual(refused.returncode, 0)
        plan = self.run_script('03-services.sh','--plan')
        import json
        result = self.run_script('03-services.sh','--upgrade',json.loads(plan.stdout)['fingerprint'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((gateway / 'wb-proxy.mjs').read_bytes(), (REPO / 'gateway/wb-proxy.mjs').read_bytes())
        backups = list((gateway / 'backups').glob('upgrade.*/wb-proxy.mjs'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), 'old locally installed gateway')
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(backups[0].parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual((gateway / 'auth/auth.json').read_text(), 'private-test-credential')
        self.assertIn('restart wb-proxy-cn', self.log.read_text())
        result = self.run_script('03-services.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((gateway / 'backups').glob('upgrade.*/wb-proxy.mjs'))), 1)

    def test_failed_reviewed_upgrade_restores_modified_unit_and_source(self):
        import json
        self.service_stubs()
        paths = [self.root / 'etc/systemd/system/wb-proxy-cn.service',
                 self.root / 'opt/llm-gateway/wb-proxy.mjs']
        for p in paths:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text('prior')
        plan = json.loads(self.run_script('03-services.sh','--plan').stdout)
        self.env['MISSING_PORT'] = '8378'
        result = self.run_script('03-services.sh','--upgrade',plan['fingerprint'])
        self.assertNotEqual(result.returncode,0)
        self.assertEqual([p.read_text() for p in paths],['prior','prior'])
        self.assertFalse((paths[0].parent/'dsh-web.service').exists())

    def test_missing_china_listener_is_a_failed_install(self):
        self.service_stubs()
        self.env['MISSING_PORT'] = '8378'
        result = self.run_script('03-services.sh')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Expected listener missing: 8378', result.stderr)

    def test_inactive_china_unit_is_a_failed_install(self):
        self.service_stubs()
        self.env['INACTIVE_SERVICE'] = 'wb-proxy-cn'
        result = self.run_script('03-services.sh')
        self.assertNotEqual(result.returncode, 0)


if __name__ == '__main__':
    unittest.main()
