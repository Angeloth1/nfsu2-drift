#!/usr/bin/env python3
"""Build the zips in dist/:
  nfsu2-scoreboard.zip                 the in-game widget (its manifest checked against https://nfsu2.xyz/widgets.txt)
  nfsu2-drift-reporter-X.zip           the extension for Chrome and Edge
  nfsu2-drift-reporter-X-firefox.zip   the same for Firefox (background scripts, a fixed add-on id)
  nfsu2-crew-server.zip                the crew server, for any host that runs Python

  python3 tools/build.py [--crew-server URL]

--crew-server puts the crew server's address into the extension (config.js and its host permission), so players
only type their name and the crew code. The source files are not changed.
"""
import argparse, json, re, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
FIREFOX_ID = 'nfsu2-drift@angeloth1'


def check_widget(m):
    errors = []
    if m.get('manifestVersion') != 1: errors.append('manifestVersion must be 1')
    if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{1,63}', m.get('id', '')): errors.append('bad id')
    if not 1 <= len(m.get('name', '')) <= 64: errors.append('name 1-64 chars')
    if not 1 <= len(m.get('version', '')) <= 24: errors.append('version 1-24 chars')
    if len(m.get('description', '')) > 160: errors.append('description over 160 chars')
    if m.get('layer') not in ('overlay', 'dock', 'headless'): errors.append('bad layer')
    if not m.get('feeds') or any(f not in ('car', 'view', 'audio') for f in m['feeds']): errors.append('bad feeds')
    if any(c not in ('storage', 'download', 'beep', 'interactive') for c in m.get('capabilities', [])):
        errors.append('bad capability')
    settings = m.get('settings', [])
    if len(settings) > 24: errors.append('over 24 settings')
    keys = set()
    for s in settings:
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,40}', s.get('key', '')) or s['key'] in keys: errors.append(f"bad key {s.get('key')}")
        keys.add(s.get('key'))
        if not 1 <= len(s.get('label', '')) <= 48: errors.append(f"label of {s.get('key')} 1-48 chars")
        if len(s.get('help', '')) > 120: errors.append(f"help of {s.get('key')} over 120 chars")
        if s.get('type') == 'select' and s['default'] not in [o['value'] for o in s.get('options', [])]:
            errors.append(f"default of {s['key']} not an option")
        if s.get('type') == 'number' and not s['min'] <= s['default'] <= s['max']: errors.append(f"default of {s['key']} out of range")
    for h in m.get('hotkeys', []):
        if h['default'] and not re.fullmatch(r'Alt\+(Shift\+)?[A-Z0-9]', h['default']): errors.append(f"bad hotkey {h['default']}")
        if h['default'] in ('Alt+R', 'Alt+Z'): errors.append('Alt+R and Alt+Z collide with NVIDIA overlays')
    return errors


def zip_files(out, files):
    """files: (name in the zip, Path or bytes)."""
    DIST.mkdir(exist_ok=True)
    total = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for arc, src in files:
            data = src if isinstance(src, bytes) else src.read_bytes()
            z.writestr(arc, data)
            total += len(data)
    print(f'{out.relative_to(ROOT)}: {len(files)} files, {total:,} bytes')
    return total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--crew-server', default='', help='e.g. https://crew.example.org')
    args = ap.parse_args()
    w = ROOT / 'widget'
    manifest = json.loads((w / 'widget.json').read_text())
    errors = check_widget(manifest)
    if errors:
        sys.exit('widget.json: ' + '; '.join(errors))
    files = [('widget.json', w / 'widget.json'), ('index.html', w / 'index.html'), ('style.css', w / 'style.css'),
             ('main.js', w / 'main.js'), ('core.js', ROOT / 'core.js')]
    if (w / 'records.json').exists():
        json.loads((w / 'records.json').read_text())
        files.append(('records.json', w / 'records.json'))
    if any(src.stat().st_size > 4 * 1024 * 1024 for _, src in files): sys.exit('a widget file is over 4 MB')
    if zip_files(DIST / 'nfsu2-scoreboard.zip', files) > 8 * 1024 * 1024: sys.exit('widget over 8 MB')

    ext = json.loads((ROOT / 'manifest.json').read_text())
    names = ['config.js', 'core.js', 'crew.js', 'overlay.js', 'content.js', 'background.js', 'format.js',
             'sample.js', 'ext.js', 'options.html', 'options.js', 'nuke.js', 'nuke-film.js', 'log.html', 'log.js',
             'admin.html', 'admin.js']
    files = [(f, ROOT / f) for f in names]
    if args.crew_server:
        m = re.fullmatch(r'(https://[A-Za-z0-9.-]+(?::\d+)?|http://(?:127\.0\.0\.1|localhost)(?::\d+)?)/?',
                         args.crew_server.strip())
        if not m:
            sys.exit('--crew-server: an https address, such as https://crew.example.org '
                     '(http only for 127.0.0.1, to test on this computer)')
        server = m.group(1)
        config = (ROOT / 'config.js').read_text()
        config, n = re.subn(r"CREW_SERVER: '[^']*'", f"CREW_SERVER: '{server}'", config)
        if n != 1:
            sys.exit('config.js: CREW_SERVER not found')
        files[0] = ('config.js', config.encode())
        host = re.sub(r':\d+$', '', server)          # host permissions match every port
        ext['host_permissions'].append(host + '/*')
        print(f'crew server: {server}')
    zip_files(DIST / f"nfsu2-drift-reporter-{ext['version']}.zip",
              [('manifest.json', json.dumps(ext, indent=2, ensure_ascii=False).encode())] + files)
    # Firefox: background scripts instead of a service worker, and a fixed id (sync storage, updates).
    ff = json.loads(json.dumps(ext))
    ff['background'] = {'scripts': ['config.js', 'crew.js', 'format.js', 'sample.js', 'background.js']}
    ff['browser_specific_settings'] = {'gecko': {'id': FIREFOX_ID, 'strict_min_version': '128.0'}}
    zip_files(DIST / f"nfsu2-drift-reporter-{ext['version']}-firefox.zip",
              [('manifest.json', json.dumps(ff, indent=2, ensure_ascii=False).encode())] + files)

    zip_files(DIST / 'nfsu2-crew-server.zip', [('crew_server.py', ROOT / 'server' / 'crew_server.py'),
                                               ('requirements.txt', b''),
                                               ('README.md', ROOT / 'server' / 'README.md')])


if __name__ == '__main__':
    main()
