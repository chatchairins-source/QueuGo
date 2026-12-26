import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('attest', ROOT / 'ops/attest-private-storage-backup.py')
attest = importlib.util.module_from_spec(spec)
spec.loader.exec_module(attest)


def manifest_zip(data):
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w') as archive:
        archive.writestr('manifest.json', json.dumps(data))
    return output.getvalue()


class Response(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *args): self.close()


class PrivateBackupAttestation(unittest.TestCase):
    def fixture(self):
        parts = []
        for index, size in enumerate((5 * 1024 * 1024, 100)):
            member = f'encrypted-archive.part{index:05d}'
            parts.append({'member': member, 'name': member + '.zip', 'bytes': size,
                          'sha256': 'a' * 64, 'zip_sha256': 'b' * 64})
        return {'format': 'queuego-encrypted-backup-parts-v1',
                'archive': 'queuego-backup-20261226T150000Z.zip',
                'bytes': sum(p['bytes'] for p in parts), 'sha256': 'c' * 64, 'parts': parts}

    def objects(self, data, payload):
        return [{'name': 'manifest.zip', 'metadata': {'size': len(payload)}}] + [
            {'name': p['name'], 'metadata': {'size': p['bytes'] + 98 + 2 * len(p['member'])}}
            for p in data['parts']]

    def test_manifest_and_retained_inventory_negative_controls(self):
        data = self.fixture()
        payload = manifest_zip(data)
        self.assertEqual(attest.manifest_document(payload), data)
        objects = self.objects(data, payload)
        attest.validate_objects(data, objects, len(payload))
        for invalid in (objects[:-1], objects + [objects[-1]]):
            with self.assertRaises(ValueError): attest.validate_objects(data, invalid, len(payload))
        bad = copy.deepcopy(objects)
        bad[-1]['metadata']['size'] -= 1
        with self.assertRaises(ValueError): attest.validate_objects(data, bad, len(payload))
        for change in ('name', 'bytes', 'sha256'):
            bad = copy.deepcopy(data)
            bad['parts'][0][change] = {'name': '../private', 'bytes': 1, 'sha256': 'wrong'}[change]
            with self.assertRaises(ValueError): attest.manifest_document(manifest_zip(bad))

    def test_inventory_size_matches_actual_pinned_zip_writer(self):
        spec = importlib.util.spec_from_file_location('retention_writer', ROOT / 'ops/retain-private-backup.py')
        writer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(writer)
        for member, size in [('encrypted-archive.part00000', 128), ('encrypted-archive.part00045', 4096)]:
            self.assertEqual(len(writer.zipped(member, bytes(size))), size + 98 + 2 * len(member))

    def execute(self, *, public=False, changed=False, failed_restore=False):
        data = self.fixture()
        payload = manifest_zip(data)
        artifact = data['archive'][:-4]
        repo = {'id': 1, 'full_name': attest.REPO}
        base_run = {'repository': repo, 'head_repository': repo, 'head_branch': 'main',
                    'path': attest.reuse.WORKFLOW, 'event': 'workflow_dispatch', 'status': 'completed'}
        retained = {**base_run, 'id': 20, 'workflow_id': 1, 'created_at': '2026-12-26T02:00:00Z', 'head_sha': 'a' * 40, 'conclusion': 'success'}
        restored = {**base_run, 'id': 10, 'created_at': '2026-12-26T01:00:00Z', 'head_sha': 'b' * 40, 'conclusion': 'failure'}
        restore_steps = [{'name': name, 'conclusion': 'success'} for name in attest.reuse.CHECKS]
        restore_steps.append({'name': 'Retain and read back encrypted backup in existing private Storage', 'conclusion': 'failure'})
        if failed_restore: restore_steps[0]['conclusion'] = 'failure'
        retain_steps = [{'name': name, 'conclusion': 'success'} for name in (
            'Retain and read back encrypted backup in existing private Storage',
            'Verify encrypted artifact checksum before upload',
            'Reuse passed restore evidence only for unchanged restoration source')]
        answers = {'/actions/workflows/1/runs?branch=main&event=workflow_dispatch&per_page=100': {'workflow_runs': [retained, restored]},
                   '/actions/runs/20': retained, '/actions/runs/10': restored,
                   '/actions/runs/20/jobs?per_page=100': {'jobs': [{'id': 30, 'steps': retain_steps}]},
                   '/actions/runs/10/jobs?per_page=100': {'jobs': [{'id': 31, 'steps': restore_steps}]}}
        workflow = (ROOT / attest.reuse.WORKFLOW).read_bytes()
        commands = []
        def command(args, **kwargs):
            commands.append(args)
            if args[:2] == ['gh', 'api']:
                suffix = args[2].split(attest.REPO, 1)[1]
                if suffix.endswith('/logs'):
                    return b'Reusing passed database and Storage restore checks from run 10; unchanged restore source verified. New snapshot restore is not claimed.\n'
                return json.dumps(answers[suffix]).encode()
            self.assertEqual(args[:2], ['git', 'show'])
            ref, path = args[2].split(':', 1)
            if path == attest.reuse.WORKFLOW: return workflow
            if changed and ref == 'b' * 40 and path == 'ops/restore-verify.sql': return b'changed'
            return b'unchanged'
        def storage(request, **kwargs):
            self.assertTrue(request.full_url.startswith(attest.BASE + '/storage/v1/'))
            if '/bucket/' in request.full_url:
                result = {'id': attest.BUCKET, 'public': public}
            elif '/object/list/' in request.full_url:
                prefix = json.loads(request.data)['prefix']
                self.assertFalse(prefix.endswith('/'), 'raw Storage list prefixes must not append a separator')
                result = ([{'name': '20'}] if prefix == 'backups' else
                          [{'name': artifact}] if prefix == 'backups/20' else self.objects(data, payload))
            else:
                self.assertIn('/object/authenticated/', request.full_url)
                return Response(payload)
            return Response(json.dumps(result).encode())
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / 'env'
            env_path.write_text('')
            with patch.dict(os.environ, {'GITHUB_REPOSITORY': attest.REPO,
                'QG_SUPABASE_SERVICE_ROLE_KEY': 'isolated-fixture-only', 'RUNNER_TEMP': tmp,
                'GITHUB_ENV': str(env_path)}), patch('sys.argv', ['attest']), \
                patch.object(subprocess, 'check_output', side_effect=command), \
                patch.object(subprocess, 'run') as git_fetch, \
                patch.object(attest.urllib.request, 'urlopen', side_effect=storage), \
                contextlib.redirect_stdout(io.StringIO()):
                if public or changed or failed_restore:
                    with self.assertRaises(ValueError): attest.main()
                    self.assertEqual(env_path.read_text(), '')
                else:
                    attest.main()
                    receipt = json.loads((Path(tmp) / 'private-storage-backup-receipt.json').read_text())
                    self.assertEqual(receipt['restore_run_id'], 10)
                    self.assertEqual(receipt['retention_run_id'], 20)
                    self.assertFalse(receipt['snapshot_restored'])
                    self.assertIn('QG_CERTIFIED_BACKUP_RESTORE_RUN_ID=10', env_path.read_text())
                    self.assertTrue(all(call.args[0][:2] == ['git', 'fetch'] for call in git_fetch.call_args_list))
            self.assertTrue(all(args[0] in ('git', 'gh') for args in commands))

    def test_source_bound_retention_without_repeating_restore(self): self.execute()
    def test_public_bucket_rejected(self): self.execute(public=True)
    def test_changed_restore_source_rejected(self): self.execute(changed=True)
    def test_failed_prior_restore_rejected(self): self.execute(failed_restore=True)


if __name__ == '__main__': unittest.main()
