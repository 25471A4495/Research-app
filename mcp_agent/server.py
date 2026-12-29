"""NAROKA MIND MCP Server — exposes 13 modular research intelligence tools over MCP.

Supports stdio transport (default for MCP clients and the Streamlit agent) as well as
streamable-http for standalone network testing. Never prints debug output to stdout in
stdio mode so the JSON-RPC frame stream remains clean.
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

# Ensure package imports work whether launched from workspace root or inside mcp_agent/.
_THIS_DIR = Path(__file__).resolve().parent
_WORKSPACE_ROOT = _THIS_DIR.parent
if str(_WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(_WORKSPACE_ROOT))

from mcp.server.fastmcp import FastMCP  # noqa: E402

from mcp_agent.database import get_database  # noqa: E402
from mcp_agent.tools import (  # noqa: E402
    register_analysis_tools,
    register_library_tools,
    register_research_tools,
)

# Log exclusively to stderr so stdio transport stays uncorrupted.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [NAROKA-MCP] %(levelname)s %(message)s",
    stream=sys.stderr,
)
logger = logging.getLogger("naroka_mcp_server")


def create_server(
    *,
    name: str = "NAROKA MIND Research MCP Server",
    host: str = "127.0.0.1",
    port: int = 8765,
) -> FastMCP:
    """Build and configure the FastMCP server with all 13 research tools."""
    # Ensure isolated SQLite schema & idempotent seed exist before serving calls.
    db = get_database()
    stats = db.get_stats()
    logger.info(
        "Initialized isolated SQLite DB (%s papers, %s chunks) at %s",
        stats["total_papers"],
        stats["total_chunks"],
        stats["db_path"],
    )

    mcp = FastMCP(
        name=name,
        instructions=(
            "NAROKA MIND Research MCP Server provides structured access to synthetic "
            "academic research papers across 7 disciplines, page-level text chunks, "
            "synthesis/comparison/trend tools, and isolated library management. "
            "Tools update_paper_metadata and delete_saved_paper modify persistent "
            "data and require explicit human approval before execution."
        ),
        host=host,
        port=port,
    )

    register_research_tools(mcp)
    register_analysis_tools(mcp)
    register_library_tools(mcp)

    return mcp


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run the NAROKA MIND Model Context Protocol (MCP) server."
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "streamable-http", "sse"),
        default="stdio",
        help="MCP transport protocol (default: stdio).",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Bind host for HTTP transports (default: 127.0.0.1).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8765,
        help="Bind port for HTTP transports (default: 8765).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    server = create_server(host=args.host, port=args.port)
    logger.info("Starting NAROKA MIND MCP server (transport=%s)", args.transport)
    server.run(transport=args.transport)


if __name__ == "__main__":
    main()
