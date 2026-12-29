"""NAROKA MIND — Streamlit UI for the MCP-Based Agentic Research Assistant.

Runs separately from the main React/Express NAROKA MIND web application and connects
exclusively to the isolated Python MCP server and SQLite research database.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Any

import streamlit as st

_THIS_DIR = Path(__file__).resolve().parent
_WORKSPACE_ROOT = _THIS_DIR.parent
if str(_WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(_WORKSPACE_ROOT))

from mcp_agent.agent import (  # noqa: E402
    DEFAULT_MODEL,
    AgentResponse,
    MCPResearchAgent,
    PendingApproval,
)
from mcp_agent.database import get_database  # noqa: E402

st.set_page_config(
    page_title="NAROKA MIND · MCP Research Assistant",
    page_icon="NM",
    layout="wide",
    initial_sidebar_state="expanded",
)

st.markdown(
    """
    <style>
    .stApp {
        background-color: #0e1116;
        color: #f3f1ec;
    }
    section[data-testid="stSidebar"] {
        background-color: #141923;
        border-right: 1px solid #262e3d;
    }
    .nm-brand {
        font-size: 1.55rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: #f5f2eb;
        margin-bottom: 0.1rem;
    }
    .nm-tagline {
        font-size: 0.88rem;
        color: #d4a359;
        letter-spacing: 0.03em;
        margin-bottom: 1rem;
    }
    .nm-approval-card {
        border: 1px solid #d97706;
        background-color: #231a0d;
        border-radius: 10px;
        padding: 1rem 1.15rem;
        margin: 0.75rem 0;
    }
    .nm-status-ok {
        color: #34d399;
        font-weight: 600;
        font-size: 0.85rem;
    }
    .nm-status-warn {
        color: #f59e0b;
        font-weight: 600;
        font-size: 0.85rem;
    }
    .nm-status-err {
        color: #f87171;
        font-weight: 600;
        font-size: 0.85rem;
    }
    </style>
    """,
    unsafe_allow_html=True,
)


def _run_async(coro: Any) -> Any:
    """Safely run an async coroutine from Streamlit's synchronous execution model."""
    return asyncio.run(coro)


def _get_agent() -> MCPResearchAgent:
    return MCPResearchAgent(model=DEFAULT_MODEL)


def _init_session_state() -> None:
    if "messages" not in st.session_state:
        st.session_state.messages = []
    if "discovered_tools" not in st.session_state:
        st.session_state.discovered_tools = None
    if "discovery_error" not in st.session_state:
        st.session_state.discovery_error = None
    if "pending_turn" not in st.session_state:
        st.session_state.pending_turn = None
    if "approval_decisions" not in st.session_state:
        st.session_state.approval_decisions = {}
    if "queued_prompt" not in st.session_state:
        st.session_state.queued_prompt = None


def _refresh_tools() -> None:
    agent = _get_agent()
    try:
        tools = _run_async(agent.discover_tools())
        st.session_state.discovered_tools = [asdict(t) for t in tools]
        st.session_state.discovery_error = None
    except Exception as exc:
        st.session_state.discovered_tools = []
        st.session_state.discovery_error = str(exc)


def _render_tool_trace(trace: list[dict[str, Any]], approval_events: list[dict[str, Any]] | None = None) -> None:
    if not trace and not approval_events:
        return
    count = len(trace)
    label = f"Tool execution trace ({count} call{'s' if count != 1 else ''})"
    with st.expander(label, expanded=False):
        for idx, step in enumerate(trace, start=1):
            status = step.get("status", "ok")
            badge = {
                "ok": "OK",
                "error": "ERROR",
                "cancelled": "CANCELLED",
                "approval_pending": "AWAITING APPROVAL",
                "blocked": "BLOCKED",
            }.get(status, status.upper())
            st.markdown(
                f"**{idx}. `{step.get('tool_name')}`** · `{badge}` · {step.get('latency_ms', 0)} ms  \n"
                f"_{step.get('purpose', '')}_"
            )
            st.caption("Arguments")
            st.code(json.dumps(step.get("arguments", {}), indent=2), language="json")
            st.caption("Result")
            st.code(json.dumps(step.get("result", {}), indent=2, ensure_ascii=False), language="json")
            if idx < count:
                st.divider()

        if approval_events:
            st.markdown("**Approval decisions recorded**")
            for evt in approval_events:
                st.caption(
                    f"`{evt.get('tool_name')}` on `{evt.get('paper_id')}` -> "
                    f"**{evt.get('decision', '').upper()}** ({evt.get('logged_at', '')})"
                )


