"""Research library management MCP tools (read + approval-gated write operations)."""

from __future__ import annotations

from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import ValidationError

from mcp_agent.database import get_database
from mcp_agent.tools.schemas import (
    ListSavedPapersInput,
    PaperIdInput,
    UpdatePaperMetadataInput,
    format_validation_error,
)

READ_ONLY_ANNOTATIONS = ToolAnnotations(
    readOnlyHint=True,
    destructiveHint=False,
    idempotentHint=True,
    openWorldHint=False,
)

WRITE_APPROVAL_ANNOTATIONS = ToolAnnotations(
    readOnlyHint=False,
    destructiveHint=True,
    idempotentHint=False,
    openWorldHint=False,
)


def register_library_tools(mcp: FastMCP) -> None:
    """Register the 4 library management tools (2 read-only, 2 approval-required writes)."""

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def list_saved_papers(
        domain: str | None = None,
        include_unsaved: bool = False,
    ) -> dict[str, Any]:
        """List papers currently stored in the user's isolated SQLite research library.

        When to use: Call this when the user asks to browse their saved library, count
        papers in a domain, or find a paper ID before viewing, updating, or deleting it.
        Required inputs: none (optional domain filter, include_unsaved boolean).
        Expected output: {"ok": true, "count": int, "papers": [...]}.
        Possible errors: validation_error if domain string is overly long.
        """
        try:
            params = ListSavedPapersInput(domain=domain, include_unsaved=include_unsaved)
        except ValidationError as exc:
            return format_validation_error("list_saved_papers", exc)

        try:
            db = get_database()
            papers = db.list_papers(
                domain=params.domain,
                saved_only=not params.include_unsaved,
            )
            return {
                "ok": True,
                "domain_filter": params.domain,
                "include_unsaved": params.include_unsaved,
                "count": len(papers),
                "papers": [
                    {
                        "paper_id": p["paper_id"],
                        "title": p["title"],
                        "domain": p["domain"],
                        "publication_year": p["publication_year"],
                        "keywords": p["keywords"],
                        "notes": p["notes"],
                        "saved": p["saved"],
                        "updated_at": p["updated_at"],
                    }
                    for p in papers
                ],
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "list_saved_papers",
                "error": "database_error",
                "message": f"Failed to list saved papers: {exc}",
            }

    @mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
    def get_saved_paper(paper_id: str) -> dict[str, Any]:
        """Retrieve a single saved library record including metadata, notes, and timestamps.

        When to use: Call this when checking a specific saved paper's current metadata
        or notes (including before proposing an update or deletion).
        Required inputs: paper_id (format like 'NM-101').
        Expected output: {"ok": true, "paper": {...}}.
        Possible errors: validation_error for invalid ID format; not_found if missing.
        """
        try:
            params = PaperIdInput(paper_id=paper_id)
        except ValidationError as exc:
            return format_validation_error("get_saved_paper", exc)

        try:
            db = get_database()
            paper = db.get_paper(params.paper_id, include_chunks=False)
            if paper is None:
                return {
                    "ok": False,
                    "tool": "get_saved_paper",
                    "error": "not_found",
                    "message": f"Paper '{params.paper_id}' was not found in the library.",
                }
            return {"ok": True, "paper": paper}
        except Exception as exc:
            return {
                "ok": False,
                "tool": "get_saved_paper",
                "error": "database_error",
                "message": f"Failed to load saved paper: {exc}",
            }

    @mcp.tool(annotations=WRITE_APPROVAL_ANNOTATIONS)
    def update_paper_metadata(
        paper_id: str,
        title: str | None = None,
        domain: str | None = None,
        keywords: list[str] | None = None,
        notes: str | None = None,
        saved: bool | None = None,
    ) -> dict[str, Any]:
        """Update editable metadata on an existing paper in the isolated SQLite library.

        [APPROVAL REQUIRED] This tool modifies persistent library data. The MCP Agent MUST
        obtain explicit human approval (YES) before invoking this tool.

        When to use: Call this only when the user explicitly requests updating a paper's
        title, domain, keywords, notes, or saved status.
        Required inputs: paper_id plus at least one field to update.
        Expected output: {"ok": true, "updated_fields": [...], "paper": {...}}.
        Possible errors: validation_error if no field supplied or invalid ID; not_found if missing.
        """
        try:
            params = UpdatePaperMetadataInput(
                paper_id=paper_id,
                title=title,
                domain=domain,
                keywords=keywords,
                notes=notes,
                saved=saved,
            )
        except ValidationError as exc:
            return format_validation_error("update_paper_metadata", exc)

        try:
            db = get_database()
            before = db.get_paper(params.paper_id, include_chunks=False)
            if before is None:
                return {
                    "ok": False,
                    "tool": "update_paper_metadata",
                    "error": "not_found",
                    "message": f"Cannot update: paper '{params.paper_id}' does not exist.",
                }

            updated_fields = [
                name
                for name, value in (
                    ("title", params.title),
                    ("domain", params.domain),
                    ("keywords", params.keywords),
                    ("notes", params.notes),
                    ("saved", params.saved),
                )
                if value is not None
            ]
            updated = db.update_paper_metadata(
                params.paper_id,
                title=params.title,
                domain=params.domain,
                keywords=params.keywords,
                notes=params.notes,
                saved=params.saved,
            )
            return {
                "ok": True,
                "action": "updated",
                "paper_id": params.paper_id,
                "updated_fields": updated_fields,
                "paper": updated,
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "update_paper_metadata",
                "error": "database_error",
                "message": f"Failed to update paper metadata: {exc}",
            }

    @mcp.tool(annotations=WRITE_APPROVAL_ANNOTATIONS)
    def delete_saved_paper(paper_id: str) -> dict[str, Any]:
        """Permanently delete a paper and its indexed chunks from the isolated SQLite library.

        [APPROVAL REQUIRED] This tool performs a destructive permanent deletion. The MCP Agent
        MUST obtain explicit human approval (YES) before invoking this tool.

        When to use: Call this only when the user explicitly requests removing/deleting a
        specific paper by paper_id.
        Required inputs: paper_id (format like 'NM-101').
        Expected output: {"ok": true, "action": "deleted", "deleted_paper": {...}}.
        Possible errors: validation_error for invalid ID format; not_found if paper does not exist.
        """
        try:
            params = PaperIdInput(paper_id=paper_id)
        except ValidationError as exc:
            return format_validation_error("delete_saved_paper", exc)

        try:
            db = get_database()
            deleted = db.delete_paper(params.paper_id)
            if deleted is None:
                return {
                    "ok": False,
                    "tool": "delete_saved_paper",
                    "error": "not_found",
                    "message": f"Cannot delete: paper '{params.paper_id}' does not exist.",
                }
            return {
                "ok": True,
                "action": "deleted",
                "paper_id": deleted["paper_id"],
                "deleted_paper": {
                    "paper_id": deleted["paper_id"],
                    "title": deleted["title"],
                    "domain": deleted["domain"],
                    "publication_year": deleted["publication_year"],
                },
            }
        except Exception as exc:
            return {
                "ok": False,
                "tool": "delete_saved_paper",
                "error": "database_error",
                "message": f"Failed to delete paper: {exc}",
            }
