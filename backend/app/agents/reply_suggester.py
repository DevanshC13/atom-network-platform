# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Grounded reply suggestions for one partner message in a console conversation.

Retrieval is scoped to the conversation's change and partner (app/rag/scope.py):
the shared knowledge base, this change's documents, and what was said with this
partner before. No other partner's conversation can reach the prompt.

The model must cite the numbered passages each suggestion rests on. Citations
are checked against what was actually retrieved: an unknown number is dropped,
and a suggestion left with no citation is discarded. When nothing is retrieved,
or nothing survives the check, the answer is "not found" so the person writes
the reply themselves.
"""
from __future__ import annotations

import asyncio
import logging
import re

import anthropic
import httpx
import openai
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.agents._prompt_safety import ANTI_INJECTION_CLAUSE, wrap_untrusted
from app.core.error_taxonomy import classify_exception
from app.core.llm import call_llm_structured
from app.core.prompts import load_prompt
from app.core.resilience import LlmBulkheadFullError, LlmCircuitOpenError
from app.models.document_chunk import DocumentChunk
from app.models.knowledge_document import DocumentStatus, KnowledgeDocument

logger = logging.getLogger(__name__)

# What a model call fails with when the model cannot answer: provider API errors,
# transport errors, the circuit breaker, and the SDK's TypeError for a missing key.
_MODEL_FAILURES = (anthropic.APIError, openai.APIError, httpx.HTTPError,
                   LlmCircuitOpenError, LlmBulkheadFullError, TypeError)


class SuggestionsUnavailable(Exception):
    """The model could not be asked; the message says so in words a person can act on."""

TOP_K = 8
# Cosine similarity, calibrated on nomic-embed-text: questions about what a passage answers
# scored 0.69 and above, unrelated questions 0.55 and below. Recalibrate with another embedder.
MIN_SIMILARITY = 0.6
MAX_SUGGESTIONS = 3
KIT_PASSAGES = 3        # kit paragraphs and earlier decisions that share the message's terms
TIMEOUT_S = 120         # a person is waiting on the button; past this, they write the reply themselves
EXCERPT_CHARS = 320
CONTEXT_LINES = 6

_SCHEMA = {
    "type": "object",
    "properties": {
        "not_found": {"type": "boolean"},
        "suggestions": {"type": "array", "maxItems": MAX_SUGGESTIONS, "items": {
            "type": "object",
            "properties": {"text": {"type": "string"},
                           "sources": {"type": "array", "items": {"type": "integer"}}},
            "required": ["text", "sources"]}},
    },
    "required": ["not_found", "suggestions"],
}


def _describe(db: Session, rows: list[dict], cr_id: str, partner_id: str) -> list[dict]:
    """Label, place and excerpt for each retrieved chunk, from its document and scope."""
    ids = [r["id"] for r in rows]
    meta = {c.id: (c, d) for c, d in db.execute(
        select(DocumentChunk, KnowledgeDocument)
        .outerjoin(KnowledgeDocument, KnowledgeDocument.id == DocumentChunk.document_id)
        .where(DocumentChunk.id.in_(ids)))}
    out = []
    for r in rows:
        chunk, doc = meta.get(r["id"], (None, None))
        text = r.get("content") or ""
        if chunk is not None and chunk.partner_id == partner_id:
            sent = (chunk.metadata_ or {}).get("sent_at", "")[:10]
            text = _body(text)
            # A sent answer is indexed with its question (conversation_indexer); the answer is the evidence.
            question, sep, answer = text.partition("\nAnswer: ")
            kind = "Earlier answer" if sep and question.startswith("Question: ") else "Earlier message"
            text = answer if kind == "Earlier answer" else text
            label, where = f"{kind}{' · ' + sent if sent else ''}", "This conversation"
        else:
            label = (doc.title if doc is not None and doc.title else r["source_file"].rsplit("/", 1)[-1])
            where = "This change" if chunk is not None and chunk.change_request_id == cr_id else "Knowledge base"
        text = " ".join(text.split())
        out.append({"id": r["source_file"], "label": label, "where": where,
                    "excerpt": text if len(text) <= EXCERPT_CHARS else text[:EXCERPT_CHARS].rstrip() + "…"})
    return out


def searched(db: Session, cr_id: str, partner_name: str) -> str:
    """What every search covers, so "not found" is a statement about these."""
    active = KnowledgeDocument.status == DocumentStatus.ACTIVE
    shared = db.scalar(select(func.count()).where(
        active, KnowledgeDocument.partner_id.is_(None), KnowledgeDocument.change_request_id.is_(None))) or 0
    change = db.scalar(select(func.count()).where(
        active, KnowledgeDocument.partner_id.is_(None), KnowledgeDocument.change_request_id == cr_id)) or 0
    return (f"the kit you sent, decisions already made, this change’s documents ({change}), the earlier conversation with {partner_name}, "
            f"and the shared knowledge base ({shared} document{'' if shared == 1 else 's'})")


def _terms(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9_]+", text.lower()) if len(w) >= 5}


def kit_passages(db: Session, cr_id: str, message: str) -> list[tuple[dict, str]]:
    """The current kit's paragraphs and the decisions already sent on this change that share at
    least two terms with the message. The kit is not in the retrieval index, so without these
    a suggestion could never rest on what the partner was actually sent."""
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import CounterProposal, CounterProposalStatus
    from app.models.product_kit import ProductKitDocument
    want = _terms(message)
    if not want:
        return []
    cr = db.get(ChangeRequest, cr_id)
    version = (cr.negotiation_version if cr is not None else None) or 1
    scored = []
    for doc in db.scalars(select(ProductKitDocument).where(
            ProductKitDocument.change_request_id == cr_id, ProductKitDocument.negotiation_version == version,
            ProductKitDocument.content.is_not(None))):
        label = doc.doc_type.value.replace("_", " ").capitalize()
        for para in re.split(r"\n\s*\n", doc.content or ""):
            hits = len(want & _terms(para))
            if hits >= 2 and len(para.strip()) >= 40:
                scored.append((hits, {"label": label, "where": f"Kit v{version}", "id": f"kit:{doc.id}"}, para.strip()))
    settled = (CounterProposalStatus.ACCEPTED, CounterProposalStatus.REJECTED, CounterProposalStatus.COUNTERED_BACK)
    for cp in db.scalars(select(CounterProposal).where(
            CounterProposal.change_request_id == cr_id, CounterProposal.status.in_(settled),
            CounterProposal.resolution_text.is_not(None))):
        text = f"Request: {cp.justification or ''}\nDecision ({cp.status.value}): {cp.resolution_text}"
        hits = len(want & _terms(text))
        if hits >= 2:
            scored.append((hits, {"label": "Earlier decision", "where": "This change", "id": f"cp:{cp.id}"}, text))
    scored.sort(key=lambda x: -x[0])
    out = []
    for _, src, text in scored[:KIT_PASSAGES]:
        flat = " ".join(text.split())
        out.append(({**src, "excerpt": flat if len(flat) <= EXCERPT_CHARS else flat[:EXCERPT_CHARS].rstrip() + "…"},
                    text))
    return out


def _validate(raw: dict | None, n_sources: int) -> list[dict]:
    if not isinstance(raw, dict) or raw.get("not_found"):
        return []
    out = []
    for s in raw.get("suggestions") or []:
        text = str((s or {}).get("text") or "").strip()
        cited = []
        for i in (s or {}).get("sources") or []:
            if isinstance(i, int) and 1 <= i <= n_sources and i not in cited:
                cited.append(i)
        if text and cited:
            out.append({"text": text, "cited": cited})
    return out[:MAX_SUGGESTIONS]


def _body(text: str) -> str:
    """A conversation chunk without its "[partner / change / date]" header line."""
    return text.split("\n", 1)[1] if text.startswith("[") and "\n" in text else text


def _plain(text: str) -> str:
    return " ".join(text.lower().split())


def _relevant(row: dict) -> bool:
    """Retrieval always returns the nearest passages, related or not, and a model shown only
    unrelated ones still writes a reply and cites them. So a passage must be close in meaning
    or share a rare term (a positive BM25 score: an error code, a field name)."""
    return (row.get("dense_score") or 0) >= MIN_SIMILARITY or (row.get("bm25_score") or 0) > 0


async def suggest(db: Session, *, cr_id: str, partner_id: str, partner_name: str, message: str,
                  message_log_id: str | None, context: list[dict], variant: int = 0) -> dict:
    """{notFound, searched, suggestions: [{text, sources: [{id, label, where, excerpt}]}]}."""
    from app.rag.retrieval import retrieve
    from app.rag.scope import RetrievalScope

    covered = searched(db, cr_id, partner_name)
    own = f"nm:{message_log_id}" if message_log_id else None
    # A partner who asks again leaves copies of the question in the index. They match best and
    # prove nothing, so they would crowd out the answers; the question's own chunk goes too.
    asked = _plain(message)
    rows = [r for r in retrieve(message, db, top_k=TOP_K * 2, scope=RetrievalScope(cr_id, partner_id))
            if r.get("source_file") != own and _plain(_body(r.get("content") or "")) != asked and _relevant(r)][:TOP_K]
    kit = kit_passages(db, cr_id, message)
    if not rows and not kit:
        return {"notFound": True, "searched": covered, "suggestions": []}
    sources = [s for s, _ in kit] + _describe(db, rows, cr_id, partner_id)
    texts = [t for _, t in kit] + [r.get("content") or "" for r in rows]

    passages = "\n\n".join(
        f"[{i}] {s['label']} ({s['where']})\n" + wrap_untrusted(t, f"PASSAGE_{i}", max_chars=2500)
        for i, (s, t) in enumerate(zip(sources, texts), start=1))
    recent = "\n".join(f"{'Partner' if c['from'] == 'bank' else 'Authority'}: {c['text']}"
                       for c in context[-CONTEXT_LINES:])
    user = (f"Recent conversation:\n{wrap_untrusted(recent or '(none)', 'CONVERSATION', max_chars=4000)}\n\n"
            f"Message to answer:\n{wrap_untrusted(message, 'PARTNER_MESSAGE', max_chars=4000)}\n\n"
            f"Passages:\n{passages}")
    if variant:
        user += f"\n\nThis is request {variant + 1} for this message: phrase the suggestions differently from before."
    # Repeated last: small models drop the system prompt's output format once the prompt is long.
    user += '\n\nAnswer with the JSON object only: {"not_found": ..., "suggestions": [{"text": ..., "sources": [...]}]}'
    try:
        raw = await asyncio.wait_for(call_llm_structured(
            load_prompt("agents/reply_suggester/system.md") + "\n\n" + ANTI_INJECTION_CLAUSE, user,
            schema=_SCHEMA, agent_name="reply_suggester", tool_name="record_suggestions", max_tokens=2000),
            TIMEOUT_S)
    except TimeoutError:
        raise SuggestionsUnavailable(f"No suggestions after {TIMEOUT_S} seconds — write this reply yourself, "
                                     "or try again later.") from None
    except _MODEL_FAILURES as e:
        logger.warning("reply_suggester: model call failed (%s): %s", classify_exception(e).value, type(e).__name__)
        raise SuggestionsUnavailable("Reply suggestions are unavailable right now: "
                                     "the language model could not be reached.") from e
    kept = _validate(raw, len(sources))
    if not kept:
        return {"notFound": True, "searched": covered, "suggestions": []}
    return {"notFound": False, "searched": covered, "suggestions": [
        {"id": f"s{variant}:{i}", "text": k["text"], "sources": [sources[j - 1] for j in k["cited"]]}
        for i, k in enumerate(kept)]}
