import unittest

from prepare_merchant_reader_rehearsal import create_rehearsal

# Synthetic text only; never an actual Production definition.
READER = b"CREATE FUNCTION public.get_my_shop_orders() RETURNS jsonb AS 'SELECT NULL::jsonb' LANGUAGE sql;"
PATCH = b"BEGIN;\nSELECT 'reviewed patch fixture';\nCOMMIT;\n"
DEADLINE = b"BEGIN;\nSELECT 'deadline fixture';\nCOMMIT;\n"


class PrivateRehearsalTests(unittest.TestCase):
    def test_existing_deadline_mode_does_not_reinstall(self):
        bundle = create_rehearsal(READER, None, PATCH)
        self.assertTrue(bundle.startswith(b'BEGIN;'))
        self.assertTrue(bundle.endswith(b'ROLLBACK;\n'))
        self.assertNotIn(b'COMMIT;', bundle)
        self.assertIn(b'Existing reviewed Pilot deadline columns required', bundle)
        self.assertIn(b'Pilot enrollment', bundle)
        self.assertIn(b'Restored Merchant reader contract or ACL incorrect', bundle)
        self.assertIn(b'REVOKE ALL ON FUNCTION', bundle)
        self.assertLess(bundle.index(b'Existing reviewed Pilot deadline columns required'), bundle.index(READER))
        self.assertLess(bundle.index(READER), bundle.index(b'reviewed patch fixture'))

    def test_legacy_disposable_restore_still_installs_reviewed_deadline(self):
        bundle = create_rehearsal(READER, DEADLINE, PATCH)
        self.assertIn(b'deadline fixture', bundle)
        self.assertNotIn(b'Existing reviewed Pilot deadline columns required', bundle)
        self.assertNotIn(b'COMMIT;', bundle)
        self.assertTrue(bundle.endswith(b'ROLLBACK;\n'))

    def test_existing_reader_guard_still_precedes_definition(self):
        for deadline in (None, DEADLINE):
            bundle = create_rehearsal(READER, deadline, PATCH)
            self.assertLess(bundle.index(b'Restore rehearsal requires a database without the Merchant reader'), bundle.index(READER))


if __name__ == '__main__':
    unittest.main()
