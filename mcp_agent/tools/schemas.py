"""Pydantic v2 input validation schemas for all 13 NAROKA MIND MCP tools."""

from __future__ import annotations

import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

PAPER_ID_PATTERN = re.compile(r"^[A-Za-z]{2,10}-\d{1,6}$")

APPROVAL_REQUIRED_TOOLS: frozenset[str] = frozenset(
    {
        "update_paper_metadata",
        "delete_saved_paper",
    }
)


def format_validation_error(tool_name: str, exc: ValidationError) -> dict[str, Any]:
    """Convert a Pydantic ValidationError into a clean, user-friendly response."""
    issues = []
    for err in exc.errors():
        loc = ".".join(str(part) for part in err.get("loc", ())) or "input"
        issues.append(f"{loc}: {err.get('msg', 'invalid value')}")
    return {
        "ok": False,
        "tool": tool_name,
        "error": "validation_error",
        "message": f"Invalid arguments for '{tool_name}': " + "; ".join(issues),
        "details": issues,
    }


class StrictBase(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SearchResearchPapersInput(StrictBase):
    query: str = Field(..., min_length=1, max_length=200, description="Keywords or phrase to search across papers.")
    domain: str | None = Field(default=None, max_length=80, description="Optional research domain filter.")
    year_from: int | None = Field(default=None, ge=1900, le=2100, description="Optional earliest publication year.")
    year_to: int | None = Field(default=None, ge=1900, le=2100, description="Optional latest publication year.")
    limit: int = Field(default=5, ge=1, le=20, description="Maximum number of papers to return (1-20).")

    @model_validator(mode="after")
    def check_year_range(self) -> "SearchResearchPapersInput":
        if self.year_from is not None and self.year_to is not None and self.year_from > self.year_to:
            raise ValueError("year_from cannot be greater than year_to.")
        return self


class PaperIdInput(StrictBase):
    paper_id: str = Field(..., min_length=3, max_length=20, description="Unique paper identifier (e.g., 'NM-101').")

    @field_validator("paper_id")
    @classmethod
    def validate_paper_id(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not PAPER_ID_PATTERN.match(normalized):
            raise ValueError("paper_id must follow the format like 'NM-101'.")
        return normalized


class SearchResearchTopicsInput(StrictBase):
    topic: str | None = Field(default=None, max_length=120, description="Optional topic keyword filter.")
    limit: int = Field(default=15, ge=1, le=50, description="Maximum number of topics to return (1-50).")


class FindResearchGapsInput(StrictBase):
    domain: str | None = Field(default=None, max_length=80, description="Optional domain filter.")
    keyword: str | None = Field(default=None, max_length=120, description="Optional keyword to narrow research gaps.")
    limit: int = Field(default=10, ge=1, le=30, description="Maximum number of research gaps to return (1-30).")


class RetrievePaperChunksInput(StrictBase):
    query: str = Field(..., min_length=1, max_length=200, description="Question or phrase to match against paper passages.")
    paper_id: str | None = Field(default=None, max_length=20, description="Optional paper ID to restrict passage retrieval.")
    limit: int = Field(default=5, ge=1, le=15, description="Maximum number of chunks to return (1-15).")

    @field_validator("paper_id")
    @classmethod
    def validate_optional_paper_id(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        normalized = value.strip().upper()
        if not PAPER_ID_PATTERN.match(normalized):
            raise ValueError("paper_id must follow the format like 'NM-101'.")
        return normalized


class CompareResearchPapersInput(StrictBase):
    paper_ids: list[str] = Field(
        ...,
        min_length=2,
        max_length=5,
        description="List of 2 to 5 unique paper IDs to compare side by side.",
    )

    @field_validator("paper_ids")
    @classmethod
    def validate_ids(cls, values: list[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for raw in values:
            item = raw.strip().upper()
            if not PAPER_ID_PATTERN.match(item):
                raise ValueError(f"Invalid paper_id '{raw}'. Expected format like 'NM-101'.")
            if item not in seen:
                seen.add(item)
                normalized.append(item)
        if len(normalized) < 2:
            raise ValueError("Provide at least 2 distinct paper IDs to compare.")
        return normalized


class IdentifyResearchTrendsInput(StrictBase):
    domain: str | None = Field(default=None, max_length=80, description="Optional domain filter for trend analysis.")
    year_from: int | None = Field(default=None, ge=1900, le=2100, description="Optional starting publication year.")
    year_to: int | None = Field(default=None, ge=1900, le=2100, description="Optional ending publication year.")

    @model_validator(mode="after")
    def check_year_range(self) -> "IdentifyResearchTrendsInput":
        if self.year_from is not None and self.year_to is not None and self.year_from > self.year_to:
            raise ValueError("year_from cannot be greater than year_to.")
        return self


class ListSavedPapersInput(StrictBase):
    domain: str | None = Field(default=None, max_length=80, description="Optional domain filter.")
    include_unsaved: bool = Field(default=False, description="Set True to include unsaved records as well.")


class UpdatePaperMetadataInput(StrictBase):
    paper_id: str = Field(..., min_length=3, max_length=20, description="Target paper ID to update (e.g., 'NM-101').")
    title: str | None = Field(default=None, min_length=3, max_length=240, description="Updated paper title.")
    domain: str | None = Field(default=None, min_length=2, max_length=80, description="Updated research domain.")
    keywords: list[str] | None = Field(default=None, max_length=15, description="Replacement list of keywords.")
    notes: str | None = Field(default=None, max_length=1000, description="Updated researcher notes.")
    saved: bool | None = Field(default=None, description="Whether the paper is bookmarked in the library.")

    @field_validator("paper_id")
    @classmethod
    def validate_paper_id(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not PAPER_ID_PATTERN.match(normalized):
            raise ValueError("paper_id must follow the format like 'NM-101'.")
        return normalized

    @field_validator("keywords")
    @classmethod
    def validate_keywords(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        cleaned = [str(v).strip() for v in values if str(v).strip()]
        if not cleaned:
            raise ValueError("keywords list cannot contain only blank strings.")
        if any(len(k) > 60 for k in cleaned):
            raise ValueError("Each keyword must be 60 characters or fewer.")
        return cleaned

    @model_validator(mode="after")
    def require_at_least_one_field(self) -> "UpdatePaperMetadataInput":
        if all(v is None for v in (self.title, self.domain, self.keywords, self.notes, self.saved)):
            raise ValueError("Provide at least one field to update (title, domain, keywords, notes, or saved).")
        return self
