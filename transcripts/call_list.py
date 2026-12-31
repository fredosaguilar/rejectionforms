"""What the call list shows, and remembering it for each person."""
from datetime import datetime, timedelta
from urllib.parse import parse_qsl, urlencode

import models

FIELDS = ("q", "status", "assigned_to", "date_from", "date_to", "per_page", "page")
USUAL = {"per_page": "50", "page": "1"}
# A search and a page number belong to the work in hand. Opened the next day on
# page 4 of an old search, the list would hide the new calls. Filters stay.
SHORT_LIVED = ("q", "page")
SAME_SITTING = timedelta(hours=12)
MESSAGES = ("deleted", "error", "rescanning", "reprocessing")


def chosen(params) -> dict:
    """The list settings in a query string or form, without the empty ones."""
    view = {name: str(params.get(name)).strip()[:200] for name in FIELDS
            if str(params.get(name) or "").strip()}
    return {name: value for name, value in view.items() if USUAL.get(name) != value}


def address(view: dict, extra: dict | None = None) -> str:
    # Always names an assignee, so the address says what it shows and Back
    # returns to that rather than to whatever was picked since.
    settings = {"assigned_to": "all", **view, **(extra or {})}
    return "/admin/transcripts?" + urlencode(settings)


def is_tidy(query: str, view: dict) -> bool:
    """One view, one address: that is how a page knows where it was scrolled to."""
    given = [pair for pair in parse_qsl(query, keep_blank_values=True) if pair[0] not in MESSAGES]
    return given == parse_qsl(address(view).partition("?")[2])


def recall(db, username, now=None) -> dict:
    row = db.query(models.CallListView).filter(models.CallListView.username == username).first()
    if row is None:
        return {}
    view = chosen(dict(parse_qsl(row.query)))
    if (now or datetime.utcnow()) - row.updated_at > SAME_SITTING:
        view = {name: value for name, value in view.items() if name not in SHORT_LIVED}
    return view


def remember(db, username, view: dict, now=None) -> None:
    now = now or datetime.utcnow()
    row = db.query(models.CallListView).filter(models.CallListView.username == username).first()
    query = urlencode(view)
    # The list refreshes itself every minute; that is not worth a write each time.
    if row is not None and row.query == query and now - row.updated_at < timedelta(hours=1):
        return
    db.merge(models.CallListView(username=username, query=query, updated_at=now))
    db.commit()


def forget(db, username) -> None:
    db.query(models.CallListView).filter(models.CallListView.username == username).delete()
    db.commit()
