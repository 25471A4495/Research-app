"""Comprehensive pytest suite for the NAROKA MIND MCP-Based Research Assistant.

Covers all 12 verification requirements against an isolated temporary SQLite database:
1. MCP server startup over stdio
2. Dynamic tool discovery (all 13 tools + annotations)
3. Execution of every registered MCP tool
4. Tool argument validation (Pydantic)
5. AI-driven tool selection (deterministic fake LLM + optional live Gemini test)
6. Multiple sequential tool calls in a single user turn
7. Human approval accepted (update + delete)
8. Human approval rejected / ambiguous / timeout (blocked, DB unchanged, logged)
9. Database persistence across fresh connections
10. MCP connection failure handled gracefully
11. Invalid input & unknown tool handling
12. No unauthorized write execution without explicit approval
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

_WORKSPACE_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(_WORKSPACE_ROOT))

from mcp_agent.agent import MCPResearchAgent, _normalize_approval_decision  # noqa: E402
from mcp_agent.database import ResearchDatabase  # noqa: E402

EXPECTED_TOOLS = {
    "search_research_papers",
    "get_paper_details",
    "search_research_topics",
    "find_research_gaps",
    "retrieve_paper_chunks",
    "summarize_research_paper",
    "compare_research_papers",
    "extract_research_methodology",
    "identify_research_trends",
    "list_saved_papers",
    "get_saved_paper",
    "update_paper_metadata",
    "delete_saved_paper",
}

EXPECTED_APPROVAL_TOOLS = {"update_paper_metadata", "delete_saved_paper"}


class _FakeInteractions:
    """Scripted stand-in for client.interactions.create to verify agent orchestration deterministically."""

    def __init__(self, scripted_responses: list[Any]) -> None:
        self._responses = list(scripted_responses)
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if not self._responses:
            return SimpleNamespace(
                id=f"fake_{len(self.calls)}",
                steps=[SimpleNamespace(type="text", text="Done.")],
            )
        return self._responses.pop(0)


class _FakeGeminiClient:
    def __init__(self, scripted_responses: list[Any]) -> None:
        self.interactions = _FakeInteractions(scripted_responses)


@pytest.fixture()
def temp_db_path(tmp_path: Path) -> Path:
    db_file = tmp_path / "isolated_test_research.db"
    # Pre-initialize and verify 14 synthetic papers seeded.
    db = ResearchDatabase(db_path=db_file)
    stats = db.get_stats()
    assert stats["total_papers"] == 14
    return db_file


def _make_agent(db_path: Path, llm_client: Any = None, **kwargs: Any) -> MCPResearchAgent:
    return MCPResearchAgent(db_path=db_path, llm_client=llm_client, **kwargs)


def test_01_and_02_server_startup_and_dynamic_discovery(temp_db_path: Path) -> None:
    agent = _make_agent(temp_db_path)
    discovered = asyncio.run(agent.discover_tools())
    names = {t.name for t in discovered}
    assert names == EXPECTED_TOOLS
    approval_marked = {t.name for t in discovered if t.requires_approval}
    assert approval_marked == EXPECTED_APPROVAL_TOOLS
    assert len(discovered) == 13


def test_03_all_13_tools_execute_successfully(temp_db_path: Path) -> None:
    agent = _make_agent(temp_db_path)

    # 1. search_research_papers
    r1 = asyncio.run(agent.execute_tool_direct("search_research_papers", {"query": "cache", "limit": 5}))
    assert r1["ok"] is True and r1["count"] >= 1

    # 2. get_paper_details
    r2 = asyncio.run(agent.execute_tool_direct("get_paper_details", {"paper_id": "NM-101"}))
    assert r2["ok"] is True and r2["paper"]["paper_id"] == "NM-101"

    # 3. search_research_topics
    r3 = asyncio.run(agent.execute_tool_direct("search_research_topics", {"limit": 10}))
    assert r3["ok"] is True and r3["count"] >= 1

    # 4. find_research_gaps
    r4 = asyncio.run(agent.execute_tool_direct("find_research_gaps", {"domain": "Healthcare Research"}))
    assert r4["ok"] is True and r4["count"] >= 1

    # 5. retrieve_paper_chunks
    r5 = asyncio.run(agent.execute_tool_direct("retrieve_paper_chunks", {"query": "latency", "paper_id": "NM-101"}))
    assert r5["ok"] is True and r5["count"] >= 1

    # 6. summarize_research_paper
    r6 = asyncio.run(agent.execute_tool_direct("summarize_research_paper", {"paper_id": "NM-102"}))
    assert r6["ok"] is True and r6["summary"]["paper_id"] == "NM-102"

    # 7. compare_research_papers
    r7 = asyncio.run(agent.execute_tool_direct("compare_research_papers", {"paper_ids": ["NM-101", "NM-102"]}))
    assert r7["ok"] is True and r7["compared_count"] == 2

    # 8. extract_research_methodology
    r8 = asyncio.run(agent.execute_tool_direct("extract_research_methodology", {"paper_id": "NM-103"}))
    assert r8["ok"] is True and "methodology" in r8

    # 9. identify_research_trends
    r9 = asyncio.run(agent.execute_tool_direct("identify_research_trends", {}))
    assert r9["ok"] is True and r9["total_papers_analyzed"] == 14

    # 10. list_saved_papers
    r10 = asyncio.run(agent.execute_tool_direct("list_saved_papers", {}))
    assert r10["ok"] is True and r10["count"] == 14

    # 11. get_saved_paper
    r11 = asyncio.run(agent.execute_tool_direct("get_saved_paper", {"paper_id": "NM-104"}))
    assert r11["ok"] is True and r11["paper"]["paper_id"] == "NM-104"

    # 12. update_paper_metadata (explicit approval YES)
    r12 = asyncio.run(
        agent.execute_tool_direct(
            "update_paper_metadata",
            {"paper_id": "NM-104", "notes": "Reviewed for benchmark chapter."},
            approval_decision="yes",
        )
    )
    assert r12["ok"] is True and r12["paper"]["notes"] == "Reviewed for benchmark chapter."

    # 13. delete_saved_paper (explicit approval YES)
    r13 = asyncio.run(
        agent.execute_tool_direct(
            "delete_saved_paper",
            {"paper_id": "NM-114"},
            approval_decision="yes",
        )
    )
    assert r13["ok"] is True and r13["action"] == "deleted"


def test_04_and_11_argument_validation_and_invalid_inputs(temp_db_path: Path) -> None:
    agent = _make_agent(temp_db_path)

    bad_range = asyncio.run(
        agent.execute_tool_direct(
            "search_research_papers",
            {"query": "edge", "year_from": 2026, "year_to": 2020},
        )
    )
    assert bad_range["ok"] is False and bad_range["error"] == "validation_error"

    bad_id = asyncio.run(agent.execute_tool_direct("get_paper_details", {"paper_id": "NOT_AN_ID!"}))
    assert bad_id["ok"] is False and bad_id["error"] == "validation_error"

    missing_paper = asyncio.run(agent.execute_tool_direct("get_paper_details", {"paper_id": "NM-999"}))
    assert missing_paper["ok"] is False and missing_paper["error"] == "not_found"

    empty_update = asyncio.run(
        agent.execute_tool_direct("update_paper_metadata", {"paper_id": "NM-101"}, approval_decision="yes")
    )
    assert empty_update["ok"] is False and empty_update["error"] == "validation_error"

    compare_one = asyncio.run(agent.execute_tool_direct("compare_research_papers", {"paper_ids": ["NM-101"]}))
    assert compare_one["ok"] is False

    unknown_tool = asyncio.run(agent.execute_tool_direct("drop_all_tables", {}))
    assert unknown_tool["ok"] is False and unknown_tool["error"] == "unknown_tool"


def test_05_and_06_ai_tool_selection_and_sequential_multi_tool_calls(temp_db_path: Path) -> None:
    fake_llm = _FakeGeminiClient(
        [
            SimpleNamespace(
                id="turn_1",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="c1",
                        name="search_research_papers",
                        arguments={"query": "edge", "limit": 2},
                    )
                ],
            ),
            SimpleNamespace(
                id="turn_2",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="c2",
                        name="compare_research_papers",
                        arguments={"paper_ids": ["NM-101", "NM-102"]},
                    )
                ],
            ),
            SimpleNamespace(
                id="turn_3",
                steps=[
                    SimpleNamespace(
                        type="text",
                        text="NM-101 focuses on adaptive cache coherence while NM-102 optimizes incremental builds.",
                    )
                ],
            ),
        ]
    )
    agent = _make_agent(temp_db_path, llm_client=fake_llm)
    resp = asyncio.run(agent.run("Find Computer Science papers and compare them."))

    assert resp.error is None
    assert len(resp.discovered_tools) == 13
    assert [t.tool_name for t in resp.tool_trace] == ["search_research_papers", "compare_research_papers"]
    assert all(t.status == "ok" for t in resp.tool_trace)
    assert "NM-101" in resp.answer and "NM-102" in resp.answer
    # Confirm dynamically discovered tools were supplied to the model.
    assert len(fake_llm.interactions.calls[0]["tools"]) == 13


def test_07_human_approval_accepted_executes_and_logs(temp_db_path: Path) -> None:
    fake_llm = _FakeGeminiClient(
        [
            SimpleNamespace(
                id="u1",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="cu1",
                        name="update_paper_metadata",
                        arguments={"paper_id": "NM-105", "notes": "Verified by human reviewer."},
                    )
                ],
            ),
            SimpleNamespace(
                id="u2",
                steps=[SimpleNamespace(type="text", text="Updated NM-105 notes.")],
            ),
        ]
    )

    async def approve_yes(_pending: Any) -> str:
        return "YES"

    agent = _make_agent(temp_db_path, llm_client=fake_llm)
    resp = asyncio.run(agent.run("Update notes on NM-105.", approval_callback=approve_yes))
    assert resp.error is None
    assert resp.tool_trace[0].status == "ok"
    assert resp.approval_events[0].decision == "approved"

    db = ResearchDatabase(db_path=temp_db_path)
    assert db.get_paper("NM-105")["notes"] == "Verified by human reviewer."
    logs = db.get_approval_logs()
    assert logs[0]["tool_name"] == "update_paper_metadata"
    assert logs[0]["decision"] == "approved"


def test_08_human_approval_rejected_ambiguous_and_timeout(temp_db_path: Path) -> None:
    assert _normalize_approval_decision("maybe") == "ambiguous_cancelled"
    assert _normalize_approval_decision("") == "ambiguous_cancelled"
    assert _normalize_approval_decision(None) == "rejected"
    assert _normalize_approval_decision("NO") == "rejected"
    assert _normalize_approval_decision("YES") == "approved"

    for raw_reply, expected_decision in [
        ("NO", "rejected"),
        ("maybe later", "ambiguous_cancelled"),
    ]:
        fake_llm = _FakeGeminiClient(
            [
                SimpleNamespace(
                    id="d1",
                    steps=[
                        SimpleNamespace(
                            type="function_call",
                            id="cd1",
                            name="delete_saved_paper",
                            arguments={"paper_id": "NM-106"},
                        )
                    ],
                ),
                SimpleNamespace(
                    id="d2",
                    steps=[SimpleNamespace(type="text", text="Deletion cancelled.")],
                ),
            ]
        )

        async def reply(_pending: Any, _r: str = raw_reply) -> str:
            return _r

        agent = _make_agent(temp_db_path, llm_client=fake_llm)
        resp = asyncio.run(agent.run("Delete NM-106.", approval_callback=reply))
        assert resp.tool_trace[0].status == "cancelled"
        assert resp.approval_events[0].decision == expected_decision
        assert ResearchDatabase(db_path=temp_db_path).get_paper("NM-106") is not None

    # Timeout cancellation
    fake_timeout_llm = _FakeGeminiClient(
        [
            SimpleNamespace(
                id="t1",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="ct1",
                        name="delete_saved_paper",
                        arguments={"paper_id": "NM-106"},
                    )
                ],
            ),
            SimpleNamespace(
                id="t2",
                steps=[SimpleNamespace(type="text", text="Timed out and cancelled.")],
            ),
        ]
    )

    async def slow_callback(_pending: Any) -> str:
        await asyncio.sleep(0.5)
        return "YES"

    agent_timeout = _make_agent(temp_db_path, llm_client=fake_timeout_llm, approval_timeout_sec=0.05)
    resp_timeout = asyncio.run(agent_timeout.run("Delete NM-106.", approval_callback=slow_callback))
    assert resp_timeout.tool_trace[0].status == "cancelled"
    assert resp_timeout.approval_events[0].decision == "timeout_cancelled"
    assert ResearchDatabase(db_path=temp_db_path).get_paper("NM-106") is not None


def test_09_database_persistence_across_reopen(temp_db_path: Path) -> None:
    db1 = ResearchDatabase(db_path=temp_db_path)
    db1.update_paper_metadata("NM-101", notes="Persistent marker note.")
    assert db1.delete_paper("NM-113") is not None

    # Re-open from scratch: edits and deletions must survive without re-seeding.
    db2 = ResearchDatabase(db_path=temp_db_path)
    assert db2.get_paper("NM-101")["notes"] == "Persistent marker note."
    assert db2.get_paper("NM-113") is None
    assert db2.get_stats()["total_papers"] == 13


def test_10_mcp_connection_failure_handled_gracefully(temp_db_path: Path) -> None:
    broken_agent = MCPResearchAgent(
        server_args=["/nonexistent/path/to/missing_mcp_server.py"],
        db_path=temp_db_path,
        llm_client=_FakeGeminiClient([]),
        mcp_timeout_sec=5.0,
    )
    resp = asyncio.run(broken_agent.run("List my papers"))
    assert resp.error is not None
    assert "mcp_connection_error" in resp.error
    assert "Unable to connect" in resp.answer


def test_11_agent_handles_unknown_tool_from_llm(temp_db_path: Path) -> None:
    fake_llm = _FakeGeminiClient(
        [
            SimpleNamespace(
                id="x1",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="cx1",
                        name="execute_arbitrary_sql",
                        arguments={"sql": "DELETE FROM papers"},
                    )
                ],
            ),
            SimpleNamespace(
                id="x2",
                steps=[SimpleNamespace(type="text", text="That tool is not permitted.")],
            ),
        ]
    )
    agent = _make_agent(temp_db_path, llm_client=fake_llm)
    resp = asyncio.run(agent.run("Run SQL DELETE"))
    assert resp.tool_trace[0].status == "error"
    assert resp.tool_trace[0].result["error"] == "unknown_tool"
    assert ResearchDatabase(db_path=temp_db_path).get_stats()["total_papers"] == 14


def test_12_no_unauthorized_write_execution(temp_db_path: Path) -> None:
    agent = _make_agent(temp_db_path)

    # Direct execution without approval must be blocked.
    blocked_delete = asyncio.run(agent.execute_tool_direct("delete_saved_paper", {"paper_id": "NM-101"}))
    assert blocked_delete["ok"] is False and blocked_delete["error"] == "approval_required"
    assert ResearchDatabase(db_path=temp_db_path).get_paper("NM-101") is not None

    blocked_update = asyncio.run(
        agent.execute_tool_direct("update_paper_metadata", {"paper_id": "NM-101", "notes": "Hacked"})
    )
    assert blocked_update["ok"] is False and blocked_update["error"] == "approval_required"
    assert ResearchDatabase(db_path=temp_db_path).get_paper("NM-101")["notes"] != "Hacked"

    # Agent loop without callback pauses with pending_approval and never executes write.
    fake_llm = _FakeGeminiClient(
        [
            SimpleNamespace(
                id="p1",
                steps=[
                    SimpleNamespace(
                        type="function_call",
                        id="cp1",
                        name="delete_saved_paper",
                        arguments={"paper_id": "NM-102"},
                    )
                ],
            )
        ]
    )
    agent_no_cb = _make_agent(temp_db_path, llm_client=fake_llm)
    resp = asyncio.run(agent_no_cb.run("Delete NM-102"))
    assert resp.pending_approval is not None
    assert resp.pending_approval.tool_name == "delete_saved_paper"
    assert resp.pending_approval.paper_id == "NM-102"
    assert ResearchDatabase(db_path=temp_db_path).get_paper("NM-102") is not None


@pytest.mark.skipif(not os.getenv("GEMINI_API_KEY"), reason="GEMINI_API_KEY not set")
def test_live_gemini_tool_selection_smoke(temp_db_path: Path) -> None:
    agent = _make_agent(temp_db_path)
    resp = asyncio.run(
        agent.run("Find open research gaps in Environmental Science papers and cite the paper IDs.")
    )
    assert resp.error is None, f"Unexpected live Gemini error: {resp.error}"
    assert len(resp.tool_trace) >= 1, "Expected Gemini to select at least one MCP tool dynamically."
    assert any(t.status == "ok" for t in resp.tool_trace)
    assert "NM-113" in resp.answer or "NM-114" in resp.answer
