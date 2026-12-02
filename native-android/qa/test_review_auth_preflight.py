import io
import json
import unittest
from urllib.error import HTTPError, URLError

from review_auth_preflight import (
    TESTING_AUTH_ENDPOINT,
    check_testing_password_grant,
)


class _Response:
    status = 200

    def __init__(self, payload):
        self.payload = payload

    def read(self):
        return json.dumps(self.payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class ReviewAuthPreflightTests(unittest.TestCase):
    def test_valid_testing_password_grant_discards_token(self):
        observed = {}

        def opener(request, timeout):
            observed["url"] = request.full_url
            observed["body"] = json.loads(request.data.decode("utf-8"))
            observed["timeout"] = timeout
            return _Response({"access_token": "must-not-be-returned"})

        result = check_testing_password_grant(
            "sb_publishable_" + "x" * 24,
            "0812345678",
            "test-password",
            opener=opener,
        )
        self.assertEqual(result, "valid")
        self.assertEqual(observed["url"], TESTING_AUTH_ENDPOINT)
        self.assertEqual(
            observed["body"],
            {"phone": "0812345678", "password": "test-password"},
        )
        self.assertNotIn("must-not-be-returned", result)

    def test_invalid_credentials_are_sanitized(self):
        def opener(_request, timeout):
            raise HTTPError(
                TESTING_AUTH_ENDPOINT,
                400,
                "Bad Request",
                hdrs=None,
                fp=io.BytesIO(b'{"error_code":"invalid_credentials"}'),
            )

        self.assertEqual(
            check_testing_password_grant(
                "sb_publishable_" + "x" * 24,
                "0812345678",
                "wrong-password",
                opener=opener,
            ),
            "invalid_credentials",
        )

    def test_disabled_testing_phone_provider_is_reported_explicitly(self):
        def opener(_request, timeout):
            raise HTTPError(
                TESTING_AUTH_ENDPOINT,
                422,
                "Unprocessable Entity",
                hdrs=None,
                fp=io.BytesIO(b'{"code":"phone_provider_disabled"}'),
            )

        self.assertEqual(
            check_testing_password_grant(
                "sb_publishable_" + "x" * 24,
                "0812345678",
                "test-password",
                opener=opener,
            ),
            "phone_provider_disabled",
        )

    def test_server_error_is_not_misreported_as_bad_password(self):
        def opener(_request, timeout):
            raise HTTPError(
                TESTING_AUTH_ENDPOINT,
                503,
                "Unavailable",
                hdrs=None,
                fp=io.BytesIO(b'{}'),
            )

        self.assertEqual(
            check_testing_password_grant(
                "sb_publishable_" + "x" * 24,
                "0812345678",
                "test-password",
                opener=opener,
            ),
            "http_503",
        )

    def test_network_error_fails_closed(self):
        def opener(_request, timeout):
            raise URLError("private transport detail")

        self.assertEqual(
            check_testing_password_grant(
                "sb_publishable_" + "x" * 24,
                "0812345678",
                "test-password",
                opener=opener,
            ),
            "unavailable",
        )

    def test_missing_credentials_or_key_never_sends_request(self):
        def forbidden_opener(_request, timeout):
            self.fail("No network request should be made")

        self.assertEqual(
            check_testing_password_grant(
                "sb_publishable_" + "x" * 24,
                "",
                "test-password",
                opener=forbidden_opener,
            ),
            "missing_credentials",
        )
        self.assertEqual(
            check_testing_password_grant(
                "",
                "0812345678",
                "test-password",
                opener=forbidden_opener,
            ),
            "missing_testing_key",
        )


if __name__ == "__main__":
    unittest.main()
