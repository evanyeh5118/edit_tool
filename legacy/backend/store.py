"""SQLite domain services. All mutations go through explicit write transactions."""
from contextlib import contextmanager
from dataclasses import dataclass
import json
from pathlib import Path
import sqlite3
from uuid import uuid4


STARTER = '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\n\nWrite your paper here.\n\\end{document}\n'


class Invalid(ValueError):
    pass


class Missing(Invalid):
    pass


class Conflict(Invalid):
    pass


@dataclass(frozen=True)
class Slot:
    child_version_id: str
    separator_after: str = ''


@dataclass(frozen=True)
class Part:
    title: str
    start: int
    end: int


@dataclass(frozen=True)
class Assembly:
    source: str
    line_map: list[dict]


class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.session(write=True) as db:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            if version == 0:
                migration = Path(__file__).with_name('migrations') / '001.sql'
                # This migration contains only simple SQL statements (no trigger bodies).
                for statement in migration.read_text().split(';'):
                    if statement.strip():
                        db.execute(statement)
            elif version != 1:
                raise RuntimeError(f'Unsupported schema version: {version}')

    @contextmanager
    def session(self, *, write=False):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        try:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys = ON')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()


class Graph:
    """Operates within the caller's transaction."""
    def __init__(self, db: sqlite3.Connection):
        self.db = db

    def one(self, sql, args, label):
        row = self.db.execute(sql, args).fetchone()
        if row is None:
            raise Missing(f'Not found: {label}')
        return dict(row)

    def project(self, id):
        return self.one('SELECT * FROM projects WHERE id = ?', (id,), id)

    def unit(self, id):
        return self.one('SELECT * FROM writing_units WHERE id = ?', (id,), id)

    def version(self, id):
        return self.one('SELECT * FROM writing_versions WHERE id = ?', (id,), id)

    def slots(self, id):
        return [Slot(*row) for row in self.db.execute(
            'SELECT child_version_id, separator_after FROM composition_items '
            'WHERE composite_version_id = ? ORDER BY position', (id,))]

    def _unit(self, project, parent, title, unit_type):
        id = uuid4().hex
        if not title.strip() or not unit_type.strip():
            raise Invalid('Unit title and type must not be blank')
        if parent is not None and self.unit(parent)['project_id'] != project:
            raise Invalid('Parent must belong to the same project')
        self.db.execute('INSERT INTO writing_units VALUES (?, ?, ?, ?, ?)', (id, project, parent, title.strip(), unit_type))
        return id

    def create_project(self, title, source=STARTER, *, demo=False):
        id = uuid4().hex
        self.db.execute('INSERT INTO projects(id, title) VALUES (?, ?)', (id, title.strip()))
        root = self._unit(id, None, title, 'manuscript')
        if demo:
            intro = self.create_child(root, 'Introduction', 'section', '\\section{Introduction}\n\nWriting is iterative.\n\nWe need reproducible drafts.\n')
            src = intro['latex_source']
            start = src.index('Writing')
            gap = src.index('We need')
            intro = self.decompose(intro['id'], [Part('Motivation', start, start + len('Writing is iterative.')), Part('Research gap', gap, len(src))])
            methods = self.create_child(root, 'Methodology', 'section', '\\section{Methodology}\n\nWe preserve writing history.\n')
            v = self.save(root, title='Initial manuscript', kind='composite', slots=[Slot(intro['id'], '\n'), Slot(methods['id'])], prefix='\\documentclass{article}\n\\begin{document}\n', suffix='\\end{document}\n')
        else:
            v = self.save(root, title='Initial manuscript', source=source)
        self.db.execute('UPDATE projects SET root_unit_id = ?, head_root_version_id = ? WHERE id = ?', (root, v['id'], id))
        return self.project(id)

    def create_child(self, parent, title, unit_type, source):
        unit = self._unit(self.unit(parent)['project_id'], parent, title, unit_type)
        return self.save(unit, title=title, source=source)

    def save(self, unit_id, *, title, kind='text', source=None, parents=(), slots=(), prefix='', suffix='', operation=None):
        unit = self.unit(unit_id)
        if not title.strip():
            raise Invalid('Version title must not be blank')
        if len(set(parents)) != len(parents):
            raise Invalid('Evolution parents must be distinct')
        for parent in parents:
            if self.version(parent)['unit_id'] != unit_id:
                raise Invalid(f'Evolution parent {parent} is not a version of this unit')
        ordinal = self.db.execute('SELECT COALESCE(MAX(ordinal), 0) + 1 FROM writing_versions WHERE unit_id = ?', (unit_id,)).fetchone()[0]
        if ordinal > 1 and not parents:
            raise Invalid('A new version of an existing unit needs an evolution parent')
        if kind == 'text' and (source is None or slots or prefix or suffix):
            raise Invalid('Text versions require source and cannot have slots or wrappers')
        if kind == 'composite':
            if source is not None:
                raise Invalid('Composite versions cannot have atomic source')
            for slot in slots:
                child = self.unit(self.version(slot.child_version_id)['unit_id'])
                if child['project_id'] != unit['project_id'] or child['parent_unit_id'] != unit_id or child['id'] == unit_id:
                    raise Invalid(f'Slot {slot.child_version_id} must reference a direct child of this unit')
        elif kind != 'text':
            raise Invalid(f'Unknown version kind: {kind}')
        id = uuid4().hex
        operation = operation or ('merge' if len(parents) > 1 else 'branch' if parents else 'initial')
        self.db.execute('INSERT INTO writing_versions(id, unit_id, ordinal, title, kind, latex_source, wrapper_prefix, wrapper_suffix, operation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        (id, unit_id, ordinal, title.strip(), kind, source, prefix, suffix, operation))
        self.db.executemany('INSERT INTO evolution_edges VALUES (?, ?)', [(id, p) for p in parents])
        self.db.executemany('INSERT INTO composition_items VALUES (?, ?, ?, ?)', [(id, i, s.child_version_id, s.separator_after) for i, s in enumerate(slots)])
        return self.version(id)

    def decompose(self, id, parts):
        old = self.version(id)
        if old['kind'] != 'text' or not parts:
            raise Invalid('Select at least one range in a text version')
        source = old['latex_source']
        end = 0
        for part in parts:
            if not (end <= part.start < part.end <= len(source)) or not part.title.strip():
                raise Invalid('Ranges must be named, nonempty, ordered, and non-overlapping')
            end = part.end
        slots = []
        for i, part in enumerate(parts):
            child = self.create_child(old['unit_id'], part.title, 'fragment', source[part.start:part.end])
            separator = source[part.end:parts[i + 1].start] if i + 1 < len(parts) else ''
            slots.append(Slot(child['id'], separator))
        new = self.save(old['unit_id'], title=f"{old['title'][:185]} (decomposed)", kind='composite', parents=[id], slots=slots,
                        prefix=source[:parts[0].start], suffix=source[end:], operation='decompose')
        if self.assemble(new['id']).source != source:
            raise Invalid('Decomposition did not preserve the source')
        return new

    def root_version(self, project_id, id):
        version = self.version(id)
        if version['unit_id'] != self.project(project_id)['root_unit_id']:
            raise Invalid(f'{id} is not a root version of this project')
        return version

    def adopt(self, project_id, expected_head, base_root, slot_path, replacement):
        project = self.project(project_id)
        if project['head_root_version_id'] != expected_head:
            raise Conflict('The manuscript head changed. Reload and reselect the target.')
        if slot_path and base_root != expected_head:
            raise Conflict('Nested adoption must start from the currently adopted manuscript.')
        selected = self.root_version(project_id, base_root)
        ancestors = []
        for index in slot_path:
            slots = self.slots(selected['id'])
            if selected['kind'] != 'composite' or not 0 <= index < len(slots):
                raise Invalid(f"Invalid slot {index} in version {selected['id']}")
            ancestors.append((selected, slots, index))
            selected = self.version(slots[index].child_version_id)
        if self.version(replacement)['unit_id'] != selected['unit_id']:
            raise Invalid('Replacement is not a version of the target unit')
        if replacement != selected['id']:
            for old, slots, index in reversed(ancestors):
                slots[index] = Slot(replacement, slots[index].separator_after)
                replacement = self.save(old['unit_id'], title=old['title'], kind='composite', parents=[old['id']], slots=slots,
                                        prefix=old['wrapper_prefix'], suffix=old['wrapper_suffix'], operation='adopt')['id']
        else:
            replacement = base_root
        self.db.execute('UPDATE projects SET head_root_version_id = ? WHERE id = ?', (replacement, project_id))
        return self.project(project_id)

    def assemble(self, id, *, map_lines=False, max_chars=8_000_000, max_steps=200_000):
        chunks, line_map, visiting = [], [], set()
        stack = [('visit', id, ())]
        size, line, column, steps = 0, 1, 1, 0
        while stack:
            op, value, context = stack.pop()
            steps += 1
            if steps > max_steps:
                raise Invalid('LaTeX assembly exceeds the traversal limit')
            if op == 'exit':
                visiting.remove(value)
            elif op == 'emit':
                if not value:
                    continue
                size += len(value)
                if size > max_chars:
                    raise Invalid('LaTeX assembly exceeds the source size limit')
                chunks.append(value)
                newlines = value.count('\n')
                if map_lines:
                    owner, path, field = context
                    line_map.append(dict(version_id=owner, slot_path=list(path), field=field, start_line=line,
                                         start_column=column, end_line=line + newlines - int(value.endswith('\n'))))
                line += newlines
                column = len(value.rsplit('\n', 1)[-1]) + 1 if newlines else column + len(value)
            else:
                if value in visiting:
                    raise Invalid(f'Composition cycle at version {value}')
                current = self.version(value)
                if current['kind'] == 'text':
                    stack.append(('emit', current['latex_source'], (value, context, 'latex_source')))
                    continue
                visiting.add(value)
                stack.append(('exit', value, ()))
                stack.append(('emit', current['wrapper_suffix'], (value, context, 'wrapper_suffix')))
                for position, item in reversed(list(enumerate(self.slots(value)))):
                    stack.append(('emit', item.separator_after, (value, context, 'separator_after')))
                    stack.append(('visit', item.child_version_id, context + (position,)))
                stack.append(('emit', current['wrapper_prefix'], (value, context, 'wrapper_prefix')))
        return Assembly(''.join(chunks), line_map)

    def workspace(self, unit_id, version_id=None):
        unit = self.unit(unit_id)
        versions = [dict(row) for row in self.db.execute(
            'SELECT id, unit_id, ordinal, title, kind, operation, created_at FROM writing_versions WHERE unit_id = ? ORDER BY ordinal', (unit_id,))]
        if not versions:
            raise Missing(f'No versions for unit {unit_id}')
        selected = self.version(version_id or versions[-1]['id'])
        if selected['unit_id'] != unit_id:
            raise Invalid('Selected version does not belong to this unit')
        edges = [dict(row) for row in self.db.execute('SELECT e.* FROM evolution_edges e JOIN writing_versions v ON v.id = e.version_id WHERE v.unit_id = ?', (unit_id,))]
        children = [dict(row) for row in self.db.execute('SELECT * FROM writing_units WHERE parent_unit_id = ? ORDER BY title, id', (unit_id,))]
        child_versions = [dict(row) for row in self.db.execute('SELECT v.id, v.unit_id, v.ordinal, v.title FROM writing_versions v JOIN writing_units u ON v.unit_id = u.id WHERE u.parent_unit_id = ? ORDER BY v.unit_id, v.ordinal DESC', (unit_id,))]
        layouts = {row['view_kind']: json.loads(row['state']) for row in self.db.execute('SELECT view_kind, state FROM graph_layouts WHERE workspace_id = ?', (selected['id'],))}
        return dict(unit=unit, selected=selected, versions=versions, edges=edges, children=children, child_versions=child_versions,
                    slots=[vars(slot) for slot in self.slots(selected['id'])], layouts=layouts)
