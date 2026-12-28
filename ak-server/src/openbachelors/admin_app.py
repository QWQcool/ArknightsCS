"""Standalone port-isolated FastAPI app for Admin API & Web GM (127.0.0.1:8444).

Never mounted onto openbachelors.app:app (game server on :8443).
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
import re
import sys

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

from .admin.director_router import router as director_router
from .admin.gameplay_router import router as gameplay_router
from .admin.mod_router import router as mod_router
from .admin.router import router as admin_router
from .admin.studio_router import router as studio_router
from .admin.workshop_router import router as workshop_router
from .const.filepath import CONFIG_JSON
from .util.const_json_loader import const_json_loader
from .util.db_manager import IS_DB_READY, clear_db_pool, get_db_conn_or_pool
from .util.helper import is_app_frozen

WEB_GM_DIR = Path(__file__).resolve().parents[2] / "web-gm"
_JS_MODULE_RE = re.compile(r"^[A-Za-z0-9_.-]+\.js$")


@asynccontextmanager
async def lifespan(app: FastAPI):
    pool = None
    if IS_DB_READY:
        pool = get_db_conn_or_pool()
        await pool.open()

    yield

    if IS_DB_READY and pool is not None:
        await pool.close()
        clear_db_pool()


app = FastAPI(
    title="ArknightsCS Admin & Web GM",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(admin_router)
app.include_router(gameplay_router)
app.include_router(workshop_router)
app.include_router(mod_router)
app.include_router(studio_router)
app.include_router(director_router)


def _serve_web_gm_file(filename: str, media_type: str | None = None) -> FileResponse:
    target = WEB_GM_DIR / filename
    if not target.is_file():
        raise HTTPException(status_code=404, detail=f"Web GM asset not found: {filename}")
    return FileResponse(target, media_type=media_type)


@app.get("/", include_in_schema=False)
async def web_gm_index():
    return _serve_web_gm_file("index.html", "text/html; charset=utf-8")


@app.get("/style.css", include_in_schema=False)
async def web_gm_css():
    return _serve_web_gm_file("style.css", "text/css; charset=utf-8")


@app.get("/app.js", include_in_schema=False)
async def web_gm_js():
    return _serve_web_gm_file("app.js", "application/javascript; charset=utf-8")


@app.get("/js/{filename}", include_in_schema=False)
async def web_gm_js_module(filename: str):
    if not _JS_MODULE_RE.fullmatch(filename) or ".." in filename:
        raise HTTPException(status_code=400, detail=f"Invalid JS module filename: {filename}")
    js_dir = (WEB_GM_DIR / "js").resolve()
    target = (js_dir / filename).resolve()
    if target.parent != js_dir or not target.is_file():
        raise HTTPException(status_code=404, detail=f"Web GM JS module not found: {filename}")
    return FileResponse(target, media_type="application/javascript; charset=utf-8")


if WEB_GM_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(WEB_GM_DIR)), name="web_gm_assets")


def main():
    cfg = const_json_loader[CONFIG_JSON].copy()
    host = str(cfg.get("admin_host") or "127.0.0.1")
    port = int(cfg.get("admin_port") or 8444)

    if is_app_frozen():
        config = uvicorn.Config("openbachelors.admin_app:app", host=host, port=port)
        server = uvicorn.Server(config)
        asyncio.run(server.serve())
    else:
        uvicorn.run(
            "openbachelors.admin_app:app",
            host=host,
            port=port,
            reload=False,
        )


if __name__ == "__main__":
    main()
