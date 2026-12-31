import os
import unittest
from unittest.mock import patch

import auth
from starlette.requests import Request
from door import decide

HUB, FLOW = "h" * 40, "w" * 40


def ask(method, path, keys=False, session=False, **headers):
    auth.SECRET_KEY = "s" * 40
    if session:
        headers["cookie"] = "access_token=" + auth.create_access_token({"sub": "a@x.test"})
    env = {"CBI_HUB_KEY": HUB, "CBI_WORKFLOW_KEY": FLOW} if keys else {"CBI_HUB_KEY": "", "CBI_WORKFLOW_KEY": ""}
    env["PORTAL_BASE_URL"] = "https://hub.example.com"
    raw = [(k.replace("_", "-").encode(), v.encode()) for k, v in headers.items()]
    scope = {"type": "http", "method": method, "path": path, "query_string": b"", "headers": raw,
             "server": ("t", 443), "scheme": "https"}
    with patch.dict(os.environ, env):
        return decide(Request(scope))


CALL = "/user/transcripts/abc-1"
PRIVATE = [("GET", CALL), ("GET", "/api/transcripts/abc-1/audio"), ("POST", CALL + "/update"),
           ("PUT", "/api/transcripts/abc-1/transcription"), ("POST", "/api/transcripts/abc-1/follow-up"),
           ("POST", "/admin/transcripts/abc-1/assign"), ("GET", "/docs"), ("POST", "/admin/login"), ("GET", "/new-page")]
WORKFLOW = [("POST", "/api/transcripts"), ("POST", "/api/transcribe-recording"),
            ("GET", "/api/transcripts/check-recording/r1")]


class TestDoor(unittest.TestCase):
    def test_nothing_private_without_a_session(self):
        for keys in (False, True):
            for method, path in PRIVATE:
                with self.subTest(path=path, keys=keys): self.assertIn(ask(method, path, keys).status_code, (401, 403))

    def test_a_forged_session_is_no_session(self):
        self.assertEqual(ask("GET", CALL, cookie="access_token=x.y.z").status_code, 401)

    def test_session_works_before_the_keys_are_set(self):
        self.assertIsNone(ask("GET", CALL, session=True))

    def test_with_the_key_only_the_hub_gets_in(self):
        self.assertEqual(ask("GET", CALL, True, True).status_code, 403)
        self.assertEqual(ask("GET", CALL, True, True, x_cbi_hub_key="wrong").status_code, 403)
        self.assertIsNone(ask("GET", CALL, True, True, x_cbi_hub_key=HUB))
        self.assertIsNone(ask("GET", "/sso", True, x_cbi_hub_key=HUB))
        self.assertEqual(ask("GET", CALL, True, x_cbi_hub_key=HUB).status_code, 401)

    def test_workflow(self):
        for method, path in WORKFLOW:
            with self.subTest(path=path):
                self.assertIsNone(ask(method, path))
                self.assertEqual(ask(method, path, True).status_code, 401)
                self.assertEqual(ask(method, path, True, x_cbi_workflow_key=HUB).status_code, 401)
                self.assertIsNone(ask(method, path, True, x_cbi_workflow_key=FLOW))
        self.assertEqual(ask("GET", CALL, True, x_cbi_workflow_key=FLOW).status_code, 403)

    def test_a_person_is_sent_to_the_hub(self):
        for keys in (False, True):
            sent = ask("GET", CALL, keys, accept="text/html")
            self.assertEqual((sent.status_code, sent.headers["location"]), (303, "https://hub.example.com" + CALL))
            self.assertEqual(ask("GET", "/", keys, accept="text/html").headers["location"], "https://hub.example.com/transcripts")

    def test_no_going_round_in_circles(self):
        self.assertEqual(ask("GET", CALL, accept="text/html", x_cbi_via_hub="1").headers["location"], "/")
        self.assertEqual(ask("GET", CALL, True, accept="text/html", x_cbi_via_hub="1").status_code, 403)

    def test_health_and_logos_stay_open(self):
        for path in ("/healthz", "/static/email/cbi-logo.png"): self.assertIsNone(ask("GET", path, True))


if __name__ == "__main__": unittest.main()
