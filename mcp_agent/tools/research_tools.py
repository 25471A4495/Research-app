"""Research discovery and RAG passage retrieval MCP tools."""

from __future__ import annotations

from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import ValidationError

from mcp_agent.database import get_database
from mcp_agent.tools.schemas import (
    FindResearchGapsInput,
    PaperIdInput,
    RetrievePaperChunksInput,
    SearchResearchPapersInput,
    SearchResearchTopicsInput,
    format_validation_error,
)

READ_ONLY_ANNOTATIONS = ToolAnnotations(
    readOnlyHint=True,
    destructiveHint=False,
    idempotentHint=True,
    openWorldHint=False,
)


def register_research_tools(mcp: FastMCP) -> None:
    """Register the 5 research discovery tools on the FastMCP server."""

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def search_research_papers(
        query: str,
        domain: str | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        limit: int = 5,
    ) -> dict[str, Any]:
        """Search indexed research papers by keyword, phrase, domain, or publication year.

        When to use: Call this when the user wants to discover papers on a topic, domain,
        method, or keyword before fetching details or comparing specific paper IDs.
        Required inputs: query (non-empty search string).
        Optional inputs: domain, year_from, year_to, limit (1-20, default 5).
        Expected output: {"ok": true, "query": str, "count": int, "papers": [...]}.
        Possible errors: validation_error if query is empty or year range is inverted.
        """
        try:
            params = SearchResearchPapersInput(
                query=query,
                domain=domain,
                year_from=year_from,
                year_to=year_to,
                limit=limit,
            )
        except ValidationError as exc:
            return format_validation_error("search_research_papers", exc)

        try:
            db = get_database()
            matches = db.search_papers(
                params.query,
                domain=params.domain,
                year_from=params.year_from,
                year_to=params.year_to,
                limit=params.limit,
            )
            return {
                "ok": True,
                "query": params.query,
                "count": len(matches),
                "papers": [
                    {
                        "paper_id": p["paper_id"],
                        "title": p["title"],
                        "domain": p["domain"],
                        "publication_year": p["publication_year"],
                        "keywords": p["keywords"],
                        "abstract": p["abstract"],
                        "relevance_score": p.get("relevance_score", 0),
                    }
                    for p in matches
                ],
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "search_research_papers",
                "error": "database_error",
                "message": f"Failed to search research papers: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def get_paper_details(paper_id: str) -> dict[str, Any]:
        """Fetch full structured metadata, findings, limitations, gaps, and chunk count for one paper.

        When to use: Call this when you know a paper_id (e.g., 'NM-101') and need complete
        structured details about that specific paper.
        Required inputs: paper_id (format like 'NM-101').
        Expected output: {"ok": true, "paper": {...}}.
        Possible errors: validation_error for malformed ID; not_found if paper does not exist.
        """
        try:
            params = PaperIdInput(paper_id=paper_id)
        except ValidationError as exc:
            return format_validation_error("get_paper_details", exc)

        try:
            db = get_database()
            paper = db.get_paper(params.paper_id, include_chunks=True)
            if paper is None:
                return {
                    "ok": False,
                    "tool": "get_paper_details",
                    "error": "not_found",
                    "message": f"No paper found with ID '{params.paper_id}'.",
                }
            chunks = paper.pop("chunks", [])
            paper["chunk_count"] = len(chunks)
            paper["sections_indexed"] = [c["section"] for c in chunks]
            return {"ok": True, "paper": paper}
        except Exception as exc:
            return {
                "ok": False,
                "tool": "get_paper_details",
                "error": "database_error",
                "message": f"Failed to load paper details: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def search_research_topics(
        topic: str | None = None,
        limit: int = 15,
    ) -> dict[str, Any]:
        """List and rank indexed research topics/keywords across the corpus with paper counts and domains.

        When to use: Call this when the user explores what themes or topics exist in the
        research library or asks which papers cover a broad theme.
        Required inputs: none (optional topic keyword filter and limit 1-50).
        Expected output: {"ok": true, "count": int, "topics": [...]}.
        Possible errors: validation_error if limit is out of bounds.
        """
        try:
            params = SearchResearchTopicsInput(topic=topic, limit=limit)
        except ValidationError as exc:
            return format_validation_error("search_research_topics", exc)

        try:
            db = get_database()
            topics = db.list_topics(topic=params.topic, limit=params.limit)
            return {
                "ok": True,
                "filter": params.topic,
                "count": len(topics),
                "topics": topics,
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "search_research_topics",
                "error": "database_error",
                "message": f"Failed to search research topics: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def find_research_gaps(
        domain: str | None = None,
        keyword: str | None = None,
        limit: int = 10,
    ) -> dict[str, Any]:
        """Discover documented open research gaps and associated limitations across papers.

        When to use: Call this when the user asks for open problems, unanswered questions,
        future work directions, or research opportunities in a domain or topic.
        Required inputs: none (optional domain, keyword, limit 1-30).
        Expected output: {"ok": true, "count": int, "gaps": [...]}.
        Possible errors: validation_error if limit is out of range.
        """
        try:
            params = FindResearchGapsInput(domain=domain, keyword=keyword, limit=limit)
        except ValidationError as exc:
            return format_validation_error("find_research_gaps", exc)

        try:
            db = get_database()
            gaps = db.find_research_gaps(
                domain=params.domain,
                keyword=params.keyword,
                limit=params.limit,
            )
            return {
                "ok": True,
                "domain_filter": params.domain,
                "keyword_filter": params.keyword,
                "count": len(gaps),
                "gaps": gaps,
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "find_research_gaps",
                "error": "database_error",
                "message": f"Failed to find research gaps: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def retrieve_paper_chunks(
        query: str,
        paper_id: str | None = None,
        limit: int = 5,
    ) -> dict[str, Any]:
        """Retrieve relevant page-level passages (chunks) from indexed papers for grounded citations.

        When to use: Call this when answering specific technical questions that require
        exact textual evidence, section names, and page numbers from papers.
        Required inputs: query (search question or terms).
        Optional inputs: paper_id (restrict to one paper), limit (1-15, default 5).
        Expected output: {"ok": true, "query": str, "count": int, "chunks": [...]}.
        Possible errors: validation_error if query is empty or paper_id format is invalid.
        """
        try:
            params = RetrievePaperChunksInput(query=query, paper_id=paper_id, limit=limit)
        except ValidationError as exc:
            return format_validation_error("retrieve_paper_chunks", exc)

        try:
            db = get_database()
            if params.paper_id and db.get_paper(params.paper_id, include_chunks=False) is None:
                return {
                    "ok": False,
                    "tool": "retrieve_paper_chunks",
                    "error": "not_found",
                    "message": f"Cannot retrieve chunks: paper '{params.paper_id}' does not exist.",
                }
            chunks = db.retrieve_chunks(
                params.query,
                paper_id=params.paper_id,
                limit=params.limit,
            )
            return {
                "ok": True,
                "query": params.query,
                "paper_id_filter": params.paper_id,
                "count": len(chunks),
                "chunks": chunks,
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "retrieve_paper_chunks",
                "error": "database_error",
                "message": f"Failed to retrieve paper chunks: {exc}",
            }
