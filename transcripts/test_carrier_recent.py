import unittest
from datetime import datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import carrier_recent
import models

NOW = datetime(2027, 1, 5, 9, 0)


class TestRecent(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        models.CarrierRecent.__table__.create(engine)
        self.db = sessionmaker(bind=engine)()

    def call(self, who="a@x.test", customer="42", department="billing", now=NOW):
        carrier_recent.remember(self.db, who, customer_id=customer, customer_name="Client " + customer,
                                policy_key="policy:1", carrier="Progressive", line="Auto",
                                department=department, now=now)

    def test_newest_first_and_only_your_own(self):
        self.call(customer="1")
        self.call(customer="2", now=NOW + timedelta(hours=1))
        self.call(who="b@x.test", customer="3")
        self.assertEqual([r["name"] for r in carrier_recent.recall(self.db, "a@x.test")], ["Client 2", "Client 1"])

    def test_a_repeat_moves_up_instead_of_showing_twice(self):
        self.call(customer="1")
        self.call(customer="2", now=NOW + timedelta(hours=1))
        self.call(customer="1", now=NOW + timedelta(hours=2))
        self.assertEqual([r["customerId"] for r in carrier_recent.recall(self.db, "a@x.test")], ["1", "2"])

    def test_short_list_and_old_ones_go(self):
        self.call(customer="99", now=NOW - timedelta(days=91))
        for n in range(8):
            self.call(customer=str(n), now=NOW + timedelta(minutes=n))
        self.assertEqual(len(carrier_recent.recall(self.db, "a@x.test")), carrier_recent.SHOWN)
        self.assertEqual(self.db.query(models.CarrierRecent).filter_by(customer_id="99").count(), 0)


if __name__ == "__main__":
    unittest.main()
