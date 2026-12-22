# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Which chunks a retrieval may see.

A chunk carries the change and partner of its document (both NULL for shared
knowledge). A `RetrievalScope` names the change and partner a retrieval runs
for; only the server builds one, from the change and partner of the
authenticated route — never from a request body, or a caller could read
another partner's data by naming it.

- No scope: every chunk except partner-scoped ones. Partner data is only ever
  returned to a retrieval that names that partner.
- A scope: chunks of its change and partner, plus shared ones unless
  `include_global=False`. A field left None matches only chunks with no value
  there, so a scope that names a partner but no change sees none of that
  partner's change-specific chunks.
"""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session

_FIELDS = ("change_request_id", "partner_id")


@dataclass(frozen=True)
class RetrievalScope:
    change_request_id: str | None = None
    partner_id: str | None = None
    include_global: bool = True


def scope_sql(scope: RetrievalScope | None, params: dict) -> str:
    """An `AND ...` predicate over `document_chunks` columns. Adds its bind params to `params`."""
    if scope is None:
        return "AND partner_id IS NULL"
    parts = []
    for field in _FIELDS:
        value = getattr(scope, field)
        if value is None:
            parts.append(f"{field} IS NULL")
            continue
        params[f"scope_{field}"] = value
        match = f"{field} = :scope_{field}"
        parts.append(f"({field} IS NULL OR {match})" if scope.include_global else match)
    return "AND " + " AND ".join(parts)


def allowed_ids(db: Session, ids: list[str], scope: RetrievalScope | None) -> set[str]:
    """The subset of `ids` the scope may see."""
    if not ids:
        return set()
    params: dict = {"ids": list(ids)}
    sql = text(f"SELECT id FROM document_chunks WHERE id IN :ids {scope_sql(scope, params)}")
    return {row[0] for row in db.execute(sql.bindparams(bindparam("ids", expanding=True)), params)}
