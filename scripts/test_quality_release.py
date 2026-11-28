"""Protect release verification from false passes; no network or deployment."""
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('verify', Path(__file__).with_name('verify-quality-release.py'))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class Verification(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / 'source.js'
        self.source.write_text('fixture')
        self.manifest = {'files': {'source.js': hashlib.sha256(b'fixture').hexdigest()}}
        self.commands = [('loopback', ['preflight']), ('suite', ['tests'])]
        self.calls = []

    def run_fake(self, statuses, mutate=False):
        def runner(command, **kwargs):
            self.calls.append(command)
            if mutate and command == ['tests']:
                self.source.write_text('changed')
            return subprocess.CompletedProcess(command, statuses[len(self.calls) - 1], stdout='synthetic log')
        return verify.run_checks(self.root, self.root, self.manifest, self.commands, runner)

    def test_local_pass_does_not_claim_production_verification(self):
        result = self.run_fake([0, 0])
        self.assertEqual(result['status'], 'local_suites_passed')
        self.assertFalse(result['productionVerified'])

    def test_blocked_environment_stops_before_tests(self):
        self.assertEqual(self.run_fake([1])['status'], 'environment_blocked')
        self.assertEqual(self.calls, [['preflight']])

    def test_failed_suite_never_passes(self):
        self.assertEqual(self.run_fake([0, 1])['status'], 'failed')

    def test_changed_or_missing_source_prevents_execution(self):
        self.source.write_text('tampered')
        self.assertEqual(self.run_fake([])['status'], 'source_mismatch')
        self.source.unlink()
        self.assertEqual(self.run_fake([])['status'], 'source_mismatch')
        self.assertEqual(self.calls, [])

    def test_concurrent_source_change_invalidates_pass(self):
        self.assertEqual(self.run_fake([0, 0], mutate=True)['status'], 'source_changed_during_checks')

    def test_empty_and_escaping_manifests_refused(self):
        for manifest in ({'files': {}}, {'files': {'../outside': 'hash'}}, {'files': {'/tmp/outside': 'hash'}}):
            self.assertTrue(verify.check_manifest(self.root, manifest))

    def test_unavailable_runner_is_recorded(self):
        def runner(*args, **kwargs):
            raise FileNotFoundError('fixture node missing')
        result = verify.run_checks(self.root, self.root, self.manifest, self.commands, runner)
        self.assertEqual(result['status'], 'environment_blocked')
        self.assertEqual(result['commands'][0]['exit'], -1)


if __name__ == '__main__':
    unittest.main()
