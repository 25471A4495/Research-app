# NAROKA MIND — Modular MCP-Based Agentic Research Assistant

An isolated, production-oriented **Model Context Protocol (MCP)** subsystem added alongside NAROKA MIND without modifying the existing React/Express web application, Firebase authentication, PostgreSQL database, or RAG pipeline.

---

## Architecture

```text
mcp_agent/
├── server.py                     # FastMCP server exposing 13 tools (stdio / streamable-http)
├── agent.py                      # Dynamic MCP client + Gemini (`gemini-helium`) agent + approval gate
├── app.py                        # Streamlit chat UI with tool traces & YES/NO approval dialog
├── requirements.txt              # Isolated Python dependencies (`mcp<2`, pydantic, streamlit, google-genai)
├── data/
│   └── sample_research_data.json # 14 synthetic papers across 7 disciplines (zero real PII)
├── database/
│   ├── db.py                     # Thread-safe parameterized SQLite repository + approval_logs
│   └── research.db               # Isolated SQLite database (auto-seeded once)
├── tools/
│   ├── schemas.py                # Pydantic v2 validation schemas
│   ├── research_tools.py         # 5 read-only discovery & chunk retrieval tools
│   ├── analysis_tools.py         # 4 read-only synthesis, comparison, methodology & trend tools
│   └── library_tools.py          # 2 read-only + 2 approval-gated write library tools
└── tests/
    └── test_mcp_agent.py         # 12+ automated pytest scenarios
```

### Data & Security Isolation
- Uses an isolated SQLite database (`mcp_agent/database/research.db`, overrideable via `MCP_RESEARCH_DB_PATH`). Never touches the main PostgreSQL database.
- All database access is strictly parameterized — **zero arbitrary SQL or Python execution**.
- Tool discovery runs dynamically via MCP `session.list_tools()` — **zero hardcoded keyword/intent routing**.
- Mutating tools (`update_paper_metadata`, `delete_saved_paper`) are gated in **both** the FastMCP annotations (`destructiveHint=True`) and the agent execution layer. Only explicit `YES` approval allows execution; `NO`, timeout, silence, or ambiguous responses cancel safely and record an audit row in `approval_logs` without sensitive data.

---

## Registered MCP Tools (13 Total)

### Research Discovery Tools (`tools/research_tools.py`)
| Tool | Approval | Purpose |
| --- | --- | --- |
| `search_research_papers` | Read-only | Search papers by keyword, domain, and year range |
| `get_paper_details` | Read-only | Retrieve full structured metadata and chunk summary for one paper |
| `search_research_topics` | Read-only | Rank indexed topics/keywords with paper counts and domains |
| `find_research_gaps` | Read-only | Discover documented research gaps and limitations |
| `retrieve_paper_chunks` | Read-only | Retrieve page-level grounded passages for citations |

### Research Analysis Tools (`tools/analysis_tools.py`)
| Tool | Approval | Purpose |
| --- | --- | --- |
| `summarize_research_paper` | Read-only | Build structured summary with methodology, findings, gaps, and citations |
| `compare_research_papers` | Read-only | Compare 2–5 papers side by side with shared keywords |
| `extract_research_methodology` | Read-only | Extract methodology text, limitations, and supporting passages |
| `identify_research_trends` | Read-only | Analyze year distribution, domains, and recurring keywords |

### Library Management Tools (`tools/library_tools.py`)
| Tool | Approval | Purpose |
| --- | --- | --- |
| `list_saved_papers` | Read-only | Browse saved papers in the isolated SQLite library |
| `get_saved_paper` | Read-only | Inspect a single saved paper record |
| `update_paper_metadata` | **YES / NO Required** | Update title, domain, keywords, notes, or saved flag |
| `delete_saved_paper` | **YES / NO Required** | Permanently delete a paper and its chunks |

---

## Installation

```bash
python3 -m venv mcp_agent/.venv
source mcp_agent/.venv/bin/activate
pip install "mcp<2" -r mcp_agent/requirements.txt
```

Set the required server-side environment variable (never expose this in frontend code):

```bash
export GEMINI_API_KEY="your-gemini-api-key"
# Optional overrides:
# export MCP_GEMINI_MODEL="gemini-helium"
# export MCP_RESEARCH_DB_PATH="/custom/path/research.db"
```

---

## Running Separately

### 1. Standalone MCP Server
For stdio MCP clients:
```bash
mcp_agent/.venv/bin/python mcp_agent/server.py --transport stdio
```

For standalone HTTP testing (`streamable-http`):
```bash
mcp_agent/.venv/bin/python mcp_agent/server.py --transport streamable-http --host 127.0.0.1 --port 8765
```

### 2. Streamlit Research Assistant UI
```bash
mcp_agent/.venv/bin/streamlit run mcp_agent/app.py --server.port 8501
```
The Streamlit client spawns the MCP server over `stdio`, dynamically discovers all 13 tools, shows live tool execution traces, and pauses on an explicit **Approve (YES) / Cancel (NO)** dialog before any metadata update or deletion.

---

## Automated Testing

```bash
mcp_agent/.venv/bin/pytest mcp_agent/tests/test_mcp_agent.py -v
```

---

## Known Limitations
- Sample corpus contains 14 synthetic papers (`NM-101`–`NM-114`) with lexical/token scoring rather than vector embeddings, keeping it fast and completely isolated from the main app's PostgreSQL/pgvector database.
- Each Streamlit turn opens a clean stdio MCP session to guarantee isolation and avoid lingering subprocess locks across Streamlit reruns.
- Live AI tool-selection tests require `GEMINI_API_KEY` in the server environment (offline deterministic tests still verify orchestration, multi-step chaining, validation, and approval gating).
