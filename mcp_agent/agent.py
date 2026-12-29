"""Dynamic MCP Client & Gemini Agent with explicit Human-in-the-Loop Approval Gate.

Key properties:
- Connects dynamically to the MCP server via stdio_client + ClientSession.
- Discovers tools at runtime with session.list_tools() (no hardcoded intent/keyword routing).
- Delegates tool selection entirely to Gemini (`gemini-helium`) via the google-genai Interactions API.
- Executes multi-step tool calls through session.call_tool().
- Enforces explicit human approval (YES/NO) in the agent execution layer for every
  destructive/write tool (both policy set and FastMCP destructiveHint annotation).
- Logs every approval decision in isolated SQLite approval_logs without sensitive info.
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from dotenv import load_dotenv
from google import genai
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client
from pydantic import ValidationError

from mcp_agent.database import get_database, resolve_db_path
from mcp_agent.tools.schemas import (
    APPROVAL_REQUIRED_TOOLS,
    PaperIdInput,
    UpdatePaperMetadataInput,
    format_validation_error,
)

# Load .env cleanly if present without overriding explicit runtime environment variables.
_WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(_WORKSPACE_ROOT / ".env", override=False)

DEFAULT_MODEL = os.getenv("MCP_GEMINI_MODEL", "gemini-helium")
DEFAULT_SERVER_SCRIPT = Path(__file__).resolve().parent / "server.py"
DEFAULT_MAX_STEPS = 6
DEFAULT_MCP_TIMEOUT_SEC = 25.0
DEFAULT_APPROVAL_TIMEOUT_SEC = 120.0

SYSTEM_INSTRUCTION = """You are NAROKA MIND's MCP-powered Agentic Research Assistant ("Beyond Papers. Into Intelligence.").

Your job is to answer research questions accurately by discovering and calling the available MCP tools dynamically.

