import unittest
from types import SimpleNamespace
from unittest.mock import patch

import carrier_connect_portal as portal
import zoom_agency_utils as zoom

LINES = {"progressive": {"phone": "+18005550100", "notes": None}}


def policy(pid, carrier="Progressive", number="00123456", **more):
    return {"policy_id": pid, "carrier": carrier, "number": number, "active": True, "status": "Active", "type": "Auto",
            "effective": "2020-01-01", "expires": "2099-01-01", "premium": 900, **more}


class TestSearch(unittest.TestCase):
    def search(self, found, scope="all"):
        with patch.object(portal, "_live_config", return_value=("k", "+1", "a")):
            return portal.dispatch(portal.CarrierRequest(action="search", query="smith"), search=lambda q: found,
                                   policies=lambda c: self.fail("looked up again"), scope=scope, approved={"9": "Smith Pilot"}, lines=LINES)

    def test_shows_who_they_are_and_what_can_be_called(self):
        one, = self.search([{"id": "42", "name": "Smith Farms", "contact": "Pat Smith", "phone": "5095550100", "email": "p@x.test", "tags": ["secret"],
                             "policies": [policy(1), policy(2, "Safeco"), policy(3, status="Cancelled", active=False), policy(4, expires="2021-01-01"), policy(5, "")]}])["customers"]
        self.assertEqual((one["contact"], one["phone"], one["email"]), ("Pat Smith", "5095550100", "p@x.test"))
        self.assertEqual([(p["key"], p["callable"]) for p in one["policies"]], [("policy:1", True), ("policy:2", False)])
        self.assertEqual(one["other"], ["Auto · Progressive · Cancelled", "Auto · Progressive · Outside its dates", "Auto · No carrier on file"])
        self.assertEqual(one["policies"][0]["number"], "00123456")
        for private in ("secret", "900"): self.assertNotIn(private, str(one))

    def test_policies_not_read_yet_are_left_for_later(self):
        self.assertNotIn("policies", self.search([{"id": "42", "name": "Smith"}])["customers"][0])

    def test_says_when_there_are_more(self):
        found = [{"id": str(i), "name": f"Smith {i}"} for i in range(1, 22)]
        self.assertEqual((len(self.search(found)["customers"]), self.search(found)["more"], self.search(found[:20])["more"]), (20, True, False))

    def test_pilot_stays_within_its_customers(self):
        self.assertEqual(self.search([{"id": "42", "name": "Smith"}], "pilot")["customers"], [{"id": "9", "name": "Smith Pilot"}])


class TestCarrierNames(unittest.TestCase):
    def line(self, carrier, *names):
        found = portal.find_line(carrier, {portal.carrier_key(n): {"name": n} for n in names})
        return found and found["name"]

    def test_same_carrier_written_differently(self):
        for listed in ("Progressive", "PROGRESSIVE ", "Progressive Insurance", "Progressive Insurance Co.", "The Progressive Group"):
            self.assertEqual(self.line("Progressive", listed, "Safeco"), listed)
        self.assertEqual(self.line("Progressive Insurance Company", "Progressive"), "Progressive")

    def test_never_guesses_another_carrier(self):
        self.assertIsNone(self.line("Progressive", "Progressive Commercial", "Safeco"))
        self.assertIsNone(self.line("Progressive Commercial", "Progressive"))
        self.assertIsNone(self.line("Farmers", "Farmers Mutual"))
        self.assertIsNone(self.line("Insurance Company", "The Insurance Group"))
        self.assertIsNone(self.line("Acme", "Acme Insurance", "Acme Company"))
        self.assertEqual(self.line("Acme", "Acme Insurance", "Acme"), "Acme")


class TestLimits(unittest.TestCase):
    def test_typing_does_not_use_up_the_other_requests(self):
        request = SimpleNamespace(headers={"x-cbi-carrier-request": "1"})
        with patch.dict(portal._recent, clear=True):
            for _ in range(portal.SEARCH_LIMIT): portal._check_request(request, "search:a", portal.SEARCH_LIMIT)
            with self.assertRaises(portal.HTTPException): portal._check_request(request, "search:a", portal.SEARCH_LIMIT)
            for _ in range(portal.LIMIT): portal._check_request(request, "a")
            with self.assertRaises(portal.HTTPException): portal._check_request(request, "a")


class TestAgencyZoom(unittest.TestCase):
    def run_search(self, customers, by_policy=()):
        def attach(records, jwt_token=None):
            for r in records: r["policies"] = [policy(1)]
        with patch.object(zoom, "zomm_agency_login", return_value="t"), patch.object(zoom, "search_agency_zoom_customers", return_value=customers), \
             patch.object(zoom, "find_agency_zoom_customers_by_policy_number", return_value=list(by_policy)), patch.object(zoom, "attach_agency_zoom_policies", side_effect=attach):
            return zoom.search_agency_zoom_customers_with_policies("q")

    def test_the_cached_directory_is_left_alone(self):
        cached = [{"id": "2", "name": "Zed"}, {"id": "1", "name": "Abe"}]
        found = self.run_search(cached)
        self.assertEqual([c["name"] for c in found], ["Abe", "Zed"]); self.assertIn("policies", found[0])
        self.assertNotIn("policies", cached[0])

    def test_falls_back_to_the_policy_number(self):
        self.assertEqual(self.run_search([], [{"id": "3", "name": "Cy"}]), [{"id": "3", "name": "Cy"}])


if __name__ == "__main__": unittest.main()