def _execute_agent_turn(prompt: str, *, decisions: dict[str, Any] | None = None) -> None:
    agent = _get_agent()
    history = [
        {"role": m["role"], "content": m["content"]}
        for m in st.session_state.messages
        if m["role"] in ("user", "assistant")
    ]
    with st.spinner("Discovering MCP tools and reasoning..."):
        response: AgentResponse = _run_async(
            agent.run(
                prompt,
                chat_history=history,
                approval_decisions=decisions or st.session_state.approval_decisions,
                actor="streamlit_user",
            )
        )

    if response.discovered_tools:
        st.session_state.discovered_tools = [asdict(t) for t in response.discovered_tools]
        st.session_state.discovery_error = None

    trace_dicts = [asdict(item) for item in response.tool_trace]
    event_dicts = [asdict(evt) for evt in response.approval_events]

    if response.pending_approval is not None:
        st.session_state.pending_turn = {
            "prompt": prompt,
            "pending": asdict(response.pending_approval),
            "trace": trace_dicts,
            "approval_events": event_dicts,
            "answer": response.answer,
        }
        return

    st.session_state.pending_turn = None
    st.session_state.messages.append(
        {
            "role": "assistant",
            "content": response.answer,
            "tool_trace": trace_dicts,
            "approval_events": event_dicts,
            "error": response.error,
            "latency_ms": response.latency_ms,
        }
    )


def _render_pending_approval_dialog() -> None:
    pending_turn = st.session_state.pending_turn
    if not pending_turn:
        return

    pending: dict[str, Any] = pending_turn["pending"]
    record = pending.get("affected_record") or {}
    is_destructive = bool(pending.get("is_destructive"))

    st.markdown('<div class="nm-approval-card">', unsafe_allow_html=True)
    header = "Destructive Action — Human Approval Required" if is_destructive else "Library Update — Human Approval Required"
    st.markdown(f"### {header}")
    st.write(pending.get("summary", ""))

    col_meta, col_args = st.columns(2)
    with col_meta:
        st.caption("Affected Paper Record")
        st.markdown(
            f"**{record.get('paper_id', pending.get('paper_id'))}** — {record.get('title', 'Unknown')}  \n"
            f"Domain: {record.get('domain', '—')} · Year: {record.get('publication_year', '—')}  \n"
            f"Current notes: {record.get('notes') or '(empty)'}"
        )
    with col_args:
        st.caption(f"Proposed Tool Call: `{pending.get('tool_name')}`")
        st.code(json.dumps(pending.get("arguments", {}), indent=2), language="json")

    st.warning("Nothing will be modified unless you explicitly click **Approve (YES)**.")

    btn_yes, btn_no, _ = st.columns([1.4, 1.4, 3])
    action_key = pending["action_key"]
    with btn_yes:
        if st.button("Approve (YES)", type="primary", use_container_width=True, key=f"approve_{action_key}"):
            decisions = dict(st.session_state.approval_decisions)
            decisions[action_key] = "yes"
            st.session_state.approval_decisions = decisions
            _execute_agent_turn(pending_turn["prompt"], decisions=decisions)
            st.rerun()
    with btn_no:
        if st.button("Cancel (NO)", type="secondary", use_container_width=True, key=f"cancel_{action_key}"):
            decisions = dict(st.session_state.approval_decisions)
            decisions[action_key] = "no"
            st.session_state.approval_decisions = decisions
            _execute_agent_turn(pending_turn["prompt"], decisions=decisions)
            st.rerun()
    st.markdown("</div>", unsafe_allow_html=True)


