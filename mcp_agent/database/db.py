"""Isolated SQLite database for the NAROKA MIND MCP Research Assistant.

Never connects to or modifies the main application PostgreSQL database.
All queries use strict SQL parameterization.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_PATH = PACKAGE_ROOT / "data" / "sample_research_data.json"
DEFAULT_DB_PATH = Path(__file__).resolve().parent / "research.db"


def resolve_db_path(db_path: str | Path | None = None) -> Path:
    """Resolve the active SQLite database path with env override support."""
    if db_path is not None:
        return Path(db_path).expanduser().resolve()
    env_path = os.getenv("MCP_RESEARCH_DB_PATH", "").strip()
    if env_path:
        return Path(env_path).expanduser().resolve()
    return DEFAULT_DB_PATH


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _parse_json_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(item) for item in parsed]
    except json.JSONDecodeError:
        pass
    return []


def _tokenize(text: str) -> list[str]:
    cleaned = "".join(ch.lower() if ch.isalnum() else " " for ch in (text or ""))
    return [tok for tok in cleaned.split() if len(tok) >= 2]


class ResearchDatabase:
    """Thread-safe, parameterized SQLite repository for synthetic MCP research data."""

    def __init__(
        self,
        db_path: str | Path | None = None,
        seed_path: str | Path | None = None,
    ) -> None:
        self.db_path = resolve_db_path(db_path)
        self.seed_path = Path(seed_path).resolve() if seed_path else DEFAULT_DATA_PATH
        self._lock = threading.RLock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        return conn

    def initialize(self) -> None:
        """Create tables if needed and seed once from sample_research_data.json."""
        with self._lock:
            with self._connect() as conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS papers (
                        paper_id TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        abstract TEXT NOT NULL,
                        domain TEXT NOT NULL,
                        keywords_json TEXT NOT NULL DEFAULT '[]',
                        methodology TEXT NOT NULL,
                        publication_year INTEGER NOT NULL,
                        findings TEXT NOT NULL,
                        limitations TEXT NOT NULL,
                        research_gaps_json TEXT NOT NULL DEFAULT '[]',
                        notes TEXT NOT NULL DEFAULT '',
                        saved INTEGER NOT NULL DEFAULT 1,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS paper_chunks (
                        chunk_id INTEGER PRIMARY KEY AUTOINCREMENT,
                        paper_id TEXT NOT NULL,
                        page_number INTEGER NOT NULL,
                        section TEXT NOT NULL,
                        text TEXT NOT NULL,
                        FOREIGN KEY (paper_id) REFERENCES papers(paper_id) ON DELETE CASCADE
                    );

                    CREATE INDEX IF NOT EXISTS idx_chunks_paper_id
                        ON paper_chunks(paper_id);

                    CREATE TABLE IF NOT EXISTS approval_logs (
                        log_id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tool_name TEXT NOT NULL,
                        paper_id TEXT NOT NULL,
                        decision TEXT NOT NULL,
                        reason TEXT NOT NULL DEFAULT '',
                        actor TEXT NOT NULL DEFAULT 'user',
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );
                    """
                )

                # Seed strictly once so user deletions/updates persist across restarts.
                seeded_row = conn.execute(
                    "SELECT value FROM meta WHERE key = 'seeded_from_sample'"
                ).fetchone()
                if seeded_row is None:
                    count_row = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()
                    if count_row and int(count_row["cnt"]) == 0 and self.seed_path.exists():
                        self._seed_from_file(conn, self.seed_path)
                    conn.execute(
                        "INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded_from_sample', ?)",
                        (_utc_now_iso(),),
                    )
                conn.commit()

    def _seed_from_file(self, conn: sqlite3.Connection, path: Path) -> None:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("sample_research_data.json must contain a JSON array of papers.")

        now = _utc_now_iso()
        for entry in raw:
            paper_id = str(entry["paper_id"]).strip()
            conn.execute(
                """
                INSERT OR IGNORE INTO papers (
                    paper_id, title, abstract, domain, keywords_json,
                    methodology, publication_year, findings, limitations,
                    research_gaps_json, notes, saved, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    paper_id,
                    str(entry["title"]),
                    str(entry["abstract"]),
                    str(entry["domain"]),
                    json.dumps(entry.get("keywords", []), ensure_ascii=False),
                    str(entry["methodology"]),
                    int(entry["publication_year"]),
                    str(entry["findings"]),
                    str(entry["limitations"]),
                    json.dumps(entry.get("research_gaps", []), ensure_ascii=False),
                    str(entry.get("notes", "")),
                    1 if entry.get("saved", True) else 0,
                    now,
                    now,
                ),
            )
            for chunk in entry.get("chunks", []):
                conn.execute(
                    """
                    INSERT INTO paper_chunks (paper_id, page_number, section, text)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        paper_id,
                        int(chunk["page_number"]),
                        str(chunk["section"]),
                        str(chunk["text"]),
                    ),
                )

    @staticmethod
    def _row_to_paper(row: sqlite3.Row, include_chunks: bool = False, chunks: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        record: dict[str, Any] = {
            "paper_id": row["paper_id"],
            "title": row["title"],
            "abstract": row["abstract"],
            "domain": row["domain"],
            "keywords": _parse_json_list(row["keywords_json"]),
            "methodology": row["methodology"],
            "publication_year": int(row["publication_year"]),
            "findings": row["findings"],
            "limitations": row["limitations"],
            "research_gaps": _parse_json_list(row["research_gaps_json"]),
            "notes": row["notes"],
            "saved": bool(row["saved"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        if include_chunks:
            record["chunks"] = chunks or []
        return record

    def _get_chunks_for_paper(self, conn: sqlite3.Connection, paper_id: str) -> list[dict[str, Any]]:
        rows = conn.execute(
            """
            SELECT chunk_id, paper_id, page_number, section, text
            FROM paper_chunks
            WHERE paper_id = ?
            ORDER BY page_number ASC, chunk_id ASC
            """,
            (paper_id,),
        ).fetchall()
        return [
            {
                "chunk_id": int(r["chunk_id"]),
                "paper_id": r["paper_id"],
                "page_number": int(r["page_number"]),
                "section": r["section"],
                "text": r["text"],
            }
            for r in rows
        ]

    def get_paper(self, paper_id: str, include_chunks: bool = True) -> dict[str, Any] | None:
        normalized_id = paper_id.strip().upper()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM papers WHERE UPPER(paper_id) = ?",
                (normalized_id,),
            ).fetchone()
            if row is None:
                return None
            chunks = self._get_chunks_for_paper(conn, row["paper_id"]) if include_chunks else None
            return self._row_to_paper(row, include_chunks=include_chunks, chunks=chunks)

    def list_papers(
        self,
        *,
        domain: str | None = None,
        saved_only: bool = False,
        year_from: int | None = None,
        year_to: int | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if domain:
            clauses.append("LOWER(domain) LIKE ?")
            params.append(f"%{domain.strip().lower()}%")
        if saved_only:
            clauses.append("saved = 1")
        if year_from is not None:
            clauses.append("publication_year >= ?")
            params.append(int(year_from))
        if year_to is not None:
            clauses.append("publication_year <= ?")
            params.append(int(year_to))

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM papers {where_sql} ORDER BY publication_year DESC, paper_id ASC"
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._row_to_paper(r) for r in rows]

    def search_papers(
        self,
        query: str,
        *,
        domain: str | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        tokens = _tokenize(query)
        candidates = self.list_papers(domain=domain, year_from=year_from, year_to=year_to)
        if not tokens:
            return candidates[:limit]

        q_lower = query.strip().lower()
        scored: list[tuple[int, dict[str, Any]]] = []
        for paper in candidates:
            title = paper["title"].lower()
            abstract = paper["abstract"].lower()
            keywords = " ".join(paper["keywords"]).lower()
            domain_l = paper["domain"].lower()
            findings = paper["findings"].lower()
            methodology = paper["methodology"].lower()
            gaps = " ".join(paper["research_gaps"]).lower()

            score = 0
            if q_lower and q_lower in title:
                score += 10
            if q_lower and (q_lower in abstract or q_lower in keywords):
                score += 6
            for tok in tokens:
                if tok in title:
                    score += 4
                if tok in keywords:
                    score += 3
                if tok in domain_l:
                    score += 2
                if tok in abstract:
                    score += 2
                if tok in findings or tok in methodology or tok in gaps:
                    score += 1
            if score > 0:
                enriched = dict(paper)
                enriched["relevance_score"] = score
                scored.append((score, enriched))

        scored.sort(key=lambda item: (-item[0], -item[1]["publication_year"], item[1]["paper_id"]))
        return [item[1] for item in scored[:limit]]

    def list_topics(self, topic: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        papers = self.list_papers()
        counts: dict[str, dict[str, Any]] = {}
        topic_tokens = _tokenize(topic or "")

        for paper in papers:
            for kw in paper["keywords"]:
                key = kw.strip().lower()
                if topic_tokens and not any(t in key or t in paper["domain"].lower() for t in topic_tokens):
                    continue
                bucket = counts.setdefault(
                    key,
                    {
                        "topic": kw,
                        "paper_count": 0,
                        "domains": set(),
                        "paper_ids": [],
                        "latest_year": paper["publication_year"],
                    },
                )
                bucket["paper_count"] += 1
                bucket["domains"].add(paper["domain"])
                bucket["paper_ids"].append(paper["paper_id"])
                if paper["publication_year"] > bucket["latest_year"]:
                    bucket["latest_year"] = paper["publication_year"]

        results = [
            {
                "topic": b["topic"],
                "paper_count": b["paper_count"],
                "domains": sorted(b["domains"]),
                "paper_ids": b["paper_ids"],
                "latest_year": b["latest_year"],
            }
            for b in counts.values()
        ]
        results.sort(key=lambda r: (-r["paper_count"], -r["latest_year"], r["topic"].lower()))
        return results[:limit]

    def find_research_gaps(
        self,
        *,
        domain: str | None = None,
        keyword: str | None = None,
        limit: int = 15,
    ) -> list[dict[str, Any]]:
        papers = self.list_papers(domain=domain)
        kw_tokens = _tokenize(keyword or "")
        gaps_out: list[dict[str, Any]] = []

        for paper in papers:
            haystack = " ".join(
                [
                    paper["title"],
                    paper["domain"],
                    " ".join(paper["keywords"]),
                    paper["limitations"],
                    " ".join(paper["research_gaps"]),
                ]
            ).lower()
            for gap in paper["research_gaps"]:
                if kw_tokens and not any(tok in gap.lower() or tok in haystack for tok in kw_tokens):
                    continue
                gaps_out.append(
                    {
                        "paper_id": paper["paper_id"],
                        "title": paper["title"],
                        "domain": paper["domain"],
                        "publication_year": paper["publication_year"],
                        "gap": gap,
                        "related_limitation": paper["limitations"],
                    }
                )
        gaps_out.sort(key=lambda g: (-g["publication_year"], g["paper_id"]))
        return gaps_out[:limit]

    def retrieve_chunks(
        self,
        query: str,
        *,
        paper_id: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        tokens = _tokenize(query)
        q_lower = query.strip().lower()
        params: list[Any] = []
        where_sql = ""
        if paper_id:
            where_sql = "WHERE UPPER(c.paper_id) = ?"
            params.append(paper_id.strip().upper())

        sql = f"""
            SELECT c.chunk_id, c.paper_id, c.page_number, c.section, c.text,
                   p.title AS paper_title, p.domain AS domain, p.publication_year AS publication_year
            FROM paper_chunks c
            JOIN papers p ON p.paper_id = c.paper_id
            {where_sql}
            ORDER BY c.paper_id ASC, c.page_number ASC
        """
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()

        scored: list[tuple[int, dict[str, Any]]] = []
        for row in rows:
            text_l = row["text"].lower()
            section_l = row["section"].lower()
            title_l = row["paper_title"].lower()
            score = 0
            if q_lower and q_lower in text_l:
                score += 8
            for tok in tokens:
                if tok in text_l:
                    score += 3
                if tok in section_l:
                    score += 2
                if tok in title_l:
                    score += 1
            if not tokens or score > 0:
                scored.append(
                    (
                        score,
                        {
                            "chunk_id": int(row["chunk_id"]),
                            "paper_id": row["paper_id"],
                            "paper_title": row["paper_title"],
                            "domain": row["domain"],
                            "publication_year": int(row["publication_year"]),
                            "page_number": int(row["page_number"]),
                            "section": row["section"],
                            "text": row["text"],
                            "relevance_score": score,
                        },
                    )
                )

        scored.sort(key=lambda item: (-item[0], item[1]["paper_id"], item[1]["page_number"]))
        return [item[1] for item in scored[:limit]]

    def update_paper_metadata(
        self,
        paper_id: str,
        *,
        title: str | None = None,
        domain: str | None = None,
        keywords: list[str] | None = None,
        notes: str | None = None,
        saved: bool | None = None,
    ) -> dict[str, Any] | None:
        normalized_id = paper_id.strip().upper()
        updates: list[str] = []
        params: list[Any] = []

        if title is not None:
            updates.append("title = ?")
            params.append(title.strip())
        if domain is not None:
            updates.append("domain = ?")
            params.append(domain.strip())
        if keywords is not None:
            cleaned_kw = [k.strip() for k in keywords if k.strip()]
            updates.append("keywords_json = ?")
            params.append(json.dumps(cleaned_kw, ensure_ascii=False))
        if notes is not None:
            updates.append("notes = ?")
            params.append(notes.strip())
        if saved is not None:
            updates.append("saved = ?")
            params.append(1 if saved else 0)

        if not updates:
            return self.get_paper(normalized_id, include_chunks=False)

        updates.append("updated_at = ?")
        params.append(_utc_now_iso())
        params.append(normalized_id)

        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                f"UPDATE papers SET {', '.join(updates)} WHERE UPPER(paper_id) = ?",
                params,
            )
            conn.commit()
            if cursor.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM papers WHERE UPPER(paper_id) = ?",
                (normalized_id,),
            ).fetchone()
            return self._row_to_paper(row) if row else None

    def delete_paper(self, paper_id: str) -> dict[str, Any] | None:
        normalized_id = paper_id.strip().upper()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM papers WHERE UPPER(paper_id) = ?",
                (normalized_id,),
            ).fetchone()
            if row is None:
                return None
            snapshot = self._row_to_paper(row)
            conn.execute("DELETE FROM papers WHERE paper_id = ?", (row["paper_id"],))
            conn.commit()
            return snapshot

    def log_approval(
        self,
        *,
        tool_name: str,
        paper_id: str,
        decision: str,
        reason: str = "",
        actor: str = "user",
    ) -> dict[str, Any]:
        # Strictly avoid storing sensitive content (API keys, tokens, full prompt payloads).
        safe_decision = decision.strip().lower()[:32]
        safe_tool = tool_name.strip()[:64]
        safe_paper_id = paper_id.strip().upper()[:64]
        safe_reason = reason.strip()[:240]
        safe_actor = actor.strip()[:64] or "user"
        timestamp = _utc_now_iso()

        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO approval_logs (tool_name, paper_id, decision, reason, actor, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (safe_tool, safe_paper_id, safe_decision, safe_reason, safe_actor, timestamp),
            )
            conn.commit()
            return {
                "log_id": int(cursor.lastrowid),
                "tool_name": safe_tool,
                "paper_id": safe_paper_id,
                "decision": safe_decision,
                "reason": safe_reason,
                "actor": safe_actor,
                "created_at": timestamp,
            }

    def get_approval_logs(self, limit: int = 50) -> list[dict[str, Any]]:
        safe_limit = max(1, min(int(limit), 200))
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT log_id, tool_name, paper_id, decision, reason, actor, created_at
                FROM approval_logs
                ORDER BY log_id DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_stats(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            total_papers = conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0]
            saved_papers = conn.execute("SELECT COUNT(*) FROM papers WHERE saved = 1").fetchone()[0]
            total_chunks = conn.execute("SELECT COUNT(*) FROM paper_chunks").fetchone()[0]
            total_approvals = conn.execute("SELECT COUNT(*) FROM approval_logs").fetchone()[0]
            domain_rows = conn.execute(
                "SELECT domain, COUNT(*) AS cnt FROM papers GROUP BY domain ORDER BY domain ASC"
            ).fetchall()
            return {
                "db_path": str(self.db_path),
                "total_papers": int(total_papers),
                "saved_papers": int(saved_papers),
                "total_chunks": int(total_chunks),
                "total_approval_logs": int(total_approvals),
                "domains": {r["domain"]: int(r["cnt"]) for r in domain_rows},
            }


_DB_SINGLETON_LOCK = threading.Lock()
_DB_INSTANCES: dict[Path, ResearchDatabase] = {}


def get_database(db_path: str | Path | None = None) -> ResearchDatabase:
    """Return a cached ResearchDatabase instance keyed by resolved SQLite path."""
    resolved = resolve_db_path(db_path)
    with _DB_SINGLETON_LOCK:
        instance = _DB_INSTANCES.get(resolved)
        if instance is None:
            instance = ResearchDatabase(db_path=resolved)
            _DB_INSTANCES[resolved] = instance
        return instance
