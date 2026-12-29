"""Research synthesis, comparison, methodology, and trend analysis MCP tools."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import ValidationError

from mcp_agent.database import get_database
from mcp_agent.tools.schemas import (
    CompareResearchPapersInput,
    IdentifyResearchTrendsInput,
    PaperIdInput,
    format_validation_error,
)

READ_ONLY_ANNOTATIONS = ToolAnnotations(
    readOnlyHint=True,
    destructiveHint=False,
    idempotentHint=True,
    openWorldHint=False,
)


def register_analysis_tools(mcp: FastMCP) -> None:
    """Register the 4 research analysis tools on the FastMCP server."""

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def summarize_research_paper(paper_id: str) -> dict[str, Any]:
        """Generate a structured research summary for a single paper including key sections and citations.

        When to use: Call this when the user asks for a concise summary, overview, or key
        takeaways of a specific paper identified by paper_id.
        Required inputs: paper_id (format like 'NM-101').
        Expected output: {"ok": true, "summary": {paper_id, title, domain, overview, methodology, key_findings, limitations, research_gaps, cited_sections}}.
        Possible errors: validation_error for malformed paper_id; not_found if missing.
        """
        try:
            params = PaperIdInput(paper_id=paper_id)
        except ValidationError as exc:
            return format_validation_error("summarize_research_paper", exc)

        try:
            db = get_database()
            paper = db.get_paper(params.paper_id, include_chunks=True)
            if paper is None:
                return {
                    "ok": False,
                    "tool": "summarize_research_paper",
                    "error": "not_found",
                    "message": f"No paper found with ID '{params.paper_id}'.",
                }
            chunks = paper.get("chunks", [])
            return {
                "ok": True,
                "summary": {
                    "paper_id": paper["paper_id"],
                    "title": paper["title"],
                    "domain": paper["domain"],
                    "publication_year": paper["publication_year"],
                    "keywords": paper["keywords"],
                    "overview": paper["abstract"],
                    "methodology": paper["methodology"],
                    "key_findings": paper["findings"],
                    "limitations": paper["limitations"],
                    "research_gaps": paper["research_gaps"],
                    "cited_sections": [
                        {"page_number": c["page_number"], "section": c["section"]}
                        for c in chunks
                    ],
                },
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "summarize_research_paper",
                "error": "database_error",
                "message": f"Failed to summarize paper: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def compare_research_papers(paper_ids: list[str]) -> dict[str, Any]:
        """Compare 2 to 5 research papers side by side across methodology, findings, limitations, and keywords.

        When to use: Call this when the user asks to compare, contrast, or evaluate trade-offs
        between multiple specific papers (e.g., ['NM-101', 'NM-102']).
        Required inputs: paper_ids (list of 2-5 unique valid paper IDs).
        Expected output: {"ok": true, "compared_count": int, "shared_keywords": [...], "comparison_matrix": [...], "missing_paper_ids": [...]}.
        Possible errors: validation_error if fewer than 2 IDs or invalid ID format; not_found if fewer than 2 papers exist.
        """
        try:
            params = CompareResearchPapersInput(paper_ids=paper_ids)
        except ValidationError as exc:
            return format_validation_error("compare_research_papers", exc)

        try:
            db = get_database()
            found: list[dict[str, Any]] = []
            missing: list[str] = []
            for pid in params.paper_ids:
                paper = db.get_paper(pid, include_chunks=False)
                if paper is None:
                    missing.append(pid)
                else:
                    found.append(paper)

            if len(found) < 2:
                return {
                    "ok": False,
                    "tool": "compare_research_papers",
                    "error": "not_found",
                    "message": (
                        f"Need at least 2 existing papers to compare. Found {len(found)}; "
                        f"missing: {', '.join(missing) or 'none'}."
                    ),
                    "missing_paper_ids": missing,
                }

            keyword_sets = [set(k.lower() for k in p["keywords"]) for p in found]
            shared_keywords = sorted(set.intersection(*keyword_sets)) if keyword_sets else []
            domains = sorted({p["domain"] for p in found})

            return {
                "ok": True,
                "compared_count": len(found),
                "missing_paper_ids": missing,
                "same_domain": len(domains) == 1,
                "domains_covered": domains,
                "shared_keywords": shared_keywords,
                "comparison_matrix": [
                    {
                        "paper_id": p["paper_id"],
                        "title": p["title"],
                        "domain": p["domain"],
                        "publication_year": p["publication_year"],
                        "keywords": p["keywords"],
                        "methodology": p["methodology"],
                        "findings": p["findings"],
                        "limitations": p["limitations"],
                        "research_gaps": p["research_gaps"],
                    }
                    for p in found
                ],
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "compare_research_papers",
                "error": "database_error",
                "message": f"Failed to compare papers: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def extract_research_methodology(paper_id: str) -> dict[str, Any]:
        """Extract the structured methodology description, supporting passages, and limitations of a paper.

        When to use: Call this when the user asks how a study was conducted, what experimental
        setup or dataset was used, or what methodological constraints exist.
        Required inputs: paper_id (format like 'NM-101').
        Expected output: {"ok": true, "paper_id": str, "title": str, "methodology": str, "limitations": str, "supporting_chunks": [...]}.
        Possible errors: validation_error for malformed paper_id; not_found if missing.
        """
        try:
            params = PaperIdInput(paper_id=paper_id)
        except ValidationError as exc:
            return format_validation_error("extract_research_methodology", exc)

        try:
            db = get_database()
            paper = db.get_paper(params.paper_id, include_chunks=True)
            if paper is None:
                return {
                    "ok": False,
                    "tool": "extract_research_methodology",
                    "error": "not_found",
                    "message": f"No paper found with ID '{params.paper_id}'.",
                }
            methodology_chunks = [
                {
                    "page_number": c["page_number"],
                    "section": c["section"],
                    "text": c["text"],
                }
                for c in paper.get("chunks", [])
                if any(
                    term in c["section"].lower()
                    for term in ("method", "design", "setup", "study", "evaluation")
                )
            ]
            if not methodology_chunks and paper.get("chunks"):
                first = paper["chunks"][0]
                methodology_chunks = [
                    {
                        "page_number": first["page_number"],
                        "section": first["section"],
                        "text": first["text"],
                    }
                ]
            return {
                "ok": True,
                "paper_id": paper["paper_id"],
                "title": paper["title"],
                "domain": paper["domain"],
                "methodology": paper["methodology"],
                "limitations": paper["limitations"],
                "supporting_chunks": methodology_chunks,
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "extract_research_methodology",
                "error": "database_error",
                "message": f"Failed to extract methodology: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def identify_research_trends(
        domain: str | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
    ) -> dict[str, Any]:
        """Analyze publication trends, domain distribution, recurring keywords, and open-gap themes over time.

        When to use: Call this when the user asks about macro trends, emerging themes,
        publication velocity by year, or popular topics across the research corpus.
        Required inputs: none (optional domain, year_from, year_to).
        Expected output: {"ok": true, "total_papers_analyzed": int, "by_year": {...}, "by_domain": {...}, "top_keywords": [...], "recent_papers": [...]}.
        Possible errors: validation_error if year_from > year_to.
        """
        try:
            params = IdentifyResearchTrendsInput(
                domain=domain,
                year_from=year_from,
                year_to=year_to,
            )
        except ValidationError as exc:
            return format_validation_error("identify_research_trends", exc)

        try:
            db = get_database()
            papers = db.list_papers(
                domain=params.domain,
                year_from=params.year_from,
                year_to=params.year_to,
            )
            by_year: dict[int, int] = defaultdict(int)
            by_domain: dict[str, int] = defaultdict(int)
            keyword_counts: Counter[str] = Counter()

            for p in papers:
                by_year[p["publication_year"]] += 1
                by_domain[p["domain"]] += 1
                for kw in p["keywords"]:
                    keyword_counts[kw] += 1

            return {
                "ok": True,
                "domain_filter": params.domain,
                "year_range": {"from": params.year_from, "to": params.year_to},
                "total_papers_analyzed": len(papers),
                "by_year": {str(y): by_year[y] for y in sorted(by_year)},
                "by_domain": dict(sorted(by_domain.items())),
                "top_keywords": [
                    {"keyword": kw, "count": cnt}
                    for kw, cnt in keyword_counts.most_common(12)
                ],
                "total_documented_gaps": sum(len(p["research_gaps"]) for p in papers),
                "recent_papers": [
                    {
                        "paper_id": p["paper_id"],
                        "title": p["title"],
                        "domain": p["domain"],
                        "publication_year": p["publication_year"],
                    }
                    for p in papers[:5]
                ],
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "identify_research_trends",
                "error": "database_error",
                "message": f"Failed to analyze research trends: {exc}",
            }