def _render_sidebar() -> None:
    with st.sidebar:
        st.markdown('<div class="nm-brand">NAROKA MIND</div>', unsafe_allow_html=True)
        st.markdown('<div class="nm-tagline">MCP Research Assistant</div>', unsafe_allow_html=True)

        if st.button("Refresh MCP Discovery", use_container_width=True):
            _refresh_tools()

        tools = st.session_state.discovered_tools
        if st.session_state.discovery_error:
            st.markdown('<div class="nm-status-err">MCP Server: Disconnected</div>', unsafe_allow_html=True)
            st.caption(st.session_state.discovery_error)
        elif tools is None:
            st.markdown('<div class="nm-status-warn">MCP Server: Discovering...</div>', unsafe_allow_html=True)
        else:
            st.markdown(
                f'<div class="nm-status-ok">MCP Server: Connected ({len(tools)} tools)</div>',
                unsafe_allow_html=True,
            )

        st.divider()
        st.caption("Model & Runtime")
        st.markdown(f"- AI model: `{DEFAULT_MODEL}`")
        gemini_ready = bool(os.getenv("GEMINI_API_KEY", "").strip())
        st.markdown(f"- Gemini key: {'Configured' if gemini_ready else 'Missing in server env'}")

        try:
            db = get_database()
            stats = db.get_stats()
            st.markdown(
                f"- SQLite library: **{stats['total_papers']}** papers · **{stats['total_chunks']}** chunks"
            )
            with st.expander("Domains in SQLite", expanded=False):
                for domain, cnt in stats["domains"].items():
                    st.write(f"{domain}: {cnt}")
        except Exception as exc:
            st.caption(f"SQLite stats unavailable: {exc}")

        if tools:
            ro_tools = [t for t in tools if not t.get("requires_approval")]
            rw_tools = [t for t in tools if t.get("requires_approval")]
            with st.expander(f"Discovered Tools ({len(tools)})", expanded=False):
                st.caption(f"Read / Analysis ({len(ro_tools)})")
                for t in ro_tools:
                    st.write(f"- `{t['name']}`")
                st.caption(f"Approval Required ({len(rw_tools)})")
                for t in rw_tools:
                    st.write(f"- `{t['name']}` [YES/NO]")

        try:
            logs = get_database().get_approval_logs(limit=10)
            with st.expander(f"Approval Audit Log ({len(logs)})", expanded=False):
                if not logs:
                    st.caption("No approval decisions logged yet.")
                for entry in logs:
                    st.caption(
                        f"**{entry['decision'].upper()}** · `{entry['tool_name']}` · `{entry['paper_id']}`  \n"
                        f"{entry['created_at']}"
                    )
        except Exception:
            pass

        st.divider()
        if st.button("Reset Conversation", use_container_width=True):
            st.session_state.messages = []
            st.session_state.pending_turn = None
            st.session_state.approval_decisions = {}
            st.session_state.queued_prompt = None
            st.rerun()


def main() -> None:
    _init_session_state()

    if st.session_state.discovered_tools is None and st.session_state.discovery_error is None:
        _refresh_tools()

    _render_sidebar()

    st.markdown('<div class="nm-brand">NAROKA MIND</div>', unsafe_allow_html=True)
    st.markdown(
        '<div class="nm-tagline">Beyond Papers. Into Intelligence. — Modular MCP Agentic Assistant</div>',
        unsafe_allow_html=True,
    )

    if not st.session_state.messages and not st.session_state.pending_turn:
        st.info(
            "Ask a research question, compare papers, inspect open research gaps, or manage your "
            "isolated SQLite library. Any metadata update or deletion pauses for your explicit YES/NO approval."
        )
        c1, c2, c3 = st.columns(3)
        if c1.button("Find open gaps in Healthcare Research", use_container_width=True):
            st.session_state.queued_prompt = "What open research gaps exist in Healthcare Research papers?"
        if c2.button("Compare NM-101 and NM-102", use_container_width=True):
            st.session_state.queued_prompt = "Compare papers NM-101 and NM-102 across methodology, findings, and limitations."
        if c3.button("Show corpus trends by year", use_container_width=True):
            st.session_state.queued_prompt = "Identify publication and keyword trends across the entire research library."

    for msg in st.session_state.messages:
        with st.chat_message(msg["role"]):
            st.markdown(msg["content"])
            if msg.get("error"):
                st.warning(f"Diagnostic note: {msg['error']}")
            if msg["role"] == "assistant":
                _render_tool_trace(msg.get("tool_trace", []), msg.get("approval_events", []))

    if st.session_state.pending_turn is not None:
        _render_pending_approval_dialog()

    prompt = st.chat_input(
        "Ask about papers, topics, research gaps, citations, or saved library...",
        disabled=st.session_state.pending_turn is not None,
    )
    if not prompt and st.session_state.queued_prompt:
        prompt = st.session_state.queued_prompt
        st.session_state.queued_prompt = None

    if prompt:
        st.session_state.messages.append({"role": "user", "content": prompt})
        _execute_agent_turn(prompt)
        st.rerun()


if __name__ == "__main__":
    main()
