import unittest
from datetime import datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import call_list
import models

NOW = datetime(2026, 1, 5, 9, 0)


class TestCallList(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        models.CallListView.__table__.create(engine)
        self.db = sessionmaker(bind=engine)()

    def test_starts_with_every_call(self):
        self.assertEqual(call_list.recall(self.db, "a@x.test"), {})
        self.assertEqual(call_list.address({}), "/admin/transcripts?assigned_to=all")

    def test_each_person_gets_their_own_view_back(self):
        view = {"status": "pending", "assigned_to": "101", "page": "3", "q": "O'Neil & Sons"}
        call_list.remember(self.db, "a@x.test", view, NOW)
        self.assertEqual(call_list.recall(self.db, "a@x.test", NOW + timedelta(hours=1)), view)
        self.assertEqual(call_list.recall(self.db, "b@x.test", NOW), {})
        self.assertIn("q=O%27Neil+%26+Sons", call_list.address(view))

    def test_next_day_keeps_the_filter_but_not_the_page_or_search(self):
        call_list.remember(self.db, "a", {"status": "pending", "date_from": "2026-01-01", "page": "3", "q": "smith"}, NOW)
        self.assertEqual(call_list.recall(self.db, "a", NOW + timedelta(days=1)), {"status": "pending", "date_from": "2026-01-01"})

    def test_changing_and_clearing(self):
        call_list.remember(self.db, "a", {"status": "pending"}, NOW)
        call_list.remember(self.db, "a", {"assigned_to": "all"}, NOW)
        self.assertEqual(call_list.recall(self.db, "a", NOW), {"assigned_to": "all"})
        call_list.forget(self.db, "a")
        self.assertEqual(call_list.recall(self.db, "a", NOW), {})

    def test_messages_are_not_saved(self):
        self.assertTrue(call_list.is_tidy("assigned_to=all&deleted=2", {}))
        self.assertEqual(call_list.chosen({"deleted": "2", "status": "", "page": " 2 "}), {"page": "2"})


class TestAddress(unittest.TestCase):
    def test_one_view_one_address(self):
        for view in ({}, {"page": "2", "status": "pending"}, {"assigned_to": "mine", "q": "O'Neil & Sons"}):
            self.assertTrue(call_list.is_tidy(call_list.address(view).split("?")[1], view))
        view = call_list.chosen({"assigned_to": "all", "q": "", "per_page": "50", "page": "1"})
        self.assertEqual(call_list.address(view), "/admin/transcripts?assigned_to=all")
        self.assertFalse(call_list.is_tidy("q=&assigned_to=all&per_page=50", view))


if __name__ == "__main__":
    unittest.main()