Operating rules:
1. Always rely on MCP tool results for factual claims about papers, domains, topics, gaps, citations, trends, and library records. Do not fabricate paper IDs, titles, findings, or page numbers.
2. When a question requires multiple steps (e.g., searching for papers, then comparing them or reading page chunks), chain tool calls sequentially until you have complete evidence.
3. For library mutations (`update_paper_metadata`, `delete_saved_paper`), only invoke them when the user explicitly requests that modification or deletion. The execution layer will automatically ask the human for explicit YES/NO approval.
4. If a tool returns a validation error, missing paper, or cancellation notice, explain the situation clearly and helpfully to the user.
5. Cite paper IDs (e.g., NM-101) and page numbers/sections when retrieved from chunks.
6. Never claim to run arbitrary SQL, shell commands, or Python code.
7. Be concise, analytical, and well-structured.
"""


def _normalize_approval_decision(raw: Any) -> str:
    """Only explicit YES / approved authorizes execution; everything else cancels."""
    if raw is True:
        return "approved"
    if raw is False or raw is None:
        return "rejected"
    if isinstance(raw, str):
        cleaned = raw.strip().lower()
        if cleaned in {"yes", "y", "approve", "approved", "confirm", "confirmed"}:
            return "approved"
        if cleaned in {"no", "n", "reject", "rejected", "cancel", "cancelled", "deny", "denied"}:
            return "rejected"
        return "ambiguous_cancelled"
    return "ambiguous_cancelled"


def _make_action_key(tool_name: str, arguments: dict[str, Any]) -> str:
    """Deterministic digest used to match a user's approval decision to a specific call."""
    canonical = json.dumps({"tool": tool_name, "arguments": arguments}, sort_keys=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _sanitize_schema_for_gemini(schema: dict[str, Any] | None) -> dict[str, Any]:
    """Convert FastMCP Pydantic JSON schemas into Gemini-compatible function parameter schemas."""
    if not isinstance(schema, dict):
        return {"type": "object", "properties": {}}

    raw = copy.deepcopy(schema)
    defs = raw.pop("$defs", {})

    def _clean(node: Any) -> Any:
        if isinstance(node, list):
            return [_clean(item) for item in node]
        if not isinstance(node, dict):
            return node

        # Resolve local $ref entries if present.
        if "$ref" in node and isinstance(node["$ref"], str):
            ref_name = node["$ref"].rsplit("/", 1)[-1]
            if ref_name in defs:
                return _clean(copy.deepcopy(defs[ref_name]))

        # Collapse Pydantic nullable anyOf: [<type>, {"type": "null"}] -> <type> + nullable description.
        if "anyOf" in node and isinstance(node["anyOf"], list):
            non_null = [branch for branch in node["anyOf"] if not (isinstance(branch, dict) and branch.get("type") == "null")]
            if len(non_null) == 1:
                merged = _clean(non_null[0])
                if "description" in node and "description" not in merged:
                    merged["description"] = node["description"]
                return merged
            if non_null:
                node["anyOf"] = [_clean(b) for b in non_null]

        cleaned: dict[str, Any] = {}
        for key, value in node.items():
            if key in {"title", "$schema", "default", "additionalProperties"}:
                continue
            cleaned[key] = _clean(value)
        return cleaned

    result = _clean(raw)
    if not isinstance(result, dict):
        return {"type": "object", "properties": {}}
    result.setdefault("type", "object")
    result.setdefault("properties", {})
    return result


def mcp_tools_to_gemini_declarations(tools: list[Any]) -> list[dict[str, Any]]:
    """Transform dynamically discovered MCP Tool objects into Gemini Interactions API declarations."""
    declarations: list[dict[str, Any]] = []
    for tool in tools:
        name = getattr(tool, "name", "")
        if not name:
            continue
        description = (getattr(tool, "description", "") or "").strip()
        input_schema = getattr(tool, "inputSchema", None) or getattr(tool, "input_schema", None)
        declarations.append(
            {
                "type": "function",
                "name": name,
                "description": description or f"Execute MCP tool {name}.",
                "parameters": _sanitize_schema_for_gemini(input_schema),
            }
        )
    return declarations


def _extract_mcp_result_payload(call_result: Any) -> dict[str, Any]:
    """Safely parse FastMCP CallToolResult into a normalized dict."""
    structured = getattr(call_result, "structuredContent", None)
    if isinstance(structured, dict):
        # FastMCP wraps non-dict return values under 'result'; our tools return dicts directly.
        if "ok" in structured:
            return structured
        if "result" in structured and isinstance(structured["result"], dict):
            return structured["result"]
        return structured

    content = getattr(call_result, "content", None) or []
    text_parts: list[str] = []
    for block in content:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            text_parts.append(text)

    combined = "\n".join(text_parts).strip()
    is_error = bool(getattr(call_result, "isError", False))

    if combined:
        try:
            parsed = json.loads(combined)
            if isinstance(parsed, dict):
                return parsed
            return {"ok": not is_error, "result": parsed}
        except json.JSONDecodeError:
            return {
                "ok": not is_error,
                "error": "tool_error" if is_error else None,
                "message": combined,
            }

    return {
        "ok": not is_error,
        "error": "empty_response" if is_error else None,
        "message": "Tool returned no content." if is_error else "Completed.",
    }


def _summarize_tool_purpose(tool_name: str, arguments: dict[str, Any]) -> str:
    """Short user-facing reason summary (never exposes hidden chain-of-thought)."""
    pid = arguments.get("paper_id")
    pids = arguments.get("paper_ids")
    query = arguments.get("query")
    domain = arguments.get("domain")
    if pids:
        return f"Calling {tool_name} for papers {', '.join(str(x) for x in pids)}"
    if pid and query:
        return f"Calling {tool_name} on {pid} for '{query}'"
    if pid:
        return f"Calling {tool_name} for paper {pid}"
    if query and domain:
        return f"Calling {tool_name} in {domain} for '{query}'"
    if query:
        return f"Calling {tool_name} for '{query}'"
    if domain:
        return f"Calling {tool_name} filtered by {domain}"
    return f"Calling {tool_name}"


@dataclass
class DiscoveredToolInfo:
    name: str
    description: str
    requires_approval: bool
    read_only: bool
    parameters_schema: dict[str, Any]


@dataclass
class ToolTraceItem:
    tool_name: str
    arguments: dict[str, Any]
    purpose: str
    status: str  # "ok" | "error" | "approval_pending" | "cancelled" | "blocked"
    latency_ms: int
    result: dict[str, Any]


@dataclass
class PendingApproval:
    action_key: str
    tool_name: str
    paper_id: str
    arguments: dict[str, Any]
    summary: str
    affected_record: dict[str, Any] | None
    is_destructive: bool


@dataclass
class ApprovalEvent:
    action_key: str
    tool_name: str
    paper_id: str
    decision: str
    reason: str
    logged_at: str


@dataclass
class AgentResponse:
    answer: str
    tool_trace: list[ToolTraceItem] = field(default_factory=list)
    discovered_tools: list[DiscoveredToolInfo] = field(default_factory=list)
    approval_events: list[ApprovalEvent] = field(default_factory=list)
    pending_approval: PendingApproval | None = None
    error: str | None = None
    latency_ms: int = 0


ApprovalCallback = Callable[[PendingApproval], Awaitable[Any]]


def _is_tool_approval_required(tool_obj: Any, tool_name: str) -> bool:
    """Defense-in-depth check: policy set OR FastMCP destructiveHint annotation."""
    if tool_name in APPROVAL_REQUIRED_TOOLS:
        return True
    annotations = getattr(tool_obj, "annotations", None)
    if annotations is not None:
        destructive = getattr(annotations, "destructiveHint", False)
        read_only = getattr(annotations, "readOnlyHint", True)
        if destructive is True or read_only is False:
            return True
    return False


def _validate_write_arguments(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
    """Pre-validate write tool args before asking a human for approval."""
    try:
        if tool_name == "update_paper_metadata":
            UpdatePaperMetadataInput(**arguments)
        elif tool_name == "delete_saved_paper":
            PaperIdInput(**arguments)
    except ValidationError as exc:
        return format_validation_error(tool_name, exc)
    return None


def _build_approval_summary(tool_name: str, arguments: dict[str, Any], affected: dict[str, Any] | None) -> str:
    title = affected.get("title", "Unknown title") if affected else "Record not found"
    pid = str(arguments.get("paper_id", "")).upper()
    if tool_name == "delete_saved_paper":
        return f"Permanently delete paper {pid} ('{title}') and all of its indexed chunks from the isolated SQLite library."
    changes = {k: v for k, v in arguments.items() if k != "paper_id" and v is not None}
    formatted = ", ".join(f"{k}={v!r}" for k, v in changes.items())
    return f"Update metadata on paper {pid} ('{title}'): {formatted}."


def _build_interaction_response_steps(interaction: Any) -> tuple[list[dict[str, Any]], list[str]]:
    """Extract function calls and text segments from a Gemini Interactions API response."""
    function_calls: list[dict[str, Any]] = []
    text_parts: list[str] = []

    steps = getattr(interaction, "steps", None) or []
    for step in steps:
        step_type = getattr(step, "type", None) or (step.get("type") if isinstance(step, dict) else None)
        if step_type == "function_call":
            call_id = getattr(step, "id", None) or (step.get("id") if isinstance(step, dict) else "")
            name = getattr(step, "name", None) or (step.get("name") if isinstance(step, dict) else "")
            raw_args = getattr(step, "arguments", None)
            if raw_args is None and isinstance(step, dict):
                raw_args = step.get("arguments", {})
            if isinstance(raw_args, str):
                try:
                    args = json.loads(raw_args)
                except json.JSONDecodeError:
                    args = {"__raw__": raw_args}
            elif isinstance(raw_args, dict):
                args = raw_args
            else:
                args = {}
            function_calls.append({"id": str(call_id), "name": str(name), "arguments": args})
        elif step_type == "text":
            txt = getattr(step, "text", None) or (step.get("text") if isinstance(step, dict) else "")
            if txt:
                text_parts.append(str(txt))
        elif step_type == "model_output":
            content = getattr(step, "content", None)
            if content is None and isinstance(step, dict):
                content = step.get("content")
            if isinstance(content, str) and content.strip():
                text_parts.append(content.strip())
            elif isinstance(content, list):
                for block in content:
                    b_type = getattr(block, "type", None) or (block.get("type") if isinstance(block, dict) else None)
                    b_text = getattr(block, "text", None) or (block.get("text") if isinstance(block, dict) else None)
                    if b_text and (b_type in (None, "text")):
                        text_parts.append(str(b_text).strip())

    # google-genai 3.x Interactions API exposes the final assistant text on `output_text`.
    if not text_parts:
        output_text = getattr(interaction, "output_text", None)
        if isinstance(output_text, str) and output_text.strip():
            text_parts.append(output_text.strip())

    # Additional fallbacks if response exposes outputs/text directly.
    if not text_parts:
        outputs = getattr(interaction, "outputs", None) or []
        for out in outputs:
            txt = getattr(out, "text", None) or (out.get("text") if isinstance(out, dict) else None)
            if txt:
                text_parts.append(str(txt))
    if not text_parts:
        direct_text = getattr(interaction, "text", None)
        if isinstance(direct_text, str) and direct_text.strip():
            text_parts.append(direct_text.strip())

    return function_calls, text_parts


class MCPResearchAgent:
    """Dynamic MCP client + Gemini research agent with strict human approval gating."""

    def __init__(
        self,
        *,
        server_command: str | None = None,
        server_args: list[str] | None = None,
        server_env: dict[str, str] | None = None,
        db_path: str | Path | None = None,
        model: str = DEFAULT_MODEL,
        max_steps: int = DEFAULT_MAX_STEPS,
        mcp_timeout_sec: float = DEFAULT_MCP_TIMEOUT_SEC,
        approval_timeout_sec: float = DEFAULT_APPROVAL_TIMEOUT_SEC,
        llm_client: Any | None = None,
    ) -> None:
        self.server_command = server_command or sys.executable
        self.server_args = server_args if server_args is not None else [str(DEFAULT_SERVER_SCRIPT), "--transport", "stdio"]
        self.db_path = resolve_db_path(db_path)

        env = os.environ.copy()
        env["MCP_RESEARCH_DB_PATH"] = str(self.db_path)
        env["PYTHONUNBUFFERED"] = "1"
        if server_env:
            env.update(server_env)
        self.server_env = env

        self.model = model
        self.max_steps = max(1, min(int(max_steps), 10))
        self.mcp_timeout_sec = float(mcp_timeout_sec)
        self.approval_timeout_sec = float(approval_timeout_sec)
        self._llm_client = llm_client

    def _get_llm_client(self) -> Any:
        if self._llm_client is not None:
            return self._llm_client
        api_key = os.getenv("GEMINI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError(
                "GEMINI_API_KEY is not configured in the server environment. "
                "Set GEMINI_API_KEY to enable live AI tool selection."
            )
        self._llm_client = genai.Client(api_key=api_key)
        return self._llm_client

    def _server_params(self) -> StdioServerParameters:
        return StdioServerParameters(
            command=self.server_command,
            args=self.server_args,
            env=self.server_env,
        )

    async def discover_tools(self) -> list[DiscoveredToolInfo]:
        """Connect to the MCP server over stdio and dynamically discover all available tools."""
        async def _run() -> list[DiscoveredToolInfo]:
            async with stdio_client(self._server_params()) as (read_stream, write_stream):
                async with ClientSession(read_stream, write_stream) as session:
                    await session.initialize()
                    listed = await session.list_tools()
                    return [
                        DiscoveredToolInfo(
                            name=t.name,
                            description=(t.description or "").strip(),
                            requires_approval=_is_tool_approval_required(t, t.name),
                            read_only=not _is_tool_approval_required(t, t.name),
                            parameters_schema=_sanitize_schema_for_gemini(
                                getattr(t, "inputSchema", None) or getattr(t, "input_schema", None)
                            ),
                        )
                        for t in listed.tools
                    ]

        return await asyncio.wait_for(_run(), timeout=self.mcp_timeout_sec)

    async def _invoke_mcp_tool(
        self,
        session: ClientSession,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> dict[str, Any]:
        result = await asyncio.wait_for(
            session.call_tool(tool_name, arguments),
            timeout=self.mcp_timeout_sec,
        )
        return _extract_mcp_result_payload(result)

    def _log_approval_event(
        self,
        *,
        action_key: str,
        tool_name: str,
        paper_id: str,
        decision: str,
        reason: str,
        actor: str = "user",
    ) -> ApprovalEvent:
        db = get_database(self.db_path)
        entry = db.log_approval(
            tool_name=tool_name,
            paper_id=paper_id or "UNKNOWN",
            decision=decision,
            reason=reason,
            actor=actor,
        )
        return ApprovalEvent(
            action_key=action_key,
            tool_name=tool_name,
            paper_id=entry["paper_id"],
            decision=entry["decision"],
            reason=entry["reason"],
            logged_at=entry["created_at"],
        )

    async def execute_tool_direct(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        approval_decision: Any = None,
    ) -> dict[str, Any]:
        """Execute a single MCP tool directly with full safety & approval enforcement.

        Useful for automated verification tests and safe programmatic access.
        Write/destructive tools strictly refuse execution unless approval_decision is explicit YES.
        """
        async def _run() -> dict[str, Any]:
            async with stdio_client(self._server_params()) as (read_stream, write_stream):
                async with ClientSession(read_stream, write_stream) as session:
                    await session.initialize()
                    listed = await session.list_tools()
                    tool_map = {t.name: t for t in listed.tools}
                    if tool_name not in tool_map:
                        return {
                            "ok": False,
                            "error": "unknown_tool",
                            "message": f"Tool '{tool_name}' is not registered on the MCP server.",
                        }
                    if _is_tool_approval_required(tool_map[tool_name], tool_name):
                        validation_err = _validate_write_arguments(tool_name, arguments)
                        if validation_err is not None:
                            return validation_err
                        normalized = _normalize_approval_decision(approval_decision)
                        paper_id = str(arguments.get("paper_id", "UNKNOWN")).upper()
                        self._log_approval_event(
                            action_key=_make_action_key(tool_name, arguments),
                            tool_name=tool_name,
                            paper_id=paper_id,
                            decision=normalized,
                            reason=f"Direct execution gate: {normalized}",
                        )
                        if normalized != "approved":
                            return {
                                "ok": False,
                                "error": "approval_required",
                                "decision": normalized,
                                "message": (
                                    f"Blocked '{tool_name}' on {paper_id}: explicit human approval "
                                    f"(YES) is required. Recorded decision: {normalized}."
                                ),
                            }
                    return await self._invoke_mcp_tool(session, tool_name, arguments)

        try:
            return await asyncio.wait_for(_run(), timeout=self.mcp_timeout_sec)
        except Exception as exc:
            return {
                "ok": False,
                "error": "mcp_connection_error",
                "message": f"Could not communicate with the MCP server: {exc}",
            }

    async def run(
        self,
        user_query: str,
        *,
        chat_history: list[dict[str, str]] | None = None,
        approval_callback: ApprovalCallback | None = None,
        approval_decisions: dict[str, Any] | None = None,
        actor: str = "user",
    ) -> AgentResponse:
        """Process a user prompt using dynamic MCP discovery and Gemini tool selection."""
        started = time.perf_counter()
        query = (user_query or "").strip()
        if not query:
            return AgentResponse(
                answer="Please enter a research question or library request.",
                error="empty_query",
            )

        tool_trace: list[ToolTraceItem] = []
        approval_events: list[ApprovalEvent] = []
        discovered_info: list[DiscoveredToolInfo] = []
        decisions_map = approval_decisions or {}

        # Build concise contextual prompt when conversation history is supplied.
        prompt_parts: list[str] = []
        if chat_history:
            recent = chat_history[-6:]
            history_lines = []
            for turn in recent:
                role = "User" if turn.get("role") == "user" else "Assistant"
                content = str(turn.get("content", "")).strip()
                if content:
                    history_lines.append(f"{role}: {content[:500]}")
            if history_lines:
                prompt_parts.append("Recent conversation context:\n" + "\n".join(history_lines))
        prompt_parts.append(f"Current user request:\n{query}")
        initial_prompt = "\n\n".join(prompt_parts)

        try:
            llm_client = self._get_llm_client()
        except Exception as exc:
            return AgentResponse(
                answer="AI assistant is currently unavailable because the Gemini API key is not configured on the server.",
                error=str(exc),
                latency_ms=int((time.perf_counter() - started) * 1000),
            )

        try:
            async with stdio_client(self._server_params()) as (read_stream, write_stream):
                async with ClientSession(read_stream, write_stream) as session:
                    await asyncio.wait_for(session.initialize(), timeout=self.mcp_timeout_sec)
                    listed = await asyncio.wait_for(session.list_tools(), timeout=self.mcp_timeout_sec)
                    tool_map = {t.name: t for t in listed.tools}
                    discovered_info = [
                        DiscoveredToolInfo(
                            name=t.name,
                            description=(t.description or "").strip(),
                            requires_approval=_is_tool_approval_required(t, t.name),
                            read_only=not _is_tool_approval_required(t, t.name),
                            parameters_schema=_sanitize_schema_for_gemini(
                                getattr(t, "inputSchema", None) or getattr(t, "input_schema", None)
                            ),
                        )
                        for t in listed.tools
                    ]
                    gemini_tools = mcp_tools_to_gemini_declarations(listed.tools)

                    previous_interaction_id: str | None = None
                    next_input: Any = initial_prompt
                    final_answer_parts: list[str] = []

                    for _step in range(self.max_steps):
                        create_kwargs: dict[str, Any] = {
                            "model": self.model,
                            "input": next_input,
                            "system_instruction": SYSTEM_INSTRUCTION,
                            "tools": gemini_tools,
                        }
                        if previous_interaction_id:
                            create_kwargs["previous_interaction_id"] = previous_interaction_id

                        try:
                            interaction = await asyncio.to_thread(
                                llm_client.interactions.create,
                                **create_kwargs,
                            )
                        except Exception as exc:
                            return AgentResponse(
                                answer=(
                                    "I encountered an error while contacting the AI reasoning model. "
                                    "Please try again shortly."
                                ),
                                tool_trace=tool_trace,
                                discovered_tools=discovered_info,
                                approval_events=approval_events,
                                error=f"llm_error: {exc}",
                                latency_ms=int((time.perf_counter() - started) * 1000),
                            )

                        previous_interaction_id = getattr(interaction, "id", None)
                        function_calls, text_parts = _build_interaction_response_steps(interaction)

                        if not function_calls:
                            final_answer_parts = text_parts
                            break

                        function_results: list[dict[str, Any]] = []
                        for call in function_calls:
                            call_id = call["id"]
                            tool_name = call["name"]
                            arguments = call["arguments"] if isinstance(call["arguments"], dict) else {}
                            call_started = time.perf_counter()
                            purpose = _summarize_tool_purpose(tool_name, arguments)

                            # Guard against unknown/hallucinated tool names.
                            if tool_name not in tool_map:
                                err_payload = {
                                    "ok": False,
                                    "error": "unknown_tool",
                                    "message": f"Tool '{tool_name}' is not available on this MCP server.",
                                }
                                tool_trace.append(
                                    ToolTraceItem(
                                        tool_name=tool_name,
                                        arguments=arguments,
                                        purpose=purpose,
                                        status="error",
                                        latency_ms=int((time.perf_counter() - call_started) * 1000),
                                        result=err_payload,
                                    )
                                )
                                function_results.append(
                                    {
                                        "type": "function_result",
                                        "call_id": call_id,
                                        "name": tool_name,
                                        "result": json.dumps(err_payload),
                                    }
                                )
                                continue

                            # Enforce Human Approval Gate for all write/destructive tools.
                            if _is_tool_approval_required(tool_map[tool_name], tool_name):
                                validation_err = _validate_write_arguments(tool_name, arguments)
                                if validation_err is not None:
                                    tool_trace.append(
                                        ToolTraceItem(
                                            tool_name=tool_name,
                                            arguments=arguments,
                                            purpose=purpose,
                                            status="error",
                                            latency_ms=int((time.perf_counter() - call_started) * 1000),
                                            result=validation_err,
                                        )
                                    )
                                    function_results.append(
                                        {
                                            "type": "function_result",
                                            "call_id": call_id,
                                            "name": tool_name,
                                            "result": json.dumps(validation_err),
                                        }
                                    )
                                    continue

                                paper_id = str(arguments.get("paper_id", "")).upper()
                                affected_record: dict[str, Any] | None = None
                                if "get_saved_paper" in tool_map and paper_id:
                                    preview = await self._invoke_mcp_tool(
                                        session, "get_saved_paper", {"paper_id": paper_id}
                                    )
                                    if preview.get("ok") and isinstance(preview.get("paper"), dict):
                                        affected_record = preview["paper"]

                                if affected_record is None:
                                    not_found = {
                                        "ok": False,
                                        "error": "not_found",
                                        "message": f"Paper '{paper_id}' was not found; no approval needed.",
                                    }
                                    tool_trace.append(
                                        ToolTraceItem(
                                            tool_name=tool_name,
                                            arguments=arguments,
                                            purpose=purpose,
                                            status="error",
                                            latency_ms=int((time.perf_counter() - call_started) * 1000),
                                            result=not_found,
                                        )
                                    )
                                    function_results.append(
                                        {
                                            "type": "function_result",
                                            "call_id": call_id,
                                            "name": tool_name,
                                            "result": json.dumps(not_found),
                                        }
                                    )
                                    continue

                                action_key = _make_action_key(tool_name, arguments)
                                pending = PendingApproval(
                                    action_key=action_key,
                                    tool_name=tool_name,
                                    paper_id=paper_id,
                                    arguments=arguments,
                                    summary=_build_approval_summary(tool_name, arguments, affected_record),
                                    affected_record=affected_record,
                                    is_destructive=(tool_name == "delete_saved_paper"),
                                )

                                # Check pre-supplied decisions map first (used by Streamlit resume).
                                if action_key in decisions_map:
                                    raw_decision = decisions_map[action_key]
                                    decision = _normalize_approval_decision(raw_decision)
                                elif approval_callback is not None:
                                    try:
                                        raw_decision = await asyncio.wait_for(
                                            approval_callback(pending),
                                            timeout=self.approval_timeout_sec,
                                        )
                                        decision = _normalize_approval_decision(raw_decision)
                                    except asyncio.TimeoutError:
                                        decision = "timeout_cancelled"
                                    except Exception:
                                        decision = "error_cancelled"
                                else:
                                    # Pause cleanly so UI can render explicit YES/NO approval controls.
                                    tool_trace.append(
                                        ToolTraceItem(
                                            tool_name=tool_name,
                                            arguments=arguments,
                                            purpose=purpose,
                                            status="approval_pending",
                                            latency_ms=int((time.perf_counter() - call_started) * 1000),
                                            result={
                                                "ok": False,
                                                "status": "approval_pending",
                                                "message": "Waiting for explicit human YES/NO approval.",
                                            },
                                        )
                                    )
                                    return AgentResponse(
                                        answer=(
                                            f"Approval required before executing `{tool_name}` on **{paper_id}**. "
                                            "Please review the affected record and choose **Approve (YES)** or **Cancel (NO)**."
                                        ),
                                        tool_trace=tool_trace,
                                        discovered_tools=discovered_info,
                                        approval_events=approval_events,
                                        pending_approval=pending,
                                        latency_ms=int((time.perf_counter() - started) * 1000),
                                    )

                                event = self._log_approval_event(
                                    action_key=action_key,
                                    tool_name=tool_name,
                                    paper_id=paper_id,
                                    decision=decision,
                                    reason=(
                                        "User explicitly approved action"
                                        if decision == "approved"
                                        else f"Action cancelled ({decision})"
                                    ),
                                    actor=actor,
                                )
                                approval_events.append(event)

                                if decision != "approved":
                                    cancel_payload = {
                                        "ok": False,
                                        "status": "cancelled",
                                        "decision": decision,
                                        "message": (
                                            f"The action '{tool_name}' on {paper_id} was cancelled "
                                            f"({decision}). No data was modified."
                                        ),
                                    }
                                    tool_trace.append(
                                        ToolTraceItem(
                                            tool_name=tool_name,
                                            arguments=arguments,
                                            purpose=purpose,
                                            status="cancelled",
                                            latency_ms=int((time.perf_counter() - call_started) * 1000),
                                            result=cancel_payload,
                                        )
                                    )
                                    function_results.append(
                                        {
                                            "type": "function_result",
                                            "call_id": call_id,
                                            "name": tool_name,
                                            "result": json.dumps(cancel_payload),
                                        }
                                    )
                                    continue

                            # Execute MCP tool via dynamic session.call_tool().
                            try:
                                result_payload = await self._invoke_mcp_tool(session, tool_name, arguments)
                                status = "ok" if result_payload.get("ok", True) else "error"
                            except asyncio.TimeoutError:
                                result_payload = {
                                    "ok": False,
                                    "error": "timeout",
                                    "message": f"Tool '{tool_name}' timed out after {self.mcp_timeout_sec:.0f}s.",
                                }
                                status = "error"
                            except Exception as exc:
                                result_payload = {
                                    "ok": False,
                                    "error": "tool_execution_error",
                                    "message": f"Tool '{tool_name}' failed: {exc}",
                                }
                                status = "error"

                            tool_trace.append(
                                ToolTraceItem(
                                    tool_name=tool_name,
                                    arguments=arguments,
                                    purpose=purpose,
                                    status=status,
                                    latency_ms=int((time.perf_counter() - call_started) * 1000),
                                    result=result_payload,
                                )
                            )
                            function_results.append(
                                {
                                    "type": "function_result",
                                    "call_id": call_id,
                                    "name": tool_name,
                                    "result": json.dumps(result_payload, ensure_ascii=False),
                                }
                            )

                        next_input = function_results

                    answer_text = "\n\n".join(final_answer_parts).strip()
                    if not answer_text:
                        answer_text = (
                            "Completed tool execution, though the reasoning step limit was reached "
                            "before generating a final narrative summary. Please inspect the tool trace below."
                        )

                    return AgentResponse(
                        answer=answer_text,
                        tool_trace=tool_trace,
                        discovered_tools=discovered_info,
                        approval_events=approval_events,
                        latency_ms=int((time.perf_counter() - started) * 1000),
                    )
        except asyncio.TimeoutError:
            return AgentResponse(
                answer="The MCP server timed out while initializing or executing a tool. Please try again.",
                tool_trace=tool_trace,
                discovered_tools=discovered_info,
                approval_events=approval_events,
                error="mcp_timeout",
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
        except Exception as exc:
            return AgentResponse(
                answer=(
                    "Unable to connect to the NAROKA MIND MCP server. "
                    "Verify the Python MCP environment and server script path."
                ),
                tool_trace=tool_trace,
                discovered_tools=discovered_info,
                approval_events=approval_events,
                error=f"mcp_connection_error: {exc}",
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
