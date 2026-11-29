from pathlib import Path
from subprocess import CompletedProcess

from fastapi.testclient import TestClient
import pytest

from backend.api import create_app
from backend.store import Graph, Invalid, Slot, Store


def post(client, path, body, status=201):
    result = client.post('/api' + path, json=body)
    assert result.status_code == status, result.text
    return result.json()


def workspace(client, unit_id, version_id):
    result = client.get(f'/api/units/{unit_id}/workspace', params={'version_id': version_id})
    assert result.status_code == 200, result.text
    return result.json()


def snapshot(client, project, root):
    result = client.get(f"/api/projects/{project['id']}/source/{root}")
    assert result.status_code == 200, result.text
    return result.json()


def child(scope, i):
    id = scope['slots'][i]['child_version_id']
    summary = next(v for v in scope['child_versions'] if v['id'] == id)
    return summary['unit_id'], id


def test_demo_branch_merge_adopt_and_reopen(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        p = post(client, '/projects', {'title': 'Paper', 'demo': True})
        head = p['head_root_version_id']
        old = snapshot(client, p, head)
        paper = workspace(client, p['root_unit_id'], head)
        intro = workspace(client, *child(paper, 0))
        unit_id, base = child(intro, 0)
        path = f'/units/{unit_id}/versions'
        l = post(client, path, {'title': 'Left', 'source': 'A new motivation.', 'parents': [base]})
        r = post(client, path, {'title': 'Right', 'source': 'A different motivation.', 'parents': [base]})
        merge = post(client, path, {'title': 'Merged', 'source': 'An improved motivation.', 'parents': [l['id'], r['id']]})
        assert merge['operation'] == 'merge'
        history = workspace(client, unit_id, merge['id'])
        assert {e['parent_version_id'] for e in history['edges'] if e['version_id'] == merge['id']} == {l['id'], r['id']}
        assert snapshot(client, p, head) == old
        assert client.get(f"/api/projects/{p['id']}").json()['head_root_version_id'] == head
        payload = dict(expected_head=head, base_root=head, slot_path=[0, 0], replacement=merge['id'])
        adopted = post(client, f"/projects/{p['id']}/adopt", payload, 200)
        new_root = adopted['head_root_version_id']
        assert new_root != head
        post(client, f"/projects/{p['id']}/adopt", payload, 409)
        new_paper = workspace(client, p['root_unit_id'], new_root)
        new_intro = workspace(client, *child(new_paper, 0))
        assert new_paper['slots'][1:] == paper['slots'][1:]
        assert new_intro['slots'][1:] == intro['slots'][1:]
        assert child(new_intro, 0)[1] == merge['id']
        assert workspace(client, *child(intro, 0))['selected']['id'] == base
        assert snapshot(client, p, new_root)['source'] == old['source'].replace('Writing is iterative.', 'An improved motivation.')
        assert snapshot(client, p, head) == old
        layout = {'positions': {'0': {'x': 10, 'y': 25}}, 'viewport': {'x': 0, 'y': 0, 'zoom': 1}}
        assert client.put(f'/api/workspaces/{head}/layout/composition', json=layout).status_code == 200
        assert workspace(client, p['root_unit_id'], head)['versions'] == new_paper['versions']
    with TestClient(create_app(tmp_path)) as reopened:
        assert reopened.get('/api/projects').json() == [adopted]
        assert workspace(reopened, p['root_unit_id'], head)['layouts']['composition'] == layout
        assert snapshot(reopened, p, head) == old
        assert 'An improved motivation.' in snapshot(reopened, p, new_root)['source']


def test_decomposition_preserves_exact_source_and_addresses_duplicate_slots(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        source = ' α🦜\r\n{chapter}\n\ngap\n\nbeta\n  '
        p = post(client, '/projects', {'title': 'Paper', 'source': source})
        root = p['head_root_version_id']
        start, end = source.index('{'), source.index('}') + 1
        a = dict(title='Section', start=start, end=end)
        b = dict(title='Paragraph', start=source.index('beta'), end=source.index('beta') + 4)
        post(client, f'/versions/{root}/decompose', {'parts': [a, a]}, 400)
        assert not workspace(client, p['root_unit_id'], root)['children']
        comp = post(client, f'/versions/{root}/decompose', {'parts': [a, b]})
        assert snapshot(client, p, comp['id'])['source'] == source
        version_path = f"/units/{p['root_unit_id']}/versions"
        scope = workspace(client, p['root_unit_id'], comp['id'])
        unit, peer = child(scope, 0)
        repeated = post(client, version_path, {'title': 'Repeated slots', 'kind': 'composite', 'parents': [comp['id']],
            'slots': [{'child_version_id': peer, 'separator_after': ' / '}, {'child_version_id': peer}]})
        post(client, f"/projects/{p['id']}/adopt", {'expected_head': root, 'base_root': root, 'slot_path': [], 'replacement': repeated['id']}, 200)
        changed = post(client, f'/units/{unit}/versions', {'title': 'Change', 'source': 'X', 'parents': [peer]})
        head = repeated['id']
        post(client, f"/projects/{p['id']}/adopt", {'expected_head': head, 'base_root': head, 'slot_path': [2], 'replacement': changed['id']}, 400)
        new = post(client, f"/projects/{p['id']}/adopt", {'expected_head': head, 'base_root': head, 'slot_path': [1], 'replacement': changed['id']}, 200)
        assert snapshot(client, p, head)['source'] == '{chapter} / {chapter}'
        assert snapshot(client, p, new['head_root_version_id'])['source'] == '{chapter} / X'


def test_rejects_invalid_references_and_detects_corrupted_cycle(tmp_path):
    store = Store(tmp_path / 'test.sqlite3')
    with store.session(write=True) as db:
        graph = Graph(db)
        a = graph.create_project('A')
        b = graph.create_project('B')
        root = a['root_unit_id']
        old = a['head_root_version_id']
        child = graph.create_child(root, 'Paragraph', 'paragraph', 'text')
        sub = graph.create_child(child['unit_id'], 'Sentence', 'sentence', 'leaf')
        for bad in (old, sub['id'], b['head_root_version_id']):
            with pytest.raises(Invalid, match='direct child'):
                graph.save(root, title='Broken', kind='composite', parents=[old], slots=[Slot(bad)])
        with pytest.raises(Invalid, match='not a version'):
            graph.save(root, title='Broken', source='', parents=[child['id']])
        composite = graph.save(root, title='Composite', kind='composite', parents=[old], slots=[Slot(child['id'])])
        db.execute('UPDATE composition_items SET child_version_id = ? WHERE composite_version_id = ?', (composite['id'], composite['id']))
        with pytest.raises(Invalid, match='cycle'):
            graph.assemble(composite['id'])


def test_assembly_at_unbounded_hierarchy_depth(tmp_path):
    store = Store(tmp_path / 'deep.sqlite3')
    with store.session(write=True) as db:
        graph = Graph(db)
        project = graph.create_project('Deep', '')
        root = graph.version(project['head_root_version_id'])
        last = root
        ancestors = []
        for _ in range(1_025):
            ancestors.append(last)
            last = graph.create_child(last['unit_id'], 'Fragment', 'fragment', 'deep')
        for ancestor in reversed(ancestors):
            last = graph.save(ancestor['unit_id'], title='Nested', kind='composite', parents=[ancestor['id']], slots=[Slot(last['id'])])
        result = graph.assemble(last['id'], map_lines=True)
        assert result.source == 'deep'
        assert len(result.line_map[0]['slot_path']) == 1_025


def test_unconfigured_build_fails_closed(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        p = post(client, '/projects', {'title': 'Paper'})
        build = post(client, f"/projects/{p['id']}/builds", {'root_version_id': p['head_root_version_id']}, 202)
        result = client.get(f"/api/builds/{build['id']}").json()
        assert result['status'] == 'failed'
        assert 'No unrestricted fallback' in result['log']
        assert client.get(f"/api/builds/{build['id']}/pdf").status_code == 404


def test_pdf_worker_persists_artifact_and_maps_errors(tmp_path, monkeypatch):
    from backend import builds

    image_id = 'sha256:' + '0' * 64
    monkeypatch.setattr(builds.shutil, 'which', lambda command: '/fake/docker' if command == 'docker' else None)
    output = iter([('%PDF-test', ''), ('', './main.tex:5: Test compiler diagnostic')])

    def run(args, **kwargs):
        if args[1:3] == ['image', 'inspect']:
            return CompletedProcess(args, 0, (image_id + '\n').encode(), b'')
        if args[1] == 'rm':
            return CompletedProcess(args, 0, b'', b'')
        assert args[1] == 'run'
        assert {'--read-only', '--network=none', '--cap-drop=ALL', '--pull=never', image_id} <= set(args)
        mount = args[args.index('--mount') + 1]
        source = Path(mount.split('source=', 1)[1].split(',target=', 1)[0])
        assert mount.endswith(',readonly')
        assert source.read_text().splitlines()[4] == 'Writing is iterative.'
        pdf, log = next(output)
        return CompletedProcess(args, 0 if pdf else 1, pdf.encode(), log.encode())

    monkeypatch.setattr(builds.subprocess, 'run', run)
    with TestClient(create_app(tmp_path, image='editor-tex')) as client:
        p = post(client, '/projects', {'title': 'Compiler fixture', 'demo': True})
        path = f"/projects/{p['id']}/builds"
        payload = {'root_version_id': p['head_root_version_id']}
        good = post(client, path, payload, 202)['id']
        bad = post(client, path, payload, 202)['id']
        assert client.get(f'/api/builds/{good}/pdf').content == b'%PDF-test'
        assert client.get(f'/api{path}/latest-success').json()['id'] == good
        failed = client.get(f'/api/builds/{bad}').json()
        assert failed['status'] == 'failed'
        assert failed['toolchain'] == image_id
        location = failed['diagnostics'][0]['locations'][0]
        assert location['slot_path'] == [0, 0]
        assert location['field'] == 'latex_source'
        assert location['local_line'] == 1


def test_macos_sandbox_restricts_files(tmp_path):
    import os
    from shlex import quote
    from backend.macos_tex import compile_macos

    if os.getenv('EDITOR_TEX_RUNNER') != 'macos':
        pytest.skip('Requires EDITOR_TEX_RUNNER=macos')
    outside = tmp_path / 'outside.txt'
    outside.write_text('protected')
    work = tmp_path / 'work'
    work.mkdir()
    source = work / 'main.tex'
    source.write_text('read only')
    # Probe the isolation directly, independently of the TeX engine's restrictions.
    script = f'''
if /bin/cat {quote(str(outside))}; then exit 10; fi
if (printf changed > {quote(str(outside))}); then exit 11; fi
if (printf changed > main.tex); then exit 12; fi
printf allowed > probe.txt
'''
    result, _ = compile_macos(work, script)
    assert result.returncode == 0, result.stderr.decode()
    assert result.stdout == b''
    assert outside.read_text() == 'protected'
    assert source.read_text() == 'read only'
    assert (work / 'probe.txt').read_text() == 'allowed'


def test_configured_builds_old_and_new_snapshots_after_restart(tmp_path):
    import os
    import shutil

    image = os.getenv('EDITOR_TEX_IMAGE')
    runner = os.getenv('EDITOR_TEX_RUNNER') or ('docker' if image else None)
    if runner != 'macos' and (runner != 'docker' or not image or not shutil.which('docker')):
        pytest.skip('Requires EDITOR_TEX_RUNNER=macos or Docker with EDITOR_TEX_IMAGE')
    with TestClient(create_app(tmp_path, image=image, runner=runner)) as client:
        p = post(client, '/projects', {'title': 'PDF demo', 'demo': True})
        head = p['head_root_version_id']
        before = snapshot(client, p, head)['source']
        adopt_path = f"/projects/{p['id']}/adopt"
        intro_id, pinned_intro = child(workspace(client, p['root_unit_id'], head), 0)
        intro = workspace(client, intro_id, pinned_intro)
        atomic_id = next(v['id'] for v in intro['versions'] if v['kind'] == 'text')
        original = workspace(client, intro_id, atomic_id)['selected']['latex_source']
        start = original.index('Writing is iterative.')
        comp = post(client, f'/versions/{atomic_id}/decompose', {'parts': [
            {'title': 'New motivation unit', 'start': start, 'end': start + len('Writing is iterative.')},
        ]})
        decomposed = post(client, adopt_path, {'expected_head': head, 'base_root': head, 'slot_path': [0], 'replacement': comp['id']}, 200)['head_root_version_id']
        assert snapshot(client, p, decomposed)['source'] == before
        unit, base = child(workspace(client, intro_id, comp['id']), 0)
        path = f'/units/{unit}/versions'
        left = post(client, path, {'title': 'Left', 'source': 'Revised motivation.', 'parents': [base]})
        right = post(client, path, {'title': 'Right', 'source': 'Alternate motivation.', 'parents': [base]})
        merge = post(client, path, {'title': 'Merged', 'source': 'Merged motivation.', 'parents': [left['id'], right['id']]})
        latest = post(client, adopt_path, {'expected_head': decomposed, 'base_root': decomposed, 'slot_path': [0, 0], 'replacement': merge['id']}, 200)
    with TestClient(create_app(tmp_path, image=image, runner=runner)) as client:
        assert client.get(f"/api/projects/{p['id']}").json() == latest
        assert snapshot(client, p, head)['source'] == before
        assert snapshot(client, p, latest['head_root_version_id'])['source'] == before.replace('Writing is iterative.', 'Merged motivation.')
        results = []
        for id in (head, latest['head_root_version_id']):
            build = post(client, f"/projects/{p['id']}/builds", {'root_version_id': id}, 202)
            result = client.get(f"/api/builds/{build['id']}").json()
            assert result['status'] == 'succeeded', result['log']
            assert result['root_version_id'] == id
            assert client.get(f"/api/builds/{build['id']}/pdf").content.startswith(b'%PDF-')
            results.append(result['fingerprint'])
        assert results[0] != results[1]
