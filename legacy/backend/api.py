"""FastAPI entry point: uvicorn backend.api:app --host 127.0.0.1."""
from contextlib import asynccontextmanager
from dataclasses import asdict
import json
import os
from pathlib import Path
from typing import Literal

from fastapi import BackgroundTasks, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .builds import Builds
from .store import Conflict, Graph, Invalid, Missing, Part, Slot, STARTER, Store


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class ProjectInput(Input):
    title: str = Field(min_length=1, max_length=200)
    source: str = STARTER
    demo: bool = False


class ChildInput(Input):
    title: str = Field(min_length=1, max_length=200)
    unit_type: str = 'fragment'
    source: str = ''


class SlotInput(Input):
    child_version_id: str
    separator_after: str = ''


class VersionInput(Input):
    title: str = Field(min_length=1, max_length=200)
    kind: Literal['text', 'composite'] = 'text'
    source: str | None = None
    parents: list[str] = Field(default_factory=list)
    slots: list[SlotInput] = Field(default_factory=list)
    prefix: str = ''
    suffix: str = ''


class PartInput(Input):
    title: str = Field(min_length=1, max_length=200)
    start: int
    end: int


class DecomposeInput(Input):
    parts: list[PartInput]


class AdoptInput(Input):
    expected_head: str
    base_root: str
    slot_path: list[int]
    replacement: str


class Position(Input):
    x: float
    y: float


class Viewport(Position):
    zoom: float = Field(ge=0.1, le=4)


class LayoutInput(Input):
    positions: dict[str, Position]
    viewport: Viewport | None = None


class BuildInput(Input):
    root_version_id: str


def create_app(directory: Path | None = None, *, image: str | None = None, runner: str | None = None, serve_ui=False):
    directory = directory or Path(os.environ.get('EDITOR_DATA_DIR', 'data'))
    store = Store(directory / 'editor.sqlite3')
    builds = Builds(store, directory / 'builds', image, runner)
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        builds.reset_interrupted()
        yield

    app = FastAPI(title='Hierarchical LaTeX editor', lifespan=lifespan)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=['localhost', '127.0.0.1', '[::1]', 'testserver'])

    @app.middleware('http')
    async def local_writes(request: Request, call_next):
        origin = request.headers.get('origin')
        if request.method not in ('GET', 'HEAD', 'OPTIONS') and origin is not None:
            if origin != f"{request.url.scheme}://{request.headers.get('host')}":
                return JSONResponse(status_code=403, content={'detail': 'Cross-origin writes are not allowed.'})
        return await call_next(request)

    @app.exception_handler(Invalid)
    def domain_error(_: Request, error: Invalid):
        status = 404 if isinstance(error, Missing) else 409 if isinstance(error, Conflict) else 400
        return JSONResponse(status_code=status, content={'detail': str(error)})

    @app.get('/api/projects')
    def list_projects():
        with store.session() as db:
            return [dict(row) for row in db.execute('SELECT * FROM projects ORDER BY title, id')]

    @app.post('/api/projects', status_code=201)
    def create_project(body: ProjectInput):
        with store.session(write=True) as db:
            return Graph(db).create_project(body.title, body.source, demo=body.demo)

    @app.get('/api/projects/{id}')
    def get_project(id: str):
        with store.session() as db:
            return Graph(db).project(id)

    @app.get('/api/units/{id}/workspace')
    def workspace(id: str, version_id: str | None = None):
        with store.session() as db:
            return Graph(db).workspace(id, version_id)

    @app.post('/api/units/{id}/children', status_code=201)
    def create_child(id: str, body: ChildInput):
        with store.session(write=True) as db:
            return Graph(db).create_child(id, **body.model_dump())

    @app.post('/api/units/{id}/versions', status_code=201)
    def save_version(id: str, body: VersionInput):
        with store.session(write=True) as db:
            return Graph(db).save(id, **{**body.model_dump(), 'slots': [Slot(**s.model_dump()) for s in body.slots]})

    @app.post('/api/versions/{id}/decompose', status_code=201)
    def decompose(id: str, body: DecomposeInput):
        with store.session(write=True) as db:
            return Graph(db).decompose(id, [Part(**p.model_dump()) for p in body.parts])

    @app.get('/api/projects/{id}/source/{root}')
    def source(id: str, root: str):
        with store.session() as db:
            graph = Graph(db)
            graph.root_version(id, root)
            return asdict(graph.assemble(root, map_lines=True))

    @app.post('/api/projects/{id}/adopt')
    def adopt(id: str, body: AdoptInput):
        with store.session(write=True) as db:
            return Graph(db).adopt(id, **body.model_dump())

    @app.put('/api/workspaces/{id}/layout/{kind}')
    def save_layout(id: str, kind: Literal['composition', 'history'], body: LayoutInput):
        with store.session(write=True) as db:
            Graph(db).version(id)
            db.execute('INSERT INTO graph_layouts VALUES (?, ?, ?) ON CONFLICT (workspace_id, view_kind) DO UPDATE SET state = excluded.state',
                       (id, kind, body.model_dump_json()))
        return {'saved': True}

    @app.post('/api/projects/{id}/builds', status_code=202)
    def compile_pdf(id: str, body: BuildInput, tasks: BackgroundTasks):
        with store.session(write=True) as db:
            build_id, assembly = builds.enqueue(db, id, body.root_version_id)
        tasks.add_task(builds.run, build_id, assembly)
        return {'id': build_id}

    @app.get('/api/projects/{id}/builds/latest-success')
    def latest_pdf(id: str):
        with store.session() as db:
            Graph(db).project(id)
            row = db.execute("SELECT id, root_version_id FROM builds WHERE project_id = ? AND status = 'succeeded' ORDER BY rowid DESC LIMIT 1", (id,)).fetchone()
            return dict(row) if row else None

    @app.get('/api/builds/{id}')
    def get_build(id: str):
        with store.session() as db:
            record = Graph(db).one('SELECT * FROM builds WHERE id = ?', (id,), id)
            return {**record, 'diagnostics': json.loads(record['diagnostics'])}

    @app.get('/api/builds/{id}/pdf')
    def pdf(id: str):
        record = get_build(id)
        artifact = builds.directory / f"{record['id']}.pdf"
        if record['status'] != 'succeeded' or not artifact.is_file():
            raise Missing('PDF artifact is not available')
        return FileResponse(artifact, media_type='application/pdf')

    dist = Path(__file__).resolve().parents[1] / 'frontend' / 'dist'
    if serve_ui and dist.is_dir():
        app.mount('/', StaticFiles(directory=dist, html=True), name='frontend')
    return app


app = create_app(image=os.environ.get('EDITOR_TEX_IMAGE'), runner=os.environ.get('EDITOR_TEX_RUNNER'), serve_ui=True)
