import hashlib
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch

from stage_merchant_order_reader import read_definition, stage_definition


BODY = b"CREATE FUNCTION public.get_my_shop_orders() RETURNS jsonb AS 'SELECT NULL::jsonb' LANGUAGE sql;\n"
SHA = hashlib.sha256(BODY).hexdigest()


class ReaderStagingTest(unittest.TestCase):
    def test_catalog_connection_is_local_and_read_only(self):
        with patch('stage_merchant_order_reader.subprocess.run',
                   return_value=CompletedProcess([],0,BODY.hex().encode()+b'\n',b'')) as run:
            self.assertEqual(read_definition(54322,'postgres','postgres'), BODY)
            args,kwargs=run.call_args
            self.assertEqual(args[0][args[0].index('-h')+1],'127.0.0.1')
            self.assertIn('default_transaction_read_only=on',kwargs['env']['PGOPTIONS'])
            self.assertNotIn('PGHOSTADDR',kwargs['env'])
            self.assertNotIn('PGSERVICE',kwargs['env'])

    def test_no_definition_or_unexpected_catalog_output_fails(self):
        for output in (b'', b'ab\ncd\n', b'not-hex\n'):
            with self.subTest(output=output), patch('stage_merchant_order_reader.subprocess.run',
                          return_value=CompletedProcess([],0,output,b'')):
                with self.assertRaisesRegex(ValueError,'exactly one'):
                    read_definition(54322,'postgres','postgres')
        with self.assertRaisesRegex(ValueError,'local database'):
            read_definition(54322,'postgresql://example.invalid/db','postgres')

    def test_stages_exact_bytes_with_private_permissions_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as name:
            private=Path(name)
            self.assertEqual(stage_definition(BODY,private,SHA),SHA)
            staged=private/'get_my_shop_orders.sql'
            self.assertEqual(staged.read_bytes(),BODY)
            self.assertEqual(staged.stat().st_mode & 0o777,0o600)
            with self.assertRaises(FileExistsError):
                stage_definition(BODY,private,SHA)

    def test_digest_mismatch_or_repo_output_leaves_no_file(self):
        with tempfile.TemporaryDirectory() as name:
            private=Path(name)
            with self.assertRaisesRegex(ValueError,'SHA-256'):
                stage_definition(BODY+b'changed',private,SHA)
            with self.assertRaisesRegex(ValueError,'outside the repository'):
                stage_definition(BODY,private,SHA,repository=private)
            self.assertEqual(list(private.iterdir()),[])


if __name__ == '__main__':
    unittest.main()
