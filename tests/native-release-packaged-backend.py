"""Packaged backend markers; fixtures do not establish runtime acceptance."""
import importlib.util
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("release_verifier", ROOT / "native-android/qa/verify-native-release-artifacts.py")
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


class PackagedBackendTest(unittest.TestCase):
    def test_apk_and_aab_backend_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            for bundle in (False, True):
                dex = "base/dex/classes.dex" if bundle else "classes.dex"
                prod = b"dex\n035\0" + verifier.PRODUCTION_ORIGIN
                cases = [
                    ([(dex, prod)], True),
                    ([(dex, b"dex\n035\0https://ddauuodnxnclabevwmgu.supabase.co")], False),
                    ([(dex, prod + b"DDAUUODNXNCLABEVWMGU")], False),
                    ([("assets/readme", prod)], False),
                    ([(dex, b"bad" + verifier.PRODUCTION_ORIGIN)], False),
                    ([(dex, prod), (dex.replace("classes", "classes10"), prod + verifier.TESTING_PROJECT)], False),
                    ([(dex, prod), (dex, prod)], False),
                ]
                for entries, expected in cases:
                    with self.subTest(bundle=bundle, entries=[n for n, _ in entries], expected=expected):
                        path = Path(tmp) / "candidate.zip"
                        with zipfile.ZipFile(path, "w") as archive:
                            for name, data in entries:
                                archive.writestr(name, data)
                        if expected:
                            self.assertTrue(verifier.verify_packaged_backend(path, bundle)["packaged_production_origin_verified"])
                        else:
                            with self.assertRaises(ValueError):
                                verifier.verify_packaged_backend(path, bundle)


if __name__ == "__main__":
    unittest.main()
