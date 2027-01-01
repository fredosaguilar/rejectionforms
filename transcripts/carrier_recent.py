"""The carrier calls each person placed lately, so a repeat takes one click."""
from datetime import datetime, timedelta

import models

SHOWN = 6
KEEP = timedelta(days=90)


def recall(db, username) -> list[dict]:
    rows = (db.query(models.CarrierRecent).filter(models.CarrierRecent.username == username)
            .order_by(models.CarrierRecent.called_at.desc()).limit(SHOWN).all())
    return [{"customerId": r.customer_id, "name": r.customer_name, "policyKey": r.policy_key,
             "carrier": r.carrier, "line": r.line, "department": r.department} for r in rows]


def remember(db, username, *, customer_id, customer_name, policy_key, carrier, line, department, now=None) -> None:
    now = now or datetime.utcnow()
    db.merge(models.CarrierRecent(username=username, customer_id=customer_id, policy_key=policy_key,
                                  department=department, customer_name=customer_name, carrier=carrier,
                                  line=line, called_at=now))
    db.query(models.CarrierRecent).filter(models.CarrierRecent.called_at < now - KEEP).delete()
    db.commit()
