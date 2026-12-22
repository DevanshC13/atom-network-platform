# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""The conversation log: every new negotiation message gets its place in the
thread (`seq`), its direction and author, and its links to the question it
answers and the AI draft it was sent from, whichever code path wrote it; and
there is exactly one thread per (change, partner, kind)."""
from __future__ import annotations

import pytest
from sqlalchemy.exc import IntegrityError

from app.models.phase_c import NegotiationMessage, NegotiationRole, NegotiationThread

CID, PID = "cr-1", "p-1"


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[NegotiationThread.__table__, NegotiationMessage.__table__])
    s = sessionmaker(bind=engine)()
    yield s
    s.close()


def _thread(db, kind="general"):
    from app.services.negotiation_service import get_or_create_thread
    return get_or_create_thread(db, CID, PID, kind)


def _msg(db, thread, role, text, **kw):
    m = NegotiationMessage(thread_id=thread.id, role=role, content=text, **kw)
    db.add(m)
    return m


def test_seq_counts_up_within_a_thread_across_and_within_flushes(db):
    general, cert = _thread(db), _thread(db, "cert")
    first = _msg(db, general, NegotiationRole.PARTNER, "q1")
    db.commit()
    second = _msg(db, general, NegotiationRole.PARTNER, "q2")
    third = _msg(db, general, NegotiationRole.PARTNER, "q3")   # same flush as `second`
    other = _msg(db, cert, NegotiationRole.PARTNER, "c1")
    db.commit()

    assert [first.seq, second.seq, third.seq] == [1, 2, 3]
    assert other.seq == 1, "each thread numbers its own messages"


def test_direction_and_author_follow_role_and_approver(db):
    t = _thread(db)
    q = _msg(db, t, NegotiationRole.PARTNER, "q")
    d = _msg(db, t, NegotiationRole.AI_DRAFT, "draft")
    r = _msg(db, t, NegotiationRole.PO_APPROVED, "answer", approved_by="u-1")
    db.commit()

    assert (q.direction, d.direction, r.direction) == ("inbound", "internal", "outbound")
    assert r.author_user_id == "u-1" and q.author_user_id is None


def test_a_reply_points_at_its_question_and_its_draft(db):
    t = _thread(db)
    q1 = _msg(db, t, NegotiationRole.PARTNER, "first", correlation_id="c-1")
    q2 = _msg(db, t, NegotiationRole.PARTNER, "second", correlation_id="c-2")
    db.commit()
    d1 = _msg(db, t, NegotiationRole.AI_DRAFT, "draft for first", correlation_id="c-1")
    db.commit()
    a1 = _msg(db, t, NegotiationRole.PO_APPROVED, "answer to first", correlation_id="c-1")
    a2 = _msg(db, t, NegotiationRole.PO_APPROVED, "answer to second", correlation_id="c-2")
    db.commit()

    assert d1.reply_to_id == q1.id
    assert (a1.reply_to_id, a1.draft_of_id) == (q1.id, d1.id)
    assert (a2.reply_to_id, a2.draft_of_id) == (q2.id, None), "no draft was written for the second"


def test_a_counter_decision_points_at_the_counter(db):
    t = _thread(db)
    proposal = _msg(db, t, NegotiationRole.PARTNER, "please move the date",
                    counter_proposal_id="cp-1", event_kind="proposal")
    decision = _msg(db, t, NegotiationRole.PO_APPROVED, "accepted",
                    counter_proposal_id="cp-1", event_kind="resolution")
    db.commit()
    assert decision.reply_to_id == proposal.id


def test_one_thread_per_change_partner_and_kind(db):
    first = _thread(db)
    db.commit()
    assert _thread(db).id == first.id
    assert _thread(db, "blocker").id != first.id
    with pytest.raises(IntegrityError):
        db.add(NegotiationThread(id="dup", change_request_id=CID, partner_id=PID, kind="general"))
        db.commit()


def test_losing_a_creation_race_returns_the_winners_thread(db, monkeypatch):
    """Both writers miss on the lookup; the second insert must fall back to the first's row."""
    from app.services import negotiation_service

    winner = NegotiationThread(id="winner", change_request_id=CID, partner_id=PID, kind="general")
    db.add(winner)
    db.commit()

    real_scalars = db.scalars
    calls = {"n": 0}

    def stale_first_lookup(stmt, *a, **kw):
        calls["n"] += 1
        result = real_scalars(stmt, *a, **kw)
        if calls["n"] == 1:   # the lookup that raced: it saw no thread yet
            class _Missed:
                def first(self):
                    return None
            return _Missed()
        return result
    monkeypatch.setattr(db, "scalars", stale_first_lookup)

    assert negotiation_service.get_or_create_thread(db, CID, PID, "general").id == "winner"
    db.commit()
    assert db.query(NegotiationThread).count() == 1
