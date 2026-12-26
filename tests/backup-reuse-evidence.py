import copy
import importlib.util
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('reuse', ROOT / 'ops/reuse-restore-evidence.py')
reuse = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reuse)


class EvidenceReuse(unittest.TestCase):
    def test_only_passed_restore_evidence(self):
        run = {'head_branch': 'main', 'path': reuse.WORKFLOW, 'event': 'workflow_dispatch',
               'status': 'completed', 'repository': {'id': 1, 'full_name': 'owner/repo'},
               'head_repository': {'id': 1}}
        job = {'steps': [{'name': name, 'conclusion': 'success'} for name in reuse.CHECKS]}
        job['steps'].append({'name': 'Retain and read back encrypted backup in existing private Storage',
                             'conclusion': 'failure'})
        reuse.validate(run, [job], 'owner/repo')
        for name in reuse.CHECKS:
            invalid = copy.deepcopy(job)
            next(s for s in invalid['steps'] if s['name'] == name)['conclusion'] = 'failure'
            with self.assertRaises(ValueError):
                reuse.validate(run, [invalid], 'owner/repo')
        with self.assertRaises(ValueError):
            reuse.validate({**run, 'head_branch': 'other'}, [job], 'owner/repo')
        with self.assertRaises(ValueError):
            reuse.validate(run, [], 'owner/repo')

    def test_restore_commands_unchanged_and_drift_detected(self):
        before = subprocess.check_output(['git','show','HEAD:' + reuse.WORKFLOW], cwd=ROOT, text=True)
        after = (ROOT / reuse.WORKFLOW).read_text()
        for step in ('Start clean local Supabase', 'Restore database', 'Restore and verify Storage objects'):
            self.assertEqual(reuse.run_body(before, step), reuse.run_body(after, step))
        changed = after.replace('supabase@3.8.0 start', 'supabase@9.9.9 start')
        self.assertNotEqual(reuse.run_body(before, 'Start clean local Supabase'),
                            reuse.run_body(changed, 'Start clean local Supabase'))


if __name__ == '__main__':
    unittest.main()
