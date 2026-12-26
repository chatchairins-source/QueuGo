import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('restore',Path(__file__).resolve().parents[1]/'ops/run-private-restore.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class PrivateRestore(unittest.TestCase):
 def test_only_fixed_stage_and_sqlstate(self):
  for stage in ('roles','schema','data','history-schema','history-data'):
   message=f'psql:restore-lab/{stage}.sql:12: ERROR:  42710\nCONTEXT: private password and document data'
   self.assertEqual(m.diagnostic(message),f'Isolated database restore failed: stage={stage} sqlstate=42710')
  for message in ('postgresql://private:secret@remote','psql:private-name.sql:1: ERROR:  42710','ERROR: private-data'):
   self.assertEqual(m.diagnostic(message),'Isolated database restore failed: stage=connection-or-client sqlstate=unavailable')
 def test_atomic_local_only(self):
  output=io.StringIO()
  with patch.object(subprocess,'run') as run,contextlib.redirect_stdout(output):
   self.assertEqual(m.main(['psql','--dbname','postgresql://remote']),1)
   self.assertEqual(m.main(['psql','--dbname','postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres']),1)
   run.assert_not_called()
 def test_process_output_never_forwarded(self):
  args=['psql','--dbname','postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres','--single-transaction','--variable','ON_ERROR_STOP=1']
  def fail(command,**kw):
   self.assertEqual(command[-2:],['--variable','VERBOSITY=sqlstate'])
   self.assertEqual(kw['stdout'],subprocess.DEVNULL)
   kw['stderr'].write(b'psql:restore-lab/schema.sql:42: ERROR:  42501\nprivate synthetic password')
   return subprocess.CompletedProcess(command,1)
  output=io.StringIO()
  with patch.object(subprocess,'run',side_effect=fail),contextlib.redirect_stdout(output):self.assertEqual(m.main(args),1)
  self.assertEqual(output.getvalue(),'::error::Isolated database restore failed: stage=schema sqlstate=42501\n')
  output=io.StringIO()
  with patch.object(subprocess,'run',return_value=subprocess.CompletedProcess(args,0)),contextlib.redirect_stdout(output):self.assertEqual(m.main(args),0)
  self.assertIn('transaction completed',output.getvalue())
 def test_verification_message_is_whitelisted(self):
  message='psql:ops/restore-verify.sql:90: ERROR:  Restore invalid photo completion RPC permissions\nCONTEXT: private row content'
  self.assertEqual(m.diagnostic(message),'Isolated restore verification failed: check=photo_completion_acl')
  self.assertEqual(m.diagnostic('psql:ops/restore-verify.sql:90: ERROR: private content'),
                   'Isolated database restore failed: stage=connection-or-client sqlstate=unavailable')
  args=['psql','--dbname','postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres',
        '--single-transaction','--variable','ON_ERROR_STOP=1','--file','ops/restore-verify.sql']
  def fail(command,**kw):
   self.assertEqual(command[-2:],['--variable','VERBOSITY=default'])
   kw['stderr'].write(message.encode())
   return subprocess.CompletedProcess(command,1)
  output=io.StringIO()
  with patch.object(subprocess,'run',side_effect=fail),contextlib.redirect_stdout(output):self.assertEqual(m.main(args),1)
  self.assertEqual(output.getvalue(),'::error::Isolated restore verification failed: check=photo_completion_acl\n')
if __name__=='__main__':unittest.main()
